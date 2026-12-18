import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { loans, members } from "@/db/schema";
import { and, eq, desc, count, inArray, ilike, or } from "drizzle-orm";
import { getSession } from "@/lib/auth";
import {
  generateLoanCode,
  calculateInstallments,
  getIranTodayISO,
  normalizeDateInput,
  formatNumber,
  MAX_INSTALLMENT_COUNT,
  MAX_INTEREST_RATE,
  parseDatabaseId,
  parseDecimalInput,
  parsePositiveIntegerInput,
} from "@/lib/utils";
import { getLoanPolicy, maxAmountForRole } from "@/lib/policy";
import { isRecord, optionalText } from "@/lib/validation";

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
    const limit = requestedLimit;
    const offset = (page - 1) * limit;
    if (!Number.isSafeInteger(offset)) {
      return NextResponse.json({ error: "شماره صفحه بیش از حد مجاز است" }, { status: 400 });
    }

    const search = (searchParams.get("search") || "").trim();
    if (search.length > 200) {
      return NextResponse.json({ error: "عبارت جست‌وجو نباید بیشتر از ۲۰۰ نویسه باشد" }, { status: 400 });
    }
    const requestedStatus = (searchParams.get("status") || "").trim();
    const statuses = ["pending", "approved", "active", "paid", "rejected"] as const;
    if (requestedStatus && requestedStatus !== "all" && !statuses.includes(requestedStatus as (typeof statuses)[number])) {
      return NextResponse.json({ error: "وضعیت وام معتبر نیست" }, { status: 400 });
    }
    const memberIdParam = (searchParams.get("memberId") || "").trim();
    const memberId = memberIdParam ? parseDatabaseId(memberIdParam) : null;
    if (memberIdParam && memberId === null) {
      return NextResponse.json({ error: "شناسه عضو معتبر نیست" }, { status: 400 });
    }

    const filters = [];
    if (requestedStatus && requestedStatus !== "all") {
      filters.push(eq(loans.status, requestedStatus as (typeof statuses)[number]));
    }
    if (memberId !== null) filters.push(eq(loans.memberId, memberId));
    if (search) {
      const pattern = `%${search}%`;
      filters.push(or(
        ilike(loans.loanCode, pattern),
        ilike(members.firstName, pattern),
        ilike(members.lastName, pattern),
        ilike(members.memberCode, pattern),
        ilike(members.phone, pattern)
      ));
    }
    const where = filters.length ? and(...filters) : undefined;

    const allLoans = await db
      .select({
        id: loans.id,
        loanCode: loans.loanCode,
        amount: loans.amount,
        interestRate: loans.interestRate,
        installmentCount: loans.installmentCount,
        installmentAmount: loans.installmentAmount,
        totalPayable: loans.totalPayable,
        paidAmount: loans.paidAmount,
        remainingAmount: loans.remainingAmount,
        status: loans.status,
        purpose: loans.purpose,
        requestDate: loans.requestDate,
        approvalDate: loans.approvalDate,
        disbursementDate: loans.disbursementDate,
        firstInstallmentDate: loans.firstInstallmentDate,
        notes: loans.notes,
        createdAt: loans.createdAt,
        memberId: loans.memberId,
        memberFirstName: members.firstName,
        memberLastName: members.lastName,
        memberCode: members.memberCode,
        memberPhone: members.phone,
      })
      .from(loans)
      .leftJoin(members, eq(loans.memberId, members.id))
      .where(where)
      .orderBy(desc(loans.createdAt))
      .limit(limit)
      .offset(offset);

    const [totalResult] = await db
      .select({ count: count() })
      .from(loans)
      .leftJoin(members, eq(loans.memberId, members.id))
      .where(where);
    return NextResponse.json({ loans: allLoans, total: totalResult.count, page, limit });
  } catch (error) {
    console.error("Loans GET error:", error);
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
      return NextResponse.json({ error: "اطلاعات وام معتبر نیست" }, { status: 400 });
    }

    const memberId = parseDatabaseId(body.memberId);
    const principal = parseDecimalInput(body.amount);
    const interestRate = body.interestRate === undefined || body.interestRate === ""
      ? 0
      : parseDecimalInput(body.interestRate);
    const installmentCount = parsePositiveIntegerInput(body.installmentCount);
    const purpose = optionalText(body.purpose, 2000);
    const notes = optionalText(body.notes, 2000);
    const requestDate = body.requestDate === undefined || body.requestDate === ""
      ? getIranTodayISO()
      : normalizeDateInput(body.requestDate);

    if (
      memberId === null ||
      principal === null || principal <= 0 ||
      interestRate === null || interestRate < 0 || interestRate > MAX_INTEREST_RATE ||
      installmentCount === null || installmentCount > MAX_INSTALLMENT_COUNT ||
      purpose === undefined || notes === undefined || !requestDate
    ) {
      return NextResponse.json(
        { error: "شناسه عضو، مبلغ، نرخ سود، تعداد اقساط یا تاریخ معتبر نیست" },
        { status: 400 }
      );
    }

    const policy = await getLoanPolicy();
    const cap = maxAmountForRole(policy, session.role);
    if (principal > cap) {
      return NextResponse.json(
        { error: `مبلغ درخواستی بیش از سقف مجاز (${formatNumber(cap)} ریال) است` },
        { status: 400 }
      );
    }

    let calculation: ReturnType<typeof calculateInstallments>;
    try {
      calculation = calculateInstallments(principal, interestRate, installmentCount);
    } catch {
      return NextResponse.json({ error: "مبلغ کل وام از محدوده مجاز پایگاه داده بیشتر است" }, { status: 400 });
    }

    const result = await db.transaction(async (tx) => {
      // Serialize manager loan requests for the same member so concurrent
      // requests cannot both pass the active-loan limit check.
      const [member] = await tx
        .select({ id: members.id, isActive: members.isActive })
        .from(members)
        .where(eq(members.id, memberId))
        .for("update")
        .limit(1);
      if (!member) return { type: "member-not-found" as const };
      if (!member.isActive) return { type: "member-inactive" as const };

      if (session.role !== "admin") {
        const [activeCount] = await tx
          .select({ value: count() })
          .from(loans)
          .where(
            and(
              eq(loans.memberId, memberId),
              inArray(loans.status, ["pending", "approved", "active"])
            )
          );
        if (activeCount.value >= policy.maxActiveLoansPerMember) {
          return { type: "active-loan-limit", count: activeCount.value } as const;
        }
      }

      const [newLoan] = await tx
        .insert(loans)
        .values({
          loanCode: generateLoanCode(),
          memberId,
          amount: principal.toFixed(2),
          interestRate: interestRate.toFixed(2),
          installmentCount,
          installmentAmount: calculation.installmentAmount.toFixed(2),
          totalPayable: calculation.totalPayable.toFixed(2),
          paidAmount: "0.00",
          remainingAmount: calculation.totalPayable.toFixed(2),
          status: "pending",
          purpose,
          requestDate,
          notes,
          createdBy: session.userId,
        })
        .returning();
      return { type: "created" as const, loan: newLoan };
    });

    if (result.type === "member-not-found") {
      return NextResponse.json({ error: "عضو یافت نشد" }, { status: 404 });
    }
    if (result.type === "member-inactive") {
      return NextResponse.json({ error: "برای عضو غیرفعال نمی‌توان وام ثبت کرد" }, { status: 400 });
    }
    if (result.type === "active-loan-limit") {
      return NextResponse.json(
        {
          error: `این عضو دارای ${result.count} وام در جریان است (سقف مجاز: ${policy.maxActiveLoansPerMember})`,
        },
        { status: 400 }
      );
    }

    return NextResponse.json({ loan: result.loan }, { status: 201 });
  } catch (error) {
    console.error("Loans POST error:", error);
    return NextResponse.json({ error: "خطای سرور" }, { status: 500 });
  }
}
