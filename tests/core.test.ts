import test from "node:test";
import assert from "node:assert/strict";
import {
  addJalaliMonthsISO,
  calculateInstallments,
  formatDate,
  formatJalaliInput,
  getIranTodayISO,
  installmentAmountForIndex,
  normalizeDateInput,
  parseJalaliInput,
  parsePagination,
} from "../src/lib/utils";
import { maxAmountForRole } from "../src/lib/policy";
import { clientKey, rateLimit } from "../src/lib/rate-limit";

test("Iran date helpers stay in Solar Hijri", () => {
  assert.match(getIranTodayISO(), /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(parseJalaliInput("۱۴۰۵/۰۱/۰۱"), "2026-03-21");
  assert.equal(formatJalaliInput("2026-03-21"), "۱۴۰۵/۰۱/۰۱");
  assert.equal(addJalaliMonthsISO("2026-03-21", 1), "2026-04-21");
  assert.equal(normalizeDateInput("۱۴۰۵/۰۹/۰۳"), "2026-11-24");
  assert.equal(formatDate("2026-11-23T22:30:00Z"), "۱۴۰۵/۰۹/۰۳");
});

test("normalizeDateInput accepts ISO keys and Jalali dates in any form", () => {
  assert.equal(normalizeDateInput("2024-08-31"), "2024-08-31");
  assert.equal(normalizeDateInput("1403/06/10"), "2024-08-31");
  assert.equal(normalizeDateInput("1403-06-10"), "2024-08-31");
  assert.equal(normalizeDateInput("۱۴۰۳-۰۶-۱۰"), "2024-08-31");
  assert.equal(normalizeDateInput("1403/13/01"), null);
  assert.equal(normalizeDateInput(""), null);
});

test("role based loan cap never exceeds the fund cap", () => {
  const policy = {
    maxLoanAmount: 100_000_000,
    maxManagerLoanAmount: 50_000_000,
    maxActiveLoansPerMember: 1,
  };
  assert.equal(maxAmountForRole(policy, "admin"), 100_000_000);
  assert.equal(maxAmountForRole(policy, "manager"), 50_000_000);
});

test("public endpoint rate limiter blocks repeated requests", () => {
  const key = `test:${Date.now()}`;
  assert.equal(rateLimit(key, 2, 60_000), true);
  assert.equal(rateLimit(key, 2, 60_000), true);
  assert.equal(rateLimit(key, 2, 60_000), false);
  // The last X-Forwarded-For hop is appended by the nearest proxy and
  // therefore cannot be spoofed by the client when a proxy is present.
  assert.equal(clientKey(new Headers({ "x-forwarded-for": "1.2.3.4, 5.6.7.8" })), "5.6.7.8");
});

test("installment schedule sums exactly to the total payable", () => {
  // 0% loan whose principal does not divide evenly by the count.
  const zero = calculateInstallments(10_000_000, 0, 3);
  assert.equal(zero.installmentAmount, 3_333_334);
  const amounts = [1, 2, 3].map((no) =>
    installmentAmountForIndex(zero.totalPayable, zero.installmentAmount, 3, no)
  );
  assert.deepEqual(amounts, [3_333_334, 3_333_334, 3_333_332]);
  assert.equal(amounts.reduce((a, b) => a + b, 0), zero.totalPayable);

  // Interest-bearing loan: last installment absorbs <count rials of rounding.
  const withInterest = calculateInstallments(12_000_000, 4, 12);
  const amounts2 = Array.from({ length: 12 }, (_, i) =>
    installmentAmountForIndex(withInterest.totalPayable, withInterest.installmentAmount, 12, i + 1)
  );
  assert.equal(amounts2.reduce((a, b) => a + b, 0), withInterest.totalPayable);
  assert.ok(amounts2[11] > 0 && amounts2[11] <= withInterest.installmentAmount);
});

test("parsePagination clamps invalid page/limit values", () => {
  assert.deepEqual(parsePagination(null, null), { page: 1, limit: 20, offset: 0 });
  assert.deepEqual(parsePagination("abc", "-5"), { page: 1, limit: 20, offset: 0 });
  assert.deepEqual(parsePagination("3", "500"), { page: 3, limit: 100, offset: 200 });
  assert.deepEqual(parsePagination("2", "15"), { page: 2, limit: 15, offset: 15 });
});

test("backup dry-run validation detects incomplete files", async () => {
  process.env.DATABASE_URL ||= "postgresql://postgres:123@127.0.0.1:5432/loan_db";
  const { validateBackupPayload } = await import("../src/lib/backup");

  const invalid = validateBackupPayload({ version: "1.1", data: {} });
  assert.equal(invalid.valid, false);
  assert.ok(invalid.issues.length > 0);

  const valid = validateBackupPayload({
    version: "1.1",
    data: {
      members: [], loans: [], installments: [], fundTransactions: [],
      settings: [], users: [], guarantors: [], guarantorships: [],
      attachments: [], reportTemplates: [],
    },
  });
  assert.equal(valid.valid, true);
});
