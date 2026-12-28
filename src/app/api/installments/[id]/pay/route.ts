import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { installments, loans, fundTransactions } from "@/db/schema";
import { and, eq, ne, sql } from "drizzle-orm";
import { getSession } from "@/lib/auth";
import { getIranTodayISO, getJalaliISODate, normalizeDateInput } from "@/lib/utils";

export async function POST(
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
    const installmentId = parseInt(id);
    if (!Number.isInteger(installmentId)) {
      return NextResponse.json({ error: "قسط یافت نشد" }, { status: 404 });
    }
    const body = await req.json();

    const [installment] = await db
      .select()
      .from(installments)
      .where(eq(installments.id, installmentId))
      .limit(1);

    if (!installment) {
      return NextResponse.json({ error: "قسط یافت نشد" }, { status: 404 });
    }

    if (installment.status === "paid") {
      return NextResponse.json({ error: "این قسط قبلاً پرداخت شده" }, { status: 400 });
    }

    const installmentTotal = parseFloat(installment.amount);
    const alreadyPaid = parseFloat(installment.paidAmount || "0");
    const remainingForInstallment = installmentTotal - alreadyPaid;

    // No amount means "pay the remaining balance of this installment".
    // (Amount 0 must be rejected, not silently treated as a full payment.)
    const paidAmount =
      body.amount === undefined || body.amount === null || body.amount === ""
        ? remainingForInstallment
        : Number(body.amount);

    if (!Number.isFinite(paidAmount) || paidAmount <= 0) {
      return NextResponse.json({ error: "مبلغ پرداختی معتبر نیست" }, { status: 400 });
    }
    if (paidAmount > remainingForInstallment + 0.001) {
      return NextResponse.json(
        { error: "مبلغ پرداختی بیش از مانده این قسط است" },
        { status: 400 }
      );
    }

    const paidDate = normalizeDateInput(body.paidDate) || getIranTodayISO();
    const receiptNoInput = String(body.receiptNo || "").trim();

    // One transaction: claim the installment with a conditional update (so a
    // concurrent/double submission cannot credit the loan twice), accumulate
    // partial payments, complete the installment only once its full amount
    // is covered, then update the loan and record the fund transaction.
    let resultInstallment;
    try {
      resultInstallment = await db.transaction(async (tx) => {
        const [incremented] = await tx
          .update(installments)
          .set({
            paidAmount: sql`${installments.paidAmount} + ${paidAmount}`,
            notes: body.notes || installment.notes,
            paidBy: session.userId,
            updatedAt: new Date(),
          })
          .where(
            and(eq(installments.id, installmentId), ne(installments.status, "paid"))
          )
          .returning();

        if (!incremented) throw new Error("ALREADY_PAID");

        const cumulative = parseFloat(incremented.paidAmount);
        if (cumulative > installmentTotal + 0.001) {
          throw new Error("OVERPAYMENT");
        }

        let finalInst = incremented;
        let receiptNo: string | null = null;
        if (cumulative >= installmentTotal - 0.001) {
          receiptNo =
            receiptNoInput ||
            `RC-${getJalaliISODate().replace(/-/g, "")}-${installmentId}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
          const [done] = await tx
            .update(installments)
            .set({
              status: "paid",
              paidDate,
              receiptNo,
              paidBy: session.userId,
              updatedAt: new Date(),
            })
            .where(eq(installments.id, installmentId))
            .returning();
          finalInst = done;
        }

        const [loanAfter] = await tx
          .update(loans)
          .set({
            paidAmount: sql`${loans.paidAmount} + ${paidAmount}`,
            updatedAt: new Date(),
          })
          .where(eq(loans.id, installment.loanId))
          .returning({
            loanCode: loans.loanCode,
            paidAmount: loans.paidAmount,
            totalPayable: loans.totalPayable,
          });

        if (loanAfter) {
          const newPaid = parseFloat(loanAfter.paidAmount);
          const newRemaining = Math.max(
            0,
            parseFloat(loanAfter.totalPayable) - newPaid
          );

          const allInstallments = await tx
            .select({ status: installments.status })
            .from(installments)
            .where(eq(installments.loanId, installment.loanId));
          const allPaid = allInstallments.every((inst) => inst.status === "paid");

          await tx
            .update(loans)
            .set({
              remainingAmount: newRemaining.toString(),
              status: allPaid ? "paid" : "active",
              updatedAt: new Date(),
            })
            .where(eq(loans.id, installment.loanId));

          await tx.insert(fundTransactions).values({
            type: "installment_payment",
            amount: paidAmount.toString(),
            description: `دریافت قسط ${installment.installmentNo} وام ${loanAfter.loanCode}`,
            memberId: installment.memberId,
            loanId: installment.loanId,
            referenceNo: receiptNo,
            transactionDate: paidDate,
            createdBy: session.userId,
          });
        }

        return finalInst;
      });
    } catch (error) {
      if (error instanceof Error && error.message === "ALREADY_PAID") {
        return NextResponse.json(
          { error: "این قسط قبلاً پرداخت شده" },
          { status: 400 }
        );
      }
      if (error instanceof Error && error.message === "OVERPAYMENT") {
        return NextResponse.json(
          { error: "مبلغ پرداختی بیش از مانده این قسط است" },
          { status: 400 }
        );
      }
      throw error;
    }

    return NextResponse.json({ installment: resultInstallment });
  } catch (error) {
    console.error("Installment pay error:", error);
    return NextResponse.json({ error: "خطای سرور" }, { status: 500 });
  }
}
