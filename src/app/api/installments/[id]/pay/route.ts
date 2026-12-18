import { randomBytes } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { installments, loans, fundTransactions } from "@/db/schema";
import { and, eq, sql } from "drizzle-orm";
import { getSession } from "@/lib/auth";
import {
  amountToCents,
  getIranTodayISO,
  parseDatabaseId,
  getJalaliISODate,
  normalizeDateInput,
} from "@/lib/utils";
import { isRecord, optionalText } from "@/lib/validation";

function centsToAmount(cents: number): string {
  return (cents / 100).toFixed(2);
}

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
    const installmentId = parseDatabaseId(id);
    if (installmentId === null) {
      return NextResponse.json({ error: "شناسه قسط معتبر نیست" }, { status: 400 });
    }
    const body: unknown = await req.json().catch(() => null);
    if (!isRecord(body)) {
      return NextResponse.json({ error: "اطلاعات پرداخت معتبر نیست" }, { status: 400 });
    }

    const requestedAmountCents = body.amount === undefined || body.amount === null || body.amount === ""
      ? null
      : amountToCents(body.amount);
    if (body.amount !== undefined && body.amount !== null && body.amount !== "" && requestedAmountCents === null) {
      return NextResponse.json({ error: "مبلغ پرداختی معتبر نیست" }, { status: 400 });
    }

    const paidDate = body.paidDate === undefined || body.paidDate === ""
      ? getIranTodayISO()
      : normalizeDateInput(body.paidDate);
    if (!paidDate) {
      return NextResponse.json({ error: "تاریخ پرداخت معتبر نیست" }, { status: 400 });
    }

    const notes = body.notes === undefined ? undefined : optionalText(body.notes, 2000);
    if (notes === undefined && body.notes !== undefined) {
      return NextResponse.json({ error: "توضیحات پرداخت معتبر نیست" }, { status: 400 });
    }

    let customReceiptNo: string | null = null;
    if (body.receiptNo !== undefined && body.receiptNo !== null && body.receiptNo !== "") {
      if (typeof body.receiptNo !== "string") {
        return NextResponse.json({ error: "شماره رسید معتبر نیست" }, { status: 400 });
      }
      customReceiptNo = body.receiptNo.trim() || null;
      if (customReceiptNo && (customReceiptNo.length > 100 || /[\u0000-\u001F\u007F]/.test(customReceiptNo))) {
        return NextResponse.json({ error: "شماره رسید معتبر نیست" }, { status: 400 });
      }
    }

    const result = await db.transaction(async (tx) => {
      const [installment] = await tx
        .select()
        .from(installments)
        .where(eq(installments.id, installmentId))
        .for("update")
        .limit(1);
      if (!installment) return { type: "not-found" as const };
      if (installment.status === "paid") return { type: "already-paid" as const };

      const [loan] = await tx
        .select()
        .from(loans)
        .where(eq(loans.id, installment.loanId))
        .for("update")
        .limit(1);
      if (!loan || loan.status !== "active") return { type: "loan-not-active" as const };

      const scheduledCents = amountToCents(installment.amount);
      const paidAmountCents = requestedAmountCents ?? scheduledCents;
      if (
        scheduledCents === null || scheduledCents <= 0 ||
        paidAmountCents === null || paidAmountCents !== scheduledCents
      ) {
        return { type: "amount-mismatch" as const };
      }

      const paidBeforeCents = amountToCents(loan.paidAmount);
      const totalPayableCents = amountToCents(loan.totalPayable);
      if (paidBeforeCents === null || totalPayableCents === null) {
        throw new Error("Invalid loan currency values");
      }
      const newPaidCents = paidBeforeCents + paidAmountCents;
      if (!Number.isSafeInteger(newPaidCents) || newPaidCents > totalPayableCents) {
        return { type: "loan-total-exceeded" as const };
      }

      const receiptNo =
        `RC-${getJalaliISODate().replace(/-/g, "")}-${installmentId}-${randomBytes(16).toString("hex").toUpperCase()}`;
      // Prevent concurrent requests from assigning the same manually entered
      // receipt number without relying on a schema change that might fail on
      // legacy duplicate data.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${receiptNo}, 0))`);
      const [duplicateReceipt] = await tx
        .select({ id: installments.id })
        .from(installments)
        .where(eq(installments.receiptNo, receiptNo))
        .limit(1);
      if (duplicateReceipt) return { type: "duplicate-receipt" as const };

      const [updatedInstallment] = await tx
        .update(installments)
        .set({
          paidAmount: centsToAmount(paidAmountCents),
          paidDate,
          status: "paid",
          receiptNo,
          notes: notes === undefined ? installment.notes : notes,
          paidBy: session.userId,
          updatedAt: new Date(),
        })
        .where(and(eq(installments.id, installmentId), eq(installments.status, installment.status)))
        .returning();
      if (!updatedInstallment) return { type: "already-paid" as const };

      const allInstallments = await tx
        .select({ id: installments.id, status: installments.status })
        .from(installments)
        .where(eq(installments.loanId, loan.id));
      const allPaid = allInstallments.every((item) => item.status === "paid");

      await tx
        .update(loans)
        .set({
          paidAmount: centsToAmount(newPaidCents),
          remainingAmount: centsToAmount(totalPayableCents - newPaidCents),
          status: allPaid ? "paid" : "active",
          updatedAt: new Date(),
        })
        .where(and(eq(loans.id, loan.id), eq(loans.status, "active")));

      await tx.insert(fundTransactions).values({
        type: "installment_payment",
        amount: centsToAmount(paidAmountCents),
        description: `دریافت قسط ${installment.installmentNo} وام ${loan.loanCode}`,
        memberId: installment.memberId,
        loanId: loan.id,
        referenceNo: customReceiptNo || receiptNo,
        transactionDate: paidDate,
        createdBy: session.userId,
      });

      return { type: "success" as const, installment: updatedInstallment };
    });

    if (result.type === "not-found") {
      return NextResponse.json({ error: "قسط یافت نشد" }, { status: 404 });
    }
    if (result.type === "already-paid") {
      return NextResponse.json({ error: "این قسط قبلاً پرداخت شده" }, { status: 409 });
    }
    if (result.type === "loan-not-active") {
      return NextResponse.json({ error: "پرداخت فقط برای وام فعال امکان‌پذیر است" }, { status: 409 });
    }
    if (result.type === "amount-mismatch") {
      return NextResponse.json({ error: "مبلغ پرداخت باید دقیقاً برابر مبلغ قسط باشد" }, { status: 400 });
    }
    if (result.type === "duplicate-receipt") {
      return NextResponse.json({ error: "این شماره رسید قبلاً استفاده شده است" }, { status: 409 });
    }
    if (result.type === "loan-total-exceeded") {
      return NextResponse.json({ error: "مبلغ پرداختی از مانده کل وام بیشتر می‌شود" }, { status: 409 });
    }

    return NextResponse.json({ installment: result.installment });
  } catch (error) {
    console.error("Installment pay error:", error);
    return NextResponse.json({ error: "خطای سرور" }, { status: 500 });
  }
}
