import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { fundTransactions, members } from "@/db/schema";
import { eq, desc, sum, count } from "drizzle-orm";
import { getSession } from "@/lib/auth";
import {
  getIranTodayISO,
  normalizeDateInput,
  parseDatabaseId,
  parseDecimalInput,
  parsePositiveIntegerInput,
} from "@/lib/utils";
import { isRecord, optionalText } from "@/lib/validation";

const MANUAL_TRANSACTION_TYPES = new Set(["deposit", "withdrawal", "fee", "other"]);

export async function GET(req: NextRequest) {
  try {
    const session = await getSession();
    if (!session)
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const { searchParams } = new URL(req.url);
    const page = parsePositiveIntegerInput(searchParams.get("page") || "1");
    const requestedLimit = parsePositiveIntegerInput(searchParams.get("limit") || "20");
    if (page === null || requestedLimit === null || requestedLimit > 100) {
      return NextResponse.json({ error: "پارامترهای صفحه‌بندی معتبر نیستند" }, { status: 400 });
    }
    const offset = (page - 1) * requestedLimit;
    if (!Number.isSafeInteger(offset)) {
      return NextResponse.json({ error: "شماره صفحه بیش از حد مجاز است" }, { status: 400 });
    }

    const transactions = await db
      .select({
        id: fundTransactions.id,
        type: fundTransactions.type,
        amount: fundTransactions.amount,
        description: fundTransactions.description,
        referenceNo: fundTransactions.referenceNo,
        transactionDate: fundTransactions.transactionDate,
        createdAt: fundTransactions.createdAt,
        memberId: fundTransactions.memberId,
        memberFirstName: members.firstName,
        memberLastName: members.lastName,
      })
      .from(fundTransactions)
      .leftJoin(members, eq(fundTransactions.memberId, members.id))
      .orderBy(desc(fundTransactions.createdAt))
      .limit(requestedLimit)
      .offset(offset);

    const [balanceResult] = await db
      .select({ balance: sum(fundTransactions.amount) })
      .from(fundTransactions);
    const [totalResult] = await db.select({ count: count() }).from(fundTransactions);

    return NextResponse.json({
      transactions,
      balance: Number(balanceResult.balance || 0),
      total: totalResult.count,
      page,
      limit: requestedLimit,
    });
  } catch (error) {
    console.error("Fund GET error:", error);
    return NextResponse.json({ error: "خطای سرور" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const session = await getSession();
    if (!session)
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    if (session.role === "viewer")
      return NextResponse.json({ error: "دسترسی محدود" }, { status: 403 });

    const body: unknown = await req.json().catch(() => null);
    if (!isRecord(body)) {
      return NextResponse.json({ error: "اطلاعات تراکنش معتبر نیست" }, { status: 400 });
    }

    const type = typeof body.type === "string" ? body.type : "";
    const amount = parseDecimalInput(body.amount);
    const memberId = body.memberId === undefined || body.memberId === null || body.memberId === ""
      ? null
      : parseDatabaseId(body.memberId);
    const description = optionalText(body.description, 2000);
    const referenceNo = optionalText(body.referenceNo, 100);
    const transactionDate = body.transactionDate === undefined || body.transactionDate === ""
      ? getIranTodayISO()
      : normalizeDateInput(body.transactionDate);

    if (
      !MANUAL_TRANSACTION_TYPES.has(type) ||
      amount === null || amount === 0 ||
      (body.memberId !== undefined && body.memberId !== null && body.memberId !== "" && memberId === null) ||
      description === undefined || referenceNo === undefined || !transactionDate
    ) {
      return NextResponse.json({ error: "نوع، مبلغ، تاریخ یا توضیحات تراکنش معتبر نیست" }, { status: 400 });
    }

    if (memberId !== null) {
      const [member] = await db
        .select({ id: members.id })
        .from(members)
        .where(eq(members.id, memberId))
        .limit(1);
      if (!member) return NextResponse.json({ error: "عضو یافت نشد" }, { status: 404 });
    }

    // Only this endpoint creates manual entries. Payout and installment
    // transactions are generated atomically by their dedicated workflows.
    const signedAmount = type === "withdrawal" ? -Math.abs(amount) : Math.abs(amount);
    const [newTransaction] = await db
      .insert(fundTransactions)
      .values({
        type: type as "deposit" | "withdrawal" | "fee" | "other",
        amount: signedAmount.toFixed(2),
        description,
        memberId,
        referenceNo,
        transactionDate,
        createdBy: session.userId,
      })
      .returning();

    return NextResponse.json({ transaction: newTransaction }, { status: 201 });
  } catch (error) {
    console.error("Fund POST error:", error);
    return NextResponse.json({ error: "خطای سرور" }, { status: 500 });
  }
}
