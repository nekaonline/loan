import test from "node:test";
import assert from "node:assert/strict";
import { unzipSync } from "fflate";
import { buildExcelWorkbookBytes } from "../src/lib/export";
import {
  addJalaliMonthsISO,
  calculateInstallments,
  splitAmountIntoInstallments,
  parseDecimalInput,
  parsePositiveIntegerInput,
  parseDatabaseId,
  amountToCents,
  formatDate,
  formatJalaliInput,
  getIranTodayISO,
  normalizeDateInput,
  parseISODate,
  parseJalaliInput,
} from "../src/lib/utils";
import { maxAmountForRole } from "../src/lib/policy";
import { clientKey, rateLimit } from "../src/lib/rate-limit";
import { jwtSecretValidationError, passwordValidationError } from "../src/lib/auth";
import {
  hasValidUploadSignature,
  isAllowedUpload,
  safeUploadPath,
  sanitizeUploadFileName,
} from "../src/lib/uploads";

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
  assert.equal(normalizeDateInput("2024-02-30"), null);
  assert.equal(normalizeDateInput("2024-02-28-extra"), null);
  assert.equal(Number.isNaN(parseISODate("2024-02-30").getTime()), true);
});

test("financial input parsers reject ambiguous or over-precise values", () => {
  assert.equal(parseDecimalInput("۱۲۰۰٫۵۰"), null);
  assert.equal(parseDecimalInput("1200.50"), 1200.5);
  assert.equal(parseDecimalInput("1e6"), null);
  assert.equal(parseDecimalInput("12.345"), null);
  assert.equal(parsePositiveIntegerInput("12"), 12);
  assert.equal(parsePositiveIntegerInput("12abc"), null);
  assert.equal(parsePositiveIntegerInput("-2"), null);
  assert.equal(parseDatabaseId("12abc"), null);
  assert.equal(parseDatabaseId("2147483648"), null);
  assert.equal(parseDatabaseId("۱۲"), 12);
  assert.equal(amountToCents("123.45"), 12345);
  assert.equal(amountToCents("123.456"), null);
});

test("flat loan interest is paid upfront and installments repay principal only", () => {
  const calculation = calculateInstallments(300_000_000, 0.5, 12);
  assert.deepEqual(calculation, {
    installmentAmount: 25_000_000,
    totalPayable: 301_500_000,
    totalInterest: 1_500_000,
  });

  const parts = splitAmountIntoInstallments(100, 3);
  assert.deepEqual(parts, [33.34, 33.33, 33.33]);
  assert.equal(parts.reduce((total, amount) => total + amount, 0), 100);
  assert.throws(() => calculateInstallments(100, 0, 601), RangeError);
  assert.throws(() => calculateInstallments(100, 1000, 12), RangeError);
});

