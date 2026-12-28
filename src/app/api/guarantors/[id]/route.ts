import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { guarantors, guarantorships, loans, members } from "@/db/schema";
import { desc, eq } from "drizzle-orm";
import { getSession } from "@/lib/auth";
import { ensureSchema } from "@/lib/schema-setup";
import { normalizeCodeDigits } from "@/lib/utils";

type Context = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Context) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  await ensureSchema();

  const id = Number((await params).id);
  const [guarantor] = await db.select().from(guarantors).where(eq(guarantors.id, id)).limit(1);
  if (!guarantor) {
    return NextResponse.json({ error: "ضامن یافت نشد" }, { status: 404 });
  }

  const history = await db
    .select({
      id: guarantorships.id,
      createdAt: guarantorships.createdAt,
      loanId: loans.id,
      loanCode: loans.loanCode,
      amount: loans.amount,
      status: loans.status,
      memberId: members.id,
      memberName: members.firstName,
      memberLastName: members.lastName,
      memberCode: members.memberCode,
    })
    .from(guarantorships)
    .leftJoin(loans, eq(guarantorships.loanId, loans.id))
    .leftJoin(members, eq(guarantorships.memberId, members.id))
    .where(eq(guarantorships.guarantorId, id))
    .orderBy(desc(guarantorships.createdAt));

  return NextResponse.json({ guarantor, history });
}

export async function PUT(req: NextRequest, { params }: Context) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (session.role === "viewer")
    return NextResponse.json({ error: "دسترسی محدود" }, { status: 403 });
  await ensureSchema();

  const id = Number((await params).id);
  if (!Number.isInteger(id)) {
    return NextResponse.json({ error: "ضامن یافت نشد" }, { status: 404 });
  }
  const body = await req.json();

  if (body.nationalId !== undefined) {
    const nationalId = normalizeCodeDigits(body.nationalId);
    const [dup] = await db
      .select({ id: guarantors.id })
      .from(guarantors)
      .where(eq(guarantors.nationalId, nationalId))
      .limit(1);
    if (dup && dup.id !== id) {
      return NextResponse.json(
        { error: "ضامنی با این کد ملی وجود دارد" },
        { status: 400 }
      );
    }
  }

  const updateData: Partial<typeof guarantors.$inferInsert> = {};
  if (body.firstName !== undefined) updateData.firstName = body.firstName;
  if (body.lastName !== undefined) updateData.lastName = body.lastName;
  if (body.nationalId !== undefined)
    updateData.nationalId = normalizeCodeDigits(body.nationalId);
  if (body.phone !== undefined) updateData.phone = normalizeCodeDigits(body.phone);
  if (body.phone2 !== undefined) updateData.phone2 = body.phone2 || null;
  if (body.address !== undefined) updateData.address = body.address || null;
  if (body.jobTitle !== undefined) updateData.jobTitle = body.jobTitle || null;
  if (body.relation !== undefined) updateData.relation = body.relation || null;
  if (body.notes !== undefined) updateData.notes = body.notes || null;
  if (body.isActive !== undefined) updateData.isActive = Boolean(body.isActive);

  const [updated] = await db
    .update(guarantors)
    .set(updateData)
    .where(eq(guarantors.id, id))
    .returning();

  if (!updated) {
    return NextResponse.json({ error: "ضامن یافت نشد" }, { status: 404 });
  }
  return NextResponse.json({ guarantor: updated });
}

export async function DELETE(_req: NextRequest, { params }: Context) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (session.role !== "admin")
    return NextResponse.json({ error: "دسترسی محدود" }, { status: 403 });
  await ensureSchema();

  const id = Number((await params).id);
  const [updated] = await db
    .update(guarantors)
    .set({ isActive: false })
    .where(eq(guarantors.id, id))
    .returning();

  if (!updated) {
    return NextResponse.json({ error: "ضامن یافت نشد" }, { status: 404 });
  }
  return NextResponse.json({ success: true, message: "ضامن غیرفعال شد" });
}
