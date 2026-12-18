import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { installments, loans, members } from "@/db/schema";
import { eq, and, lte, desc } from "drizzle-orm";
import { getSession } from "@/lib/auth";
import { getIranTodayISO, parseDatabaseId } from "@/lib/utils";

export async function GET(req: NextRequest) {
  try {
    const session = await getSession();
    if (!session)
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const { searchParams } = new URL(req.url);
    const requestedStatus = (searchParams.get("status") || "").trim();
    const statuses = ["pending", "paid", "overdue"] as const;
    if (requestedStatus && !statuses.includes(requestedStatus as (typeof statuses)[number])) {
      return NextResponse.json({ error: "وضعیت قسط معتبر نیست" }, { status: 400 });
    }
    const memberIdParam = (searchParams.get("memberId") || "").trim();
    const memberId = memberIdParam ? parseDatabaseId(memberIdParam) : null;
    if (memberIdParam && memberId === null) {
      return NextResponse.json({ error: "شناسه عضو معتبر نیست" }, { status: 400 });
    }
    const loanIdParam = (searchParams.get("loanId") || "").trim();
    const loanId = loanIdParam ? parseDatabaseId(loanIdParam) : null;
    if (loanIdParam && loanId === null) {
      return NextResponse.json({ error: "شناسه وام معتبر نیست" }, { status: 400 });
    }
    const overdue = searchParams.get("overdue") === "true";

    const filters = [];
    if (requestedStatus) filters.push(eq(installments.status, requestedStatus as (typeof statuses)[number]));
    if (memberId !== null) filters.push(eq(installments.memberId, memberId));
    if (loanId !== null) filters.push(eq(installments.loanId, loanId));
    if (overdue) {
      filters.push(and(
        eq(installments.status, "pending"),
        lte(installments.dueDate, getIranTodayISO())
      ));
    }

    const query = db
      .select({
        id: installments.id,
        loanId: installments.loanId,
        memberId: installments.memberId,
        installmentNo: installments.installmentNo,
        dueDate: installments.dueDate,
        amount: installments.amount,
        principalAmount: installments.principalAmount,
        interestAmount: installments.interestAmount,
        paidAmount: installments.paidAmount,
        paidDate: installments.paidDate,
        status: installments.status,
        receiptNo: installments.receiptNo,
        notes: installments.notes,
        loanCode: loans.loanCode,
        memberFirstName: members.firstName,
        memberLastName: members.lastName,
        memberCode: members.memberCode,
        memberPhone: members.phone,
      })
      .from(installments)
      .leftJoin(loans, eq(installments.loanId, loans.id))
      .leftJoin(members, eq(installments.memberId, members.id));

    const where = filters.length ? and(...filters) : undefined;
    const results = await query
      .where(where)
      .orderBy(desc(installments.dueDate));

    return NextResponse.json({ installments: results });
  } catch (error) {
    console.error("Installments GET error:", error);
    return NextResponse.json({ error: "خطای سرور" }, { status: 500 });
  }
}
