import { mkdir } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";

export const UPLOAD_DIR = path.join(process.cwd(), "uploads");
export const MAX_UPLOAD_SIZE = 5 * 1024 * 1024;
export const MAX_UPLOAD_REQUEST_SIZE = MAX_UPLOAD_SIZE + 1024 * 1024;

const EXTENSIONS: Record<string, string> = {
  "application/pdf": ".pdf",
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
};

export function isAllowedUpload(mimeType: string): boolean {
  return Object.hasOwn(EXTENSIONS, mimeType);
}

export function hasValidUploadSignature(mimeType: string, bytes: Uint8Array): boolean {
  switch (mimeType) {
    case "application/pdf":
      return bytes.length >= 5 && new TextDecoder().decode(bytes.subarray(0, 5)) === "%PDF-";
    case "image/jpeg":
      return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    case "image/png":
      return (
        bytes.length >= 8 &&
        bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
        bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
      );
    case "image/webp":
      return (
        bytes.length >= 12 &&
        new TextDecoder().decode(bytes.subarray(0, 4)) === "RIFF" &&
        new TextDecoder().decode(bytes.subarray(8, 12)) === "WEBP"
      );
    default:
      return false;
  }
}

export function makeStoredName(mimeType: string): string {
  const extension = Object.hasOwn(EXTENSIONS, mimeType) ? EXTENSIONS[mimeType] : ".bin";
  return `${randomUUID()}${extension}`;
}

export function sanitizeUploadFileName(originalName: string): string {
  const baseName = path.posix.basename(originalName.replace(/\\/g, "/"));
  const sanitized = baseName
    .replace(/[\u0000-\u001F\u007F]/g, "")
    .trim();
  return Array.from(sanitized).slice(0, 255).join("") || "attachment";
}

export async function ensureUploadDir() {
  await mkdir(UPLOAD_DIR, { recursive: true });
}

export async function readRequestBodyWithLimit(
  request: Request,
  maxBytes: number
): Promise<Uint8Array | null> {
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array();

  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const body = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

export function safeUploadPath(storedName: string): string {
  // Stored names are generated server-side, but validate anyway.
  if (!/^[a-zA-Z0-9._-]+$/.test(storedName)) {
    throw new Error("نام فایل ناامن است");
  }
  const target = path.resolve(UPLOAD_DIR, storedName);
  if (!target.startsWith(`${path.resolve(UPLOAD_DIR)}${path.sep}`)) {
    throw new Error("مسیر فایل ناامن است");
  }
  return target;
}
