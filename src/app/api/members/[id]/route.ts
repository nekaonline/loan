import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { members, loans, installments } from "@/db/schema";
import { eq, desc } from "drizzle-orm";
import { getSession } from "@/lib/auth";
import { normalizeDateInput, normalizeCodeDigits } from "@/lib/utils";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getSession();
    if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const { id } = await params;
    const memberId = parseInt(id);
    if (!Number.isInteger(memberId)) {
      return NextResponse.json({ error: "عضو یافت نشد" }, { status: 404 });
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
    const memberId = parseInt(id);
    if (!Number.isInteger(memberId)) {
      return NextResponse.json({ error: "عضو یافت نشد" }, { status: 404 });
    }
    const body = await req.json();

    // Duplicate national ID guard (excluding this member).
    if (body.nationalId !== undefined) {
      const nationalId = normalizeCodeDigits(body.nationalId);
      const [dup] = await db
        .select({ id: members.id })
        .from(members)
        .where(eq(members.nationalId, nationalId))
        .limit(1);
      if (dup && dup.id !== memberId) {
        return NextResponse.json({ error: "کد ملی تکراری است" }, { status: 400 });
      }
    }

    // Presence-based update: fields absent from the body stay untouched
    // (previously a partial PUT wiped optional fields and re-activated
    // soft-deleted members because isActive defaulted to true).
    const updateData: Partial<typeof members.$inferInsert> = {
      updatedAt: new Date(),
    };
    if (body.firstName !== undefined) updateData.firstName = body.firstName;
    if (body.lastName !== undefined) updateData.lastName = body.lastName;
    if (body.nationalId !== undefined)
      updateData.nationalId = normalizeCodeDigits(body.nationalId);
    if (body.phone !== undefined) updateData.phone = normalizeCodeDigits(body.phone);
    if (body.phone2 !== undefined) updateData.phone2 = body.phone2 || null;
    if (body.email !== undefined) updateData.email = body.email || null;
    if (body.address !== undefined) updateData.address = body.address || null;
    if (body.city !== undefined) updateData.city = body.city || null;
    if (body.postalCode !== undefined) updateData.postalCode = body.postalCode || null;
    if (body.birthDate !== undefined)
      updateData.birthDate = normalizeDateInput(body.birthDate);
    if (body.jobTitle !== undefined) updateData.jobTitle = body.jobTitle || null;
    if (body.department !== undefined) updateData.department = body.department || null;
    if (body.employeeId !== undefined) updateData.employeeId = body.employeeId || null;
    if (body.guarantorName !== undefined)
      updateData.guarantorName = body.guarantorName || null;
    if (body.guarantorPhone !== undefined)
      updateData.guarantorPhone = body.guarantorPhone
        ? normalizeCodeDigits(body.guarantorPhone)
        : null;
    if (body.guarantorNationalId !== undefined)
      updateData.guarantorNationalId = body.guarantorNationalId
        ? normalizeCodeDigits(body.guarantorNationalId)
        : null;
    if (body.guarantorId !== undefined)
      updateData.guarantorId = body.guarantorId ? parseInt(body.guarantorId) : null;
    if (body.isActive !== undefined) updateData.isActive = Boolean(body.isActive);
    if (body.notes !== undefined) updateData.notes = body.notes || null;

    const [updated] = await db
      .update(members)
      .set(updateData)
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
    const memberId = parseInt(id);
    if (!Number.isInteger(memberId)) {
      return NextResponse.json({ error: "عضو یافت نشد" }, { status: 404 });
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
