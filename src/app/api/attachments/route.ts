import { NextRequest, NextResponse } from "next/server";
import { unlink, writeFile } from "node:fs/promises";
import { db } from "@/db";
import { attachments, loans } from "@/db/schema";
import { desc, eq } from "drizzle-orm";
import { getSession } from "@/lib/auth";
import { ensureSchema } from "@/lib/schema-setup";
import { parseDatabaseId } from "@/lib/utils";
import {
  ensureUploadDir,
  hasValidUploadSignature,
  isAllowedUpload,
  makeStoredName,
  MAX_UPLOAD_REQUEST_SIZE,
  readRequestBodyWithLimit,
  MAX_UPLOAD_SIZE,
  safeUploadPath,
  sanitizeUploadFileName,
} from "@/lib/uploads";

export const runtime = "nodejs";

const ALLOWED_CATEGORIES = new Set(["member", "guarantor", "medical", "other"]);

export async function GET(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  await ensureSchema();

  const loanId = parseDatabaseId(new URL(req.url).searchParams.get("loanId"));
  if (loanId === null) {
    return NextResponse.json({ error: "شناسه وام معتبر نیست" }, { status: 400 });
  }

  const list = await db
    .select()
    .from(attachments)
    .where(eq(attachments.loanId, loanId))
    .orderBy(desc(attachments.createdAt));
  return NextResponse.json({ attachments: list });
}

export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (session.role === "viewer")
    return NextResponse.json({ error: "دسترسی محدود" }, { status: 403 });

  const contentLength = req.headers.get("content-length");
  if (contentLength !== null) {
    const declaredLength = Number(contentLength);
    if (!Number.isSafeInteger(declaredLength) || declaredLength < 0) {
      return NextResponse.json({ error: "اندازه درخواست معتبر نیست" }, { status: 400 });
    }
    if (declaredLength > MAX_UPLOAD_REQUEST_SIZE) {
      return NextResponse.json({ error: "حجم درخواست از حد مجاز بیشتر است" }, { status: 413 });
    }
  }

  const contentType = req.headers.get("content-type") || "";
  if (!/^multipart\/form-data\s*;/i.test(contentType)) {
    return NextResponse.json({ error: "فرمت اطلاعات ارسالی معتبر نیست" }, { status: 400 });
  }

  let boundedBody: Uint8Array | null;
  try {
    boundedBody = await readRequestBodyWithLimit(req, MAX_UPLOAD_REQUEST_SIZE);
  } catch {
    return NextResponse.json({ error: "خواندن فایل ارسالی ممکن نشد" }, { status: 400 });
  }
  if (!boundedBody) {
    return NextResponse.json({ error: "حجم درخواست از حد مجاز بیشتر است" }, { status: 413 });
  }

  const formBody = new ArrayBuffer(boundedBody.byteLength);
  new Uint8Array(formBody).set(boundedBody);

  let form: FormData;
  try {
    form = await new Request(req.url, {
      method: "POST",
      headers: { "content-type": contentType },
      body: formBody,
    }).formData();
  } catch {
    return NextResponse.json({ error: "فرمت اطلاعات ارسالی معتبر نیست" }, { status: 400 });
  }

  const file = form.get("file");
  const loanId = parseDatabaseId(form.get("loanId"));
  const category = String(form.get("category") || "other");
  const description = String(form.get("description") || "").trim();

  if (loanId === null) {
    return NextResponse.json({ error: "شناسه وام معتبر نیست" }, { status: 400 });
  }
  if (!ALLOWED_CATEGORIES.has(category)) {
    return NextResponse.json({ error: "دسته‌بندی فایل معتبر نیست" }, { status: 400 });
  }
  if (description.length > 1000) {
    return NextResponse.json({ error: "توضیحات فایل نباید بیشتر از ۱۰۰۰ نویسه باشد" }, { status: 400 });
  }
  if (!(file instanceof File) || file.size === 0) {
    return NextResponse.json({ error: "فایلی انتخاب نشده است" }, { status: 400 });
  }
  if (!isAllowedUpload(file.type)) {
    return NextResponse.json(
      { error: "فقط فایل‌های PDF و تصویرهای JPEG، PNG یا WEBP مجاز هستند" },
      { status: 400 }
    );
  }
  if (file.size > MAX_UPLOAD_SIZE) {
    return NextResponse.json(
      { error: "حجم فایل نباید بیشتر از ۵ مگابایت باشد" },
      { status: 413 }
    );
  }

  const [loan] = await db.select().from(loans).where(eq(loans.id, loanId)).limit(1);
  if (!loan) {
    return NextResponse.json({ error: "وام یافت نشد" }, { status: 404 });
  }

  const content = Buffer.from(await file.arrayBuffer());
  if (!hasValidUploadSignature(file.type, content)) {
    return NextResponse.json({ error: "محتوای فایل با نوع اعلام‌شده مطابقت ندارد" }, { status: 400 });
  }

  const storedName = makeStoredName(file.type);
  const storedPath = safeUploadPath(storedName);
  await ensureUploadDir();
  await writeFile(storedPath, content, { flag: "wx", mode: 0o600 });

  try {
    const [created] = await db
      .insert(attachments)
      .values({
        loanId,
        memberId: loan.memberId,
        storedName,
        fileName: sanitizeUploadFileName(file.name),
        mimeType: file.type,
        fileSize: file.size,
        category,
        description: description || null,
        uploadedBy: session.userId,
      })
      .returning();

    return NextResponse.json({ attachment: created }, { status: 201 });
  } catch (error) {
    await unlink(storedPath).catch(() => undefined);
    throw error;
  }
}
