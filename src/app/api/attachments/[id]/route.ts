import { NextRequest, NextResponse } from "next/server";
import { readFile, unlink } from "node:fs/promises";
import { db } from "@/db";
import { attachments } from "@/db/schema";
import { eq } from "drizzle-orm";
import { getSession } from "@/lib/auth";
import { ensureSchema } from "@/lib/schema-setup";
import { isAllowedUpload, safeUploadPath, sanitizeUploadFileName } from "@/lib/uploads";
import { parseDatabaseId } from "@/lib/utils";

export const runtime = "nodejs";

type Context = { params: Promise<{ id: string }> };

function parseId(rawId: string): number | null {
  return parseDatabaseId(rawId);
}

export async function GET(_req: NextRequest, { params }: Context) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  await ensureSchema();

  const id = parseId((await params).id);
  if (id === null) return NextResponse.json({ error: "شناسه فایل معتبر نیست" }, { status: 400 });
  const [file] = await db.select().from(attachments).where(eq(attachments.id, id)).limit(1);
  if (!file) {
    return NextResponse.json({ error: "فایل یافت نشد" }, { status: 404 });
  }

  try {
    const content = await readFile(safeUploadPath(file.storedName));
    const contentType = file.mimeType && isAllowedUpload(file.mimeType)
      ? file.mimeType
      : "application/octet-stream";
    const safeName = sanitizeUploadFileName(file.fileName).replace(/["\\]/g, "_");
    const fallbackName = safeName.replace(/[^\x20-\x7E]/g, "_");
    const encodedName = encodeURIComponent(safeName).replace(/[!'()*]/g, (character) =>
      `%${character.charCodeAt(0).toString(16).toUpperCase()}`
    );
    return new NextResponse(content, {
      headers: {
        "Content-Type": contentType,
        "Content-Disposition": `attachment; filename="${fallbackName}"; filename*=UTF-8''${encodedName}`,
        "Content-Length": String(content.byteLength),
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "sandbox",
      },
    });
  } catch {
    return NextResponse.json({ error: "فایل روی دیسک یافت نشد" }, { status: 404 });
  }
}

export async function DELETE(_req: NextRequest, { params }: Context) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (session.role === "viewer")
    return NextResponse.json({ error: "دسترسی محدود" }, { status: 403 });
  await ensureSchema();

  const id = parseId((await params).id);
  if (id === null) return NextResponse.json({ error: "شناسه فایل معتبر نیست" }, { status: 400 });
  const [file] = await db.select().from(attachments).where(eq(attachments.id, id)).limit(1);
  if (!file) {
    return NextResponse.json({ error: "فایل یافت نشد" }, { status: 404 });
  }

  await db.delete(attachments).where(eq(attachments.id, id));
  try {
    await unlink(safeUploadPath(file.storedName));
  } catch {
    // Missing file on disk should not block deleting the database row.
  }
  return NextResponse.json({ success: true });
}
