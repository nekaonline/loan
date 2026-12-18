import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { unlink } from "node:fs/promises";
import {
  loans,
  members,
  installments,
  fundTransactions,
  attachments,
  guarantorships,
  smsLogs,
  smsReminderLogs,
} from "@/db/schema";
import { and, eq, inArray } from "drizzle-orm";
import { safeUploadPath } from "@/lib/uploads";
import { ensureSchema } from "@/lib/schema-setup";
import { getSession } from "@/lib/auth";
import {
  calculateInstallments,
  addJalaliMonthsISO,
  getIranTodayISO,
  normalizeDateInput,
  formatNumber,
  splitAmountIntoInstallments,
  MAX_INSTALLMENT_COUNT,
  MAX_INTEREST_RATE,
  parseDatabaseId,
  parseDecimalInput,
  parsePositiveIntegerInput,
} from "@/lib/utils";
import { getLoanPolicy, maxAmountForRole } from "@/lib/policy";
import { isRecord, optionalText } from "@/lib/validation";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getSession();
    if (!session)
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const { id } = await params;
    const loanId = parseDatabaseId(id);
    if (loanId === null) {
      return NextResponse.json({ error: "شناسه وام معتبر نیست" }, { status: 400 });
    }

    const [loan] = await db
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
        memberNationalId: members.nationalId,
      })
      .from(loans)
      .leftJoin(members, eq(loans.memberId, members.id))
      .where(eq(loans.id, loanId))
      .limit(1);

    if (!loan) {
      return NextResponse.json({ error: "وام یافت نشد" }, { status: 404 });
    }

    const loanInstallments = await db
      .select()
      .from(installments)
      .where(eq(installments.loanId, loanId))
      .orderBy(installments.installmentNo);

    const interestTransactions = await db
      .select({ amount: fundTransactions.amount })
      .from(fundTransactions)
      .where(
        and(
          eq(fundTransactions.loanId, loanId),
          eq(fundTransactions.type, "fee")
        )
      );
    const upfrontInterestPaid = interestTransactions.reduce(
      (total, transaction) => total + parseFloat(transaction.amount),
      0
    );
    const upfrontInterestDue =
      loan.status === "pending" || loan.status === "approved"
        ? calculateInstallments(
            parseFloat(loan.amount),
            parseFloat(loan.interestRate),
            loan.installmentCount
          ).totalInterest
        : upfrontInterestPaid;

    return NextResponse.json({
      loan: {
        ...loan,
        upfrontInterestDue: upfrontInterestDue.toFixed(2),
        upfrontInterestPaid: upfrontInterestPaid.toFixed(2),
      },
      installments: loanInstallments,
    });
  } catch (error) {
    console.error("Loan GET error:", error);
    return NextResponse.json({ error: "خطای سرور" }, { status: 500 });
  }
}

