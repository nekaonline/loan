import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { members, loans, installments } from "@/db/schema";
import { eq, desc } from "drizzle-orm";
import { getSession } from "@/lib/auth";
import { normalizeDateInput, parseDatabaseId } from "@/lib/utils";
import { isRecord, optionalText } from "@/lib/validation";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getSession();
    if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const { id } = await params;
    const memberId = parseDatabaseId(id);
    if (memberId === null) {
      return NextResponse.json({ error: "شناسه عضو معتبر نیست" }, { status: 400 });
    }

    const [member] = await db
      .select()
      .from(members)
      .where(eq(members.id, memberId))
      .limit(1);

    if (!member) {
      return NextResponse.json({ error: "عضو یافت نشد" }, { status: 404 });
    }

    // Get member loans
    const memberLoans = await db
      .select()
      .from(loans)
      .where(eq(loans.memberId, memberId))
      .orderBy(desc(loans.createdAt));

    // Get member installments
    const memberInstallments = await db
      .select()
      .from(installments)
      .where(eq(installments.memberId, memberId))
      .orderBy(desc(installments.dueDate));

    return NextResponse.json({ member, loans: memberLoans, installments: memberInstallments });
  } catch (error) {
    console.error("Member GET error:", error);
    return NextResponse.json({ error: "خطای سرور" }, { status: 500 });
  }
}

export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getSession();
    if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    if (session.role === "viewer") return NextResponse.json({ error: "دسترسی محدود" }, { status: 403 });

    const { id } = await params;
    const memberId = parseDatabaseId(id);
    if (memberId === null) {
      return NextResponse.json({ error: "شناسه عضو معتبر نیست" }, { status: 400 });
    }
    const body: unknown = await req.json().catch(() => null);
    if (!isRecord(body)) {
      return NextResponse.json({ error: "اطلاعات عضو معتبر نیست" }, { status: 400 });
    }
    const firstName = optionalText(body.firstName, 100);
    const lastName = optionalText(body.lastName, 100);
    const nationalId = optionalText(body.nationalId, 20);
    const phone = optionalText(body.phone, 20);
    const phone2 = optionalText(body.phone2, 20);
    const email = optionalText(body.email, 200);
    const address = optionalText(body.address, 4000);
    const city = optionalText(body.city, 100);
    const postalCode = optionalText(body.postalCode, 20);
    const jobTitle = optionalText(body.jobTitle, 150);
    const department = optionalText(body.department, 150);
    const employeeId = optionalText(body.employeeId, 50);
    const guarantorName = optionalText(body.guarantorName, 200);
    const guarantorPhone = optionalText(body.guarantorPhone, 20);
    const guarantorNationalId = optionalText(body.guarantorNationalId, 20);
    const notes = optionalText(body.notes, 4000);
    const guarantorId = body.guarantorId === undefined || body.guarantorId === null || body.guarantorId === ""
      ? null
      : parseDatabaseId(body.guarantorId);
    const birthDateProvided = body.birthDate !== undefined && body.birthDate !== null && body.birthDate !== "";
    const birthDate = birthDateProvided ? normalizeDateInput(body.birthDate) : null;
    const isActive = body.isActive === undefined ? true : body.isActive;

    if (
      !firstName || !lastName || !nationalId || !phone ||
      phone2 === undefined || email === undefined || address === undefined || city === undefined ||
      postalCode === undefined || jobTitle === undefined || department === undefined ||
      employeeId === undefined || guarantorName === undefined || guarantorPhone === undefined ||
      guarantorNationalId === undefined || notes === undefined ||
      (body.guarantorId !== undefined && body.guarantorId !== null && body.guarantorId !== "" && guarantorId === null) ||
      (birthDateProvided && !birthDate) || typeof isActive !== "boolean"
    ) {
      return NextResponse.json({ error: "اطلاعات عضو، شناسه ضامن یا تاریخ معتبر نیست" }, { status: 400 });
    }

    const [updated] = await db
      .update(members)
      .set({
        firstName,
        lastName,
        nationalId,
        phone,
        phone2,
        email,
        address,
        city,
        postalCode,
        birthDate,
        jobTitle,
        department,
        employeeId,
        guarantorName,
        guarantorPhone,
        guarantorNationalId,
        guarantorId,
        isActive,
        notes,
        updatedAt: new Date(),
      })
      .where(eq(members.id, memberId))
      .returning();

    if (!updated) {
      return NextResponse.json({ error: "عضو یافت نشد" }, { status: 404 });
    }

    return NextResponse.json({ member: updated });
  } catch (error) {
    console.error("Member PUT error:", error);
    return NextResponse.json({ error: "خطای سرور" }, { status: 500 });
  }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getSession();
    if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    if (session.role !== "admin") return NextResponse.json({ error: "دسترسی محدود" }, { status: 403 });

    const { id } = await params;
    const memberId = parseDatabaseId(id);
    if (memberId === null) {
      return NextResponse.json({ error: "شناسه عضو معتبر نیست" }, { status: 400 });
    }

    // Check if member has active loans
    const activeLoans = await db
      .select({ id: loans.id })
      .from(loans)
      .where(eq(loans.memberId, memberId))
      .limit(1);

    if (activeLoans.length > 0) {
      // Soft delete
      await db
        .update(members)
        .set({ isActive: false, updatedAt: new Date() })
        .where(eq(members.id, memberId));
      return NextResponse.json({ message: "عضو غیرفعال شد (دارای سابقه وام)" });
    }

    await db.delete(members).where(eq(members.id, memberId));
    return NextResponse.json({ message: "عضو حذف شد" });
  } catch (error) {
    console.error("Member DELETE error:", error);
    return NextResponse.json({ error: "خطای سرور" }, { status: 500 });
  }
}
