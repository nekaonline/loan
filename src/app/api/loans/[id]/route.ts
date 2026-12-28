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
import { and, eq, desc, inArray } from "drizzle-orm";
import { safeUploadPath } from "@/lib/uploads";
import { ensureSchema } from "@/lib/schema-setup";
import { getSession } from "@/lib/auth";
import {
  calculateInstallments,
  addJalaliMonthsISO,
  getIranTodayISO,
  normalizeDateInput,
  formatNumber,
  installmentAmountForIndex,
} from "@/lib/utils";
import { getLoanPolicy, maxAmountForRole } from "@/lib/policy";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getSession();
    if (!session)
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const { id } = await params;
    const loanId = parseInt(id);
    if (!Number.isInteger(loanId)) {
      return NextResponse.json({ error: "وام یافت نشد" }, { status: 404 });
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

    return NextResponse.json({ loan, installments: loanInstallments });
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
    const loanId = parseInt(id);
    if (!Number.isInteger(loanId)) {
      return NextResponse.json({ error: "وام یافت نشد" }, { status: 404 });
    }
    const body = await req.json();

    const [existingLoan] = await db
      .select()
      .from(loans)
      .where(eq(loans.id, loanId))
      .limit(1);

    if (!existingLoan) {
      return NextResponse.json({ error: "وام یافت نشد" }, { status: 404 });
    }

    // Handle approval + disbursement
    if (body.action === "approve") {
      if (existingLoan.status !== "pending") {
        return NextResponse.json(
          { error: "فقط وام در انتظار تأیید را می‌توان تأیید کرد" },
          { status: 400 }
        );
      }
      const [updated] = await db
        .update(loans)
        .set({
          status: "approved",
          approvalDate: getIranTodayISO(),
          approvedBy: session.userId,
          updatedAt: new Date(),
        })
        .where(eq(loans.id, loanId))
        .returning();
      return NextResponse.json({ loan: updated });
    }

    if (body.action === "disburse") {
      if (existingLoan.status !== "approved") {
        return NextResponse.json(
          { error: "وام باید ابتدا تأیید شود" },
          { status: 400 }
        );
      }

      const disbursementDate =
        normalizeDateInput(body.disbursementDate) || getIranTodayISO();
      const firstInstallmentDate =
        normalizeDateInput(body.firstInstallmentDate) ||
        addJalaliMonthsISO(disbursementDate, 1);

      // Disbursement is atomic: the conditional status update guarantees a
      // loan can be disbursed exactly once, even under retries/double clicks.
      let updated;
      try {
        updated = await db.transaction(async (tx) => {
          const [claimed] = await tx
            .update(loans)
            .set({
              status: "active",
              disbursementDate,
              firstInstallmentDate,
              updatedAt: new Date(),
            })
            .where(and(eq(loans.id, loanId), eq(loans.status, "approved")))
            .returning();
          if (!claimed) throw new Error("ALREADY_DISBURSED");

          // Generate installment schedule (last row absorbs rounding so the
          // schedule sums exactly to totalPayable).
          const principal = parseFloat(existingLoan.amount);
          const interestRate = parseFloat(existingLoan.interestRate);
          const installmentCount = existingLoan.installmentCount;
          const regularAmount = parseFloat(existingLoan.installmentAmount);
          const totalPayable = parseFloat(existingLoan.totalPayable);

          const installmentValues = [];
          let remainingPrincipal = principal;

          for (let n = 1; n <= installmentCount; n++) {
            const dueDate = addJalaliMonthsISO(firstInstallmentDate, n - 1);
            const amount = installmentAmountForIndex(
              totalPayable,
              regularAmount,
              installmentCount,
              n
            );
            let interestAmt = 0;
            let principalAmt = amount;

            if (interestRate > 0) {
              const monthlyRate = interestRate / 100 / 12;
              interestAmt = remainingPrincipal * monthlyRate;
              principalAmt = Math.max(0, amount - interestAmt);
              if (n === installmentCount) {
                principalAmt = Math.max(0, remainingPrincipal);
                interestAmt = Math.max(0, amount - principalAmt);
              }
              remainingPrincipal -= principalAmt;
            }

            installmentValues.push({
              loanId,
              memberId: existingLoan.memberId,
              installmentNo: n,
              dueDate,
              amount: amount.toString(),
              principalAmount: Math.max(0, principalAmt).toFixed(2),
              interestAmount: Math.max(0, interestAmt).toFixed(2),
              paidAmount: "0",
              status: "pending" as const,
            });
          }

          await tx.insert(installments).values(installmentValues);

          // Record fund transaction
          await tx.insert(fundTransactions).values({
            type: "loan_disbursement",
            amount: `-${existingLoan.amount}`,
            description: `پرداخت وام ${existingLoan.loanCode} به عضو`,
            memberId: existingLoan.memberId,
            loanId,
            transactionDate: disbursementDate,
            createdBy: session.userId,
          });

          return claimed;
        });
      } catch (error) {
        if (error instanceof Error && error.message === "ALREADY_DISBURSED") {
          return NextResponse.json(
            { error: "این وام قبلاً پرداخت شده است" },
            { status: 400 }
          );
        }
        throw error;
      }

      return NextResponse.json({ loan: updated });
    }

    if (body.action === "reject") {
      if (existingLoan.status !== "pending" && existingLoan.status !== "approved") {
        return NextResponse.json(
          { error: "فقط وام در انتظار بررسی یا تأییدشده را می‌توان رد کرد" },
          { status: 400 }
        );
      }
      const [updated] = await db
        .update(loans)
        .set({
          status: "rejected",
          notes: body.notes || existingLoan.notes,
          updatedAt: new Date(),
        })
        .where(eq(loans.id, loanId))
        .returning();
      return NextResponse.json({ loan: updated });
    }

    // General update — only before disbursement; editing an active/paid
    // loan would desync its installment schedule and fund history.
    if (existingLoan.status === "active" || existingLoan.status === "paid") {
      return NextResponse.json(
        { error: "وام فعال یا پرداخت‌شده قابل ویرایش نیست" },
        { status: 400 }
      );
    }

    const principal = body.amount
      ? parseFloat(body.amount)
      : parseFloat(existingLoan.amount);

    if (body.amount) {
      const policy = await getLoanPolicy();
      const cap = maxAmountForRole(policy, session.role);
      if (!Number.isFinite(principal) || principal <= 0 || principal > cap) {
        return NextResponse.json(
          {
            error: `مبلغ وام باید بین 0 و ${formatNumber(cap)} ریال باشد`,
          },
          { status: 400 }
        );
      }
    }

    const interestRate = body.interestRate !== undefined
      ? parseFloat(body.interestRate)
      : parseFloat(existingLoan.interestRate);
    const installmentCount = body.installmentCount
      ? Number(body.installmentCount)
      : existingLoan.installmentCount;

    if (
      !Number.isFinite(interestRate) ||
      interestRate < 0 ||
      interestRate > 100 ||
      !Number.isInteger(installmentCount) ||
      installmentCount < 1 ||
      installmentCount > 360
    ) {
      return NextResponse.json(
        { error: "تعداد اقساط (۱ تا ۳۶۰) و نرخ سود (۰ تا ۱۰۰) باید معتبر باشند" },
        { status: 400 }
      );
    }

    const { installmentAmount, totalPayable } = calculateInstallments(
      principal,
      interestRate,
      installmentCount
    );

    const [updated] = await db
      .update(loans)
      .set({
        amount: principal.toString(),
        interestRate: interestRate.toString(),
        installmentCount,
        installmentAmount: installmentAmount.toString(),
        totalPayable: totalPayable.toString(),
        remainingAmount: (
          totalPayable - parseFloat(existingLoan.paidAmount)
        ).toString(),
        purpose: body.purpose || existingLoan.purpose,
        notes: body.notes || existingLoan.notes,
        updatedAt: new Date(),
      })
      .where(eq(loans.id, loanId))
      .returning();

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
    const loanId = parseInt(id);
    if (!Number.isInteger(loanId)) {
      return NextResponse.json({ error: "وام یافت نشد" }, { status: 404 });
    }

    const [loan] = await db
      .select()
      .from(loans)
      .where(eq(loans.id, loanId))
      .limit(1);

    if (!loan) {
      return NextResponse.json({ error: "وام یافت نشد" }, { status: 404 });
    }

    if (loan.status === "active") {
      return NextResponse.json(
        { error: "وام فعال قابل حذف نیست" },
        { status: 400 }
      );
    }

    await ensureSchema();
    // Remove dependent rows first (FK constraints), all in one transaction.
    const removedFiles = await db.transaction(async (tx) => {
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
      return files;
    });

    for (const file of removedFiles) {
      await unlink(safeUploadPath(file.storedName)).catch(() => undefined);
    }

    return NextResponse.json({ message: "وام حذف شد" });
  } catch (error) {
    console.error("Loan DELETE error:", error);
    return NextResponse.json({ error: "خطای سرور" }, { status: 500 });
  }
}
