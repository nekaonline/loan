import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { getJalaliISODate } from "@/lib/utils";
import {
  buildBackupPayload,
  MAX_BACKUP_SIZE_BYTES,
  restoreBackupPayload,
  validateBackupPayload,
} from "@/lib/backup";
import { isRecord } from "@/lib/validation";
import { readRequestBodyWithLimit } from "@/lib/uploads";

export async function GET() {
  try {
    const session = await getSession();
    if (!session)
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    if (session.role !== "admin")
      return NextResponse.json({ error: "دسترسی محدود" }, { status: 403 });

    const backup = await buildBackupPayload(session.username);
    const content = JSON.stringify(backup, null, 2);
    if (Buffer.byteLength(content, "utf8") > MAX_BACKUP_SIZE_BYTES) {
      return NextResponse.json({ error: "حجم نسخه پشتیبان از سقف ۵۰ مگابایت بیشتر است" }, { status: 413 });
    }

    return new NextResponse(content, {
      headers: {
        "Content-Type": "application/json",
        "Content-Disposition": `attachment; filename="backup-${getJalaliISODate()}.json"`,
      },
    });
  } catch (error) {
    console.error("Backup error:", error);
    return NextResponse.json({ error: "خطای سرور" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const session = await getSession();
    if (!session)
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    if (session.role !== "admin")
      return NextResponse.json({ error: "دسترسی محدود" }, { status: 403 });

    const contentType = req.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
    if (contentType !== "application/json") {
      return NextResponse.json({ error: "فرمت فایل پشتیبان باید JSON باشد" }, { status: 415 });
    }

    const contentLength = req.headers.get("content-length");
    if (contentLength !== null) {
      if (!/^\d+$/.test(contentLength) || !Number.isSafeInteger(Number(contentLength))) {
        return NextResponse.json({ error: "اندازه درخواست معتبر نیست" }, { status: 400 });
      }
      if (Number(contentLength) > MAX_BACKUP_SIZE_BYTES) {
        return NextResponse.json({ error: "حجم فایل پشتیبان نباید بیشتر از ۵۰ مگابایت باشد" }, { status: 413 });
      }
    }

    let requestBytes: Uint8Array | null;
    try {
      requestBytes = await readRequestBodyWithLimit(req, MAX_BACKUP_SIZE_BYTES);
    } catch {
      return NextResponse.json({ error: "خواندن فایل پشتیبان ممکن نشد" }, { status: 400 });
    }
    if (!requestBytes) {
      return NextResponse.json({ error: "حجم فایل پشتیبان نباید بیشتر از ۵۰ مگابایت باشد" }, { status: 413 });
    }

    let body: unknown;
    try {
      body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(requestBytes));
    } catch {
      return NextResponse.json({ error: "ساختار JSON فایل پشتیبان معتبر نیست" }, { status: 400 });
    }
    if (!isRecord(body)) {
      return NextResponse.json({ error: "ساختار فایل پشتیبان معتبر نیست" }, { status: 400 });
    }
    if (body.dryRun !== undefined && typeof body.dryRun !== "boolean") {
      return NextResponse.json({ error: "گزینه بررسی پشتیبان معتبر نیست" }, { status: 400 });
    }

    if (body.dryRun === true) {
      const validation = validateBackupPayload(body);
      return NextResponse.json(validation, { status: validation.valid ? 200 : 400 });
    }

    const validation = validateBackupPayload(body);
    if (!validation.valid) {
      return NextResponse.json(validation, { status: 400 });
    }

    await restoreBackupPayload(body as unknown as Parameters<typeof restoreBackupPayload>[0]);
    return NextResponse.json({ success: true, message: "داده‌ها با موفقیت بازیابی شد" });
  } catch (error) {
    console.error("Restore error:", error);
    return NextResponse.json(
      { error: "بازیابی انجام نشد؛ گزارش خطا در کنسول سرور ثبت شده است" },
      { status: 500 }
    );
  }
}
