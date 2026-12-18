import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { backups } from "@/db/schema";
import { eq } from "drizzle-orm";
import { getSession } from "@/lib/auth";
import { ensureSchema } from "@/lib/schema-setup";
import {
  MAX_BACKUP_SIZE_BYTES,
  validateBackupPayload,
  restoreBackupPayload,
} from "@/lib/backup";
import { parseDatabaseId } from "@/lib/utils";
import { isRecord } from "@/lib/validation";
import { readRequestBodyWithLimit } from "@/lib/uploads";

type Context = { params: Promise<{ id: string }> };

async function requireAdmin() {
  const session = await getSession();
  if (!session) return { error: "Unauthorized", status: 401 } as const;
  if (session.role !== "admin")
    return { error: "دسترسی محدود", status: 403 } as const;
  return { session } as const;
}

export async function GET(_req: NextRequest, { params }: Context) {
  const auth = await requireAdmin();
  if ("error" in auth) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }
  await ensureSchema();
  const id = parseDatabaseId((await params).id);
  if (id === null) {
    return NextResponse.json({ error: "شناسه پشتیبان معتبر نیست" }, { status: 400 });
  }
  const [backup] = await db.select().from(backups).where(eq(backups.id, id)).limit(1);
  if (!backup) {
    return NextResponse.json({ error: "پشتیبان یافت نشد" }, { status: 404 });
  }
  if (Buffer.byteLength(backup.content, "utf8") > MAX_BACKUP_SIZE_BYTES) {
    return NextResponse.json({ error: "حجم پشتیبان از سقف مجاز بیشتر است" }, { status: 413 });
  }
  return new NextResponse(backup.content, {
    headers: {
      "Content-Type": "application/json",
      "Content-Disposition": `attachment; filename="${backup.filename}"`,
    },
  });
}

export async function POST(req: NextRequest, { params }: Context) {
  const auth = await requireAdmin();
  if ("error" in auth) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }
  const id = parseDatabaseId((await params).id);
  if (id === null) {
    return NextResponse.json({ error: "شناسه پشتیبان معتبر نیست" }, { status: 400 });
  }
  await ensureSchema();
  const [backup] = await db.select().from(backups).where(eq(backups.id, id)).limit(1);
  if (!backup) {
    return NextResponse.json({ error: "پشتیبان یافت نشد" }, { status: 404 });
  }
  if (Buffer.byteLength(backup.content, "utf8") > MAX_BACKUP_SIZE_BYTES) {
    return NextResponse.json({ error: "حجم پشتیبان از سقف مجاز بیشتر است" }, { status: 413 });
  }

  const contentType = req.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  if (contentType !== "application/json") {
    return NextResponse.json({ error: "فرمت درخواست معتبر نیست" }, { status: 415 });
  }
  let requestBytes: Uint8Array | null;
  try {
    requestBytes = await readRequestBodyWithLimit(req, 4096);
  } catch {
    return NextResponse.json({ error: "خواندن درخواست ممکن نشد" }, { status: 400 });
  }
  if (!requestBytes) {
    return NextResponse.json({ error: "حجم درخواست بیش از حد مجاز است" }, { status: 413 });
  }
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(requestBytes));
  } catch {
    return NextResponse.json({ error: "ساختار JSON معتبر نیست" }, { status: 400 });
  }
  if (!isRecord(body) || (body.dryRun !== undefined && typeof body.dryRun !== "boolean")) {
    return NextResponse.json({ error: "ساختار درخواست معتبر نیست" }, { status: 400 });
  }

  let payload: unknown;
  try {
    payload = JSON.parse(backup.content);
  } catch {
    return NextResponse.json({ error: "محتوای پشتیبان خواندنی نیست" }, { status: 400 });
  }

  const validation = validateBackupPayload(payload);
  if (!validation.valid) {
    return NextResponse.json(validation, { status: 400 });
  }
  if (body.dryRun === true) {
    return NextResponse.json({ dryRun: true, ...validation });
  }

  await restoreBackupPayload(payload as Parameters<typeof restoreBackupPayload>[0]);
  return NextResponse.json({ success: true, message: "پشتیبان بازیابی شد" });
}
