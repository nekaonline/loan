import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { loans, members, installments, fundTransactions } from "@/db/schema";
import { and, eq, desc, like, or, count, inArray } from "drizzle-orm";
import { getSession } from "@/lib/auth";
import {
  generateLoanCode,
  calculateInstallments,
  getIranTodayISO,
  normalizeDateInput,
  formatNumber,
  parsePagination,
} from "@/lib/utils";
import { getLoanPolicy, maxAmountForRole } from "@/lib/policy";

export async function GET(req: NextRequest) {
  try {
    const session = await getSession();
    if (!session)
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const { searchParams } = new URL(req.url);
    const search = searchParams.get("search") || "";
    const status = searchParams.get("status") || "";
    const memberIdParam = searchParams.get("memberId") || "";
    const { page, limit, offset } = parsePagination(
      searchParams.get("page"),
      searchParams.get("limit")
    );

    const LOAN_STATUSES = ["pending", "approved", "active", "paid", "rejected"] as const;
    if (status && !(LOAN_STATUSES as readonly string[]).includes(status)) {
      return NextResponse.json({ error: "وضعیت وام معتبر نیست" }, { status: 400 });
    }
    const memberId = memberIdParam ? Number(memberIdParam) : NaN;
    if (memberIdParam && !Number.isInteger(memberId)) {
      return NextResponse.json({ error: "شناسه عضو معتبر نیست" }, { status: 400 });
    }

    const conditions = [];
    if (status) conditions.push(eq(loans.status, status as (typeof LOAN_STATUSES)[number]));
    if (memberIdParam) conditions.push(eq(loans.memberId, memberId));
    if (search) {
      conditions.push(
        or(
          like(loans.loanCode, `%${search}%`),
          like(members.firstName, `%${search}%`),
          like(members.lastName, `%${search}%`),
          like(members.nationalId, `%${search}%`),
          like(members.phone, `%${search}%`)
        )
      );
    }
    const whereClause = conditions.length ? and(...conditions) : undefined;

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
      .$dynamic()
      .where(whereClause)
      .orderBy(desc(loans.createdAt))
      .limit(limit)
      .offset(offset);

    const [totalResult] = await db
      .select({ count: count() })
      .from(loans)
      .leftJoin(members, eq(loans.memberId, members.id))
      .where(whereClause);

    return NextResponse.json({
      loans: allLoans,
      total: totalResult.count,
      page,
      limit,
    });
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

    const body = await req.json();

    const [member] = await db
      .select()
      .from(members)
      .where(eq(members.id, parseInt(body.memberId)))
      .limit(1);

    if (!member) {
      return NextResponse.json({ error: "عضو یافت نشد" }, { status: 404 });
    }
    if (!member.isActive) {
      return NextResponse.json(
        { error: "این عضو غیرفعال است و امکان ثبت وام جدید برای او وجود ندارد" },
        { status: 400 }
      );
    }

    const principal = parseFloat(body.amount);
    const interestRate = parseFloat(body.interestRate || "0");
    const installmentCount = Number(body.installmentCount);

    if (
      !Number.isFinite(principal) ||
      principal <= 0 ||
      !Number.isInteger(installmentCount) ||
      installmentCount < 1 ||
      installmentCount > 360 ||
      !Number.isFinite(interestRate) ||
      interestRate < 0 ||
      interestRate > 100
    ) {
      return NextResponse.json(
        { error: "مبلغ وام، تعداد اقساط (۱ تا ۳۶۰) و نرخ سود (۰ تا ۱۰۰) باید معتبر باشند" },
        { status: 400 }
      );
    }

    const policy = await getLoanPolicy();
    const cap = maxAmountForRole(policy, session.role);
    if (principal > cap) {
      return NextResponse.json(
        {
          error: `مبلغ درخواستی بیش از سقف مجاز (${formatNumber(cap)} ریال) است`,
        },
        { status: 400 }
      );
    }

    if (session.role !== "admin") {
      const [activeCount] = await db
        .select({ value: count() })
        .from(loans)
        .where(
          and(
            eq(loans.memberId, parseInt(body.memberId)),
            inArray(loans.status, ["pending", "approved", "active"])
          )
        );

      if (activeCount.value >= policy.maxActiveLoansPerMember) {
        return NextResponse.json(
          {
            error: `این عضو دارای ${activeCount.value} وام در جریان است (سقف مجاز: ${policy.maxActiveLoansPerMember})`,
          },
          { status: 400 }
        );
      }
    }

    const { installmentAmount, totalPayable } = calculateInstallments(
      principal,
      interestRate,
      installmentCount
    );

    const loanCode = generateLoanCode();

    const [newLoan] = await db
      .insert(loans)
      .values({
        loanCode,
        memberId: parseInt(body.memberId),
        amount: principal.toString(),
        interestRate: interestRate.toString(),
        installmentCount,
        installmentAmount: installmentAmount.toString(),
        totalPayable: totalPayable.toString(),
        paidAmount: "0",
        remainingAmount: totalPayable.toString(),
        status: "pending",
        purpose: body.purpose || null,
        requestDate: normalizeDateInput(body.requestDate) || getIranTodayISO(),
        notes: body.notes || null,
        createdBy: session.userId,
      })
      .returning();

    return NextResponse.json({ loan: newLoan }, { status: 201 });
  } catch (error) {
    console.error("Loans POST error:", error);
    return NextResponse.json({ error: "خطای سرور" }, { status: 500 });
  }
}