export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getSession();
    if (!session)
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    if (session.role === "viewer")
      return NextResponse.json({ error: "دسترسی محدود" }, { status: 403 });

    const { id } = await params;
    const loanId = parseDatabaseId(id);
    if (loanId === null) {
      return NextResponse.json({ error: "شناسه وام معتبر نیست" }, { status: 400 });
    }
    const body: unknown = await req.json().catch(() => null);
    if (!isRecord(body)) {
      return NextResponse.json({ error: "اطلاعات وام معتبر نیست" }, { status: 400 });
    }
    if (
      body.action !== undefined &&
      !["approve", "disburse", "reject"].includes(String(body.action))
    ) {
      return NextResponse.json({ error: "عملیات وام معتبر نیست" }, { status: 400 });
    }

    const [existingLoan] = await db
      .select()
      .from(loans)
      .where(eq(loans.id, loanId))
      .limit(1);

    if (!existingLoan) {
      return NextResponse.json({ error: "وام یافت نشد" }, { status: 404 });
    }

    // Only new requests can be approved; the conditional update closes races.
    if (body.action === "approve") {
      if (existingLoan.status !== "pending") {
        return NextResponse.json({ error: "فقط درخواست در انتظار قابل تأیید است" }, { status: 409 });
      }
      const [updated] = await db
        .update(loans)
        .set({
          status: "approved",
          approvalDate: getIranTodayISO(),
          approvedBy: session.userId,
          updatedAt: new Date(),
        })
        .where(and(eq(loans.id, loanId), eq(loans.status, "pending")))
        .returning();
      if (!updated) {
        return NextResponse.json({ error: "وضعیت وام هم‌زمان تغییر کرده است" }, { status: 409 });
      }
      return NextResponse.json({ loan: updated });
    }

    if (body.action === "disburse") {
      if (existingLoan.status !== "approved") {
        return NextResponse.json(
          { error: "وام باید ابتدا تأیید شود" },
          { status: 400 }
        );
      }

      const disbursementDate = body.disbursementDate === undefined || body.disbursementDate === ""
        ? getIranTodayISO()
        : normalizeDateInput(body.disbursementDate);
      const firstInstallmentDate = body.firstInstallmentDate === undefined || body.firstInstallmentDate === ""
        ? disbursementDate ? addJalaliMonthsISO(disbursementDate, 1) : null
        : normalizeDateInput(body.firstInstallmentDate);
      if (!disbursementDate || !firstInstallmentDate) {
        return NextResponse.json({ error: "تاریخ پرداخت و اولین قسط معتبر نیست" }, { status: 400 });
      }

      const principal = parseFloat(existingLoan.amount);
      const interestRate = parseFloat(existingLoan.interestRate);
      const installmentCount = existingLoan.installmentCount;
      const { installmentAmount, totalPayable, totalInterest } =
        calculateInstallments(principal, interestRate, installmentCount);
      const principalParts = splitAmountIntoInstallments(
        principal,
        installmentCount
      );
      const installmentValues = principalParts.map((principalAmount, index) => {
        const dueDate = addJalaliMonthsISO(firstInstallmentDate, index);
        const amount = principalAmount.toFixed(2);
        return {
          loanId,
          memberId: existingLoan.memberId,
          installmentNo: index + 1,
          dueDate,
          amount,
          principalAmount: amount,
          interestAmount: "0.00",
          paidAmount: "0",
          status: "pending" as const,
        };
      });

      // Keep the status, schedule, payout and upfront-interest receipt atomic.
      const updated = await db.transaction(async (tx) => {
        const [updatedLoan] = await tx
          .update(loans)
          .set({
            status: "active",
            disbursementDate,
            firstInstallmentDate,
            installmentAmount: installmentAmount.toFixed(2),
            totalPayable: totalPayable.toFixed(2),
            paidAmount: totalInterest.toFixed(2),
            remainingAmount: (totalPayable - totalInterest).toFixed(2),
            updatedAt: new Date(),
          })
          .where(and(eq(loans.id, loanId), eq(loans.status, "approved")))
          .returning();

        if (!updatedLoan) return null;

        await tx.insert(installments).values(installmentValues);
        await tx.insert(fundTransactions).values({
          type: "loan_disbursement",
          amount: (-principal).toFixed(2),
          description: `پرداخت وام ${existingLoan.loanCode} به عضو`,
          memberId: existingLoan.memberId,
          loanId,
          transactionDate: disbursementDate,
          createdBy: session.userId,
        });

        if (totalInterest > 0) {
          await tx.insert(fundTransactions).values({
            type: "fee",
            amount: totalInterest.toFixed(2),
            description: `دریافت سود پیش‌پرداخت وام ${existingLoan.loanCode}`,
            memberId: existingLoan.memberId,
            loanId,
            referenceNo: `UP-${existingLoan.loanCode}`,
            transactionDate: disbursementDate,
            createdBy: session.userId,
          });
        }

        return updatedLoan;
      });

      if (!updated) {
        return NextResponse.json(
          { error: "وام باید ابتدا تأیید شود" },
          { status: 400 }
        );
      }

      return NextResponse.json({ loan: updated });
    }

    if (body.action === "reject") {
      const notes = body.notes === undefined
        ? existingLoan.notes
        : optionalText(body.notes, 2000);
      if (notes === undefined) {
        return NextResponse.json({ error: "توضیحات رد وام معتبر نیست" }, { status: 400 });
      }
      if (!["pending", "approved"].includes(existingLoan.status)) {
        return NextResponse.json({ error: "این وام در وضعیت قابل رد شدن نیست" }, { status: 409 });
      }
      const [updated] = await db
        .update(loans)
        .set({ status: "rejected", notes, updatedAt: new Date() })
        .where(and(eq(loans.id, loanId), inArray(loans.status, ["pending", "approved"])))
        .returning();
      if (!updated) {
        return NextResponse.json({ error: "وضعیت وام هم‌زمان تغییر کرده است" }, { status: 409 });
      }
      return NextResponse.json({ loan: updated });
    }

    // Loan terms may only be edited before approval/disbursement.
    if (existingLoan.status !== "pending") {
      return NextResponse.json({ error: "فقط درخواست در انتظار قابل ویرایش است" }, { status: 409 });
    }

    const principal = body.amount === undefined
      ? parseDecimalInput(existingLoan.amount)
      : parseDecimalInput(body.amount);
    const interestRate = body.interestRate === undefined
      ? parseDecimalInput(existingLoan.interestRate)
      : parseDecimalInput(body.interestRate);
    const installmentCount = body.installmentCount === undefined
      ? existingLoan.installmentCount
      : parsePositiveIntegerInput(body.installmentCount);
    const purpose = body.purpose === undefined
      ? existingLoan.purpose
      : optionalText(body.purpose, 2000);
    const notes = body.notes === undefined
      ? existingLoan.notes
      : optionalText(body.notes, 2000);

    if (
      principal === null || principal <= 0 ||
      interestRate === null || interestRate < 0 || interestRate > MAX_INTEREST_RATE ||
      installmentCount === null || installmentCount > MAX_INSTALLMENT_COUNT ||
      purpose === undefined || notes === undefined
    ) {
      return NextResponse.json(
        { error: "مبلغ وام، نرخ سود، تعداد اقساط یا توضیحات معتبر نیست" },
        { status: 400 }
      );
    }

    const policy = await getLoanPolicy();
    const cap = maxAmountForRole(policy, session.role);
    if (principal > cap) {
      return NextResponse.json(
        { error: `مبلغ وام باید بین 0 و ${formatNumber(cap)} ریال باشد` },
        { status: 400 }
      );
    }

    let calculation: ReturnType<typeof calculateInstallments>;
    try {
      calculation = calculateInstallments(principal, interestRate, installmentCount);
    } catch {
      return NextResponse.json({ error: "مبلغ کل وام از محدوده مجاز پایگاه داده بیشتر است" }, { status: 400 });
    }

    const [updated] = await db
      .update(loans)
      .set({
        amount: principal.toFixed(2),
        interestRate: interestRate.toFixed(2),
        installmentCount,
        installmentAmount: calculation.installmentAmount.toFixed(2),
        totalPayable: calculation.totalPayable.toFixed(2),
        remainingAmount: Math.max(
          0,
          calculation.totalPayable - parseFloat(existingLoan.paidAmount)
        ).toFixed(2),
        purpose,
        notes,
        updatedAt: new Date(),
      })
      .where(and(eq(loans.id, loanId), eq(loans.status, "pending")))
      .returning();

    if (!updated) {
      return NextResponse.json({ error: "وضعیت وام هم‌زمان تغییر کرده است" }, { status: 409 });
    }
    return NextResponse.json({ loan: updated });
  } catch (error) {
    console.error("Loan PUT error:", error);
    return NextResponse.json({ error: "خطای سرور" }, { status: 500 });
  }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getSession();
    if (!session)
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    if (session.role !== "admin")
      return NextResponse.json({ error: "دسترسی محدود" }, { status: 403 });

    const { id } = await params;
    const loanId = parseDatabaseId(id);
    if (loanId === null) {
      return NextResponse.json({ error: "شناسه وام معتبر نیست" }, { status: 400 });
    }

    await ensureSchema();
    const result = await db.transaction(async (tx) => {
      const [loan] = await tx
        .select({ status: loans.status })
        .from(loans)
        .where(eq(loans.id, loanId))
        .for("update")
        .limit(1);
      if (!loan) return { type: "not-found" as const };
      if (!["pending", "approved", "rejected"].includes(loan.status)) {
        return { type: "not-deletable" as const };
      }

      // Keep the financial ledger immutable: never remove a loan with any
      // payout, interest, or installment transaction attached to it.
      const [financialActivity] = await tx
        .select({ id: fundTransactions.id })
        .from(fundTransactions)
        .where(eq(fundTransactions.loanId, loanId))
        .limit(1);
      if (financialActivity) return { type: "has-ledger" as const };

      const loanInstallmentIds = (
        await tx
          .select({ id: installments.id })
          .from(installments)
          .where(eq(installments.loanId, loanId))
      ).map((row) => row.id);

      if (loanInstallmentIds.length) {
        await tx
          .delete(smsReminderLogs)
          .where(inArray(smsReminderLogs.installmentId, loanInstallmentIds));
        await tx
          .update(smsLogs)
          .set({ installmentId: null })
          .where(inArray(smsLogs.installmentId, loanInstallmentIds));
      }

      const files = await tx
        .delete(attachments)
        .where(eq(attachments.loanId, loanId))
        .returning({ storedName: attachments.storedName });
      await tx.delete(guarantorships).where(eq(guarantorships.loanId, loanId));
      await tx.delete(installments).where(eq(installments.loanId, loanId));
      await tx.delete(loans).where(eq(loans.id, loanId));
      return { type: "deleted" as const, files };
    });

    if (result.type === "not-found") {
      return NextResponse.json({ error: "وام یافت نشد" }, { status: 404 });
    }
    if (result.type === "has-ledger") {
      return NextResponse.json({ error: "وام دارای تراکنش مالی است و قابل حذف نیست" }, { status: 409 });
    }
    if (result.type === "not-deletable") {
      return NextResponse.json({ error: "وام پرداخت‌شده یا فعال قابل حذف نیست" }, { status: 409 });
    }

    for (const file of result.files) {
      try {
        await unlink(safeUploadPath(file.storedName));
      } catch {
        // The database record is already removed; a missing or unsafe file is non-fatal.
      }
    }

    return NextResponse.json({ message: "وام حذف شد" });
  } catch (error) {
    console.error("Loan DELETE error:", error);
    return NextResponse.json({ error: "خطای سرور" }, { status: 500 });
  }
}