test("Excel export builds a valid workbook with escaped text and numeric cells", () => {
  const bytes = buildExcelWorkbookBytes([
    {
      name: "گزارش/اصلی",
      rows: [{ "نام عضو": "علی & <رضا>", مبلغ: 123.5, متن: "=1+1" }],
    },
    { name: "گزارش/اصلی", rows: [] },
  ]);
  const files = unzipSync(bytes);
  const workbookXml = new TextDecoder().decode(files["xl/workbook.xml"]);
  const sheetXml = new TextDecoder().decode(files["xl/worksheets/sheet1.xml"]);
  const emptySheetXml = new TextDecoder().decode(files["xl/worksheets/sheet2.xml"]);

  assert.ok(files["[Content_Types].xml"]);
  assert.ok(files["_rels/.rels"]);
  assert.match(workbookXml, /name="گزارش اصلی"/);
  assert.match(workbookXml, /name="گزارش اصلی \(2\)"/);
  assert.match(sheetXml, /علی &amp; &lt;رضا&gt;/);
  assert.match(sheetXml, /<v>123\.5<\/v>/);
  assert.match(sheetXml, /<t>=1\+1<\/t>/);
  assert.doesNotMatch(sheetXml, /<f>/);
  assert.match(emptySheetXml, /داده‌ای وجود ندارد/);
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

test("public endpoint rate limiter blocks repeated requests without trusting forged IP headers", () => {
  const key = `test:${Date.now()}`;
  assert.equal(rateLimit(key, 2, 60_000), true);
  assert.equal(rateLimit(key, 2, 60_000), true);
  assert.equal(rateLimit(key, 2, 60_000), false);

  const originalHeader = process.env.TRUSTED_CLIENT_IP_HEADER;
  delete process.env.TRUSTED_CLIENT_IP_HEADER;
  const forgedA = clientKey(new Headers({ "x-forwarded-for": "1.2.3.4" }));
  const forgedB = clientKey(new Headers({ "x-forwarded-for": "5.6.7.8" }));
  assert.equal(forgedA, forgedB);

  try {
    process.env.TRUSTED_CLIENT_IP_HEADER = "x-real-ip";
    const trustedA = clientKey(new Headers({ "x-real-ip": "1.2.3.4" }));
    const trustedB = clientKey(new Headers({ "x-real-ip": "5.6.7.8" }));
    assert.notEqual(trustedA, trustedB);
  } finally {
    if (originalHeader === undefined) delete process.env.TRUSTED_CLIENT_IP_HEADER;
    else process.env.TRUSTED_CLIENT_IP_HEADER = originalHeader;
  }
});

test("authentication configuration rejects known secrets and weak passwords", () => {
  assert.match(jwtSecretValidationError(undefined) || "", /required/i);
  assert.match(jwtSecretValidationError("change-me-to-a-long-random-string") || "", /placeholder/i);
  assert.match(jwtSecretValidationError("short") || "", /32 UTF-8 bytes/i);
  assert.equal(jwtSecretValidationError("qZ9$5wH8p!R2_vC6#L1@xD7mN4^kB0sE"), null);
  assert.match(passwordValidationError("short-pass") || "", /12 نویسه/);
  assert.equal(passwordValidationError("Strong-Test-2026!"), null);
  assert.match(passwordValidationError("replace-with-a-unique-password-of-at-least-12-characters") || "", /نمونه یا پیش‌فرض/);
  assert.match(passwordValidationError("😀".repeat(25)) || "", /۷۲ بایت/);
});

test("uploads accept only allowed content types and matching file signatures", () => {
  assert.equal(isAllowedUpload("application/pdf"), true);
  assert.equal(isAllowedUpload("image/svg+xml"), false);
  assert.equal(isAllowedUpload("toString"), false);
  assert.equal(hasValidUploadSignature("application/pdf", new TextEncoder().encode("%PDF-1.7")), true);
  assert.equal(hasValidUploadSignature("image/jpeg", new Uint8Array([0xff, 0xd8, 0xff, 0x00])), true);
  assert.equal(hasValidUploadSignature("image/png", new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), true);
  assert.equal(hasValidUploadSignature("image/webp", new TextEncoder().encode("RIFF0000WEBP")), true);
  assert.equal(hasValidUploadSignature("image/png", new TextEncoder().encode("<svg/>")), false);
  assert.equal(sanitizeUploadFileName("..\\private\\document.pdf\r\n.txt"), "document.pdf.txt");
  assert.throws(() => safeUploadPath("../../outside"));
});

test("backup dry-run validation detects incomplete files", async () => {
  process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:5432/loan_test";
  const { validateBackupPayload, MAX_BACKUP_ROWS_PER_TABLE } = await import("../src/lib/backup");

  const invalid = validateBackupPayload({ version: "1.1", data: {} });
  assert.equal(invalid.valid, false);
  assert.ok(invalid.issues.length > 0);
  assert.equal(validateBackupPayload({ version: "99.0", data: {} }).valid, false);

  const data = {
    members: [], loans: [], installments: [], fundTransactions: [],
    settings: [], users: [], guarantors: [], guarantorships: [],
    attachments: [], reportTemplates: [],
  };
  const validPayload = { version: "1.1", data };
  assert.equal(validateBackupPayload(validPayload).valid, true);
  assert.equal(validateBackupPayload({ ...validPayload, data: { ...data, loans: [null] } }).valid, false);
  assert.equal(
    validateBackupPayload({ ...validPayload, data: { ...data, members: Array.from({ length: MAX_BACKUP_ROWS_PER_TABLE + 1 }, () => ({})) } }).valid,
    false
  );
});
