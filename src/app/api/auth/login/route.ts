import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { users } from "@/db/schema";
import { eq } from "drizzle-orm";
import {
  createToken,
  hashPassword,
  passwordValidationError,
  verifyPassword,
} from "@/lib/auth";
import { clientKey, rateLimit } from "@/lib/rate-limit";
import { isRecord } from "@/lib/validation";

function isHttpsRequest(req: NextRequest): boolean {
  if (process.env.COOKIE_SECURE === "true") return true;
  if (process.env.COOKIE_SECURE === "false") return false;
  const forwarded = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
  return (forwarded || req.nextUrl.protocol.replace(":", "")) === "https";
}

export async function POST(req: NextRequest) {
  try {
    if (!rateLimit(`login:${clientKey(req.headers)}`, 10, 10 * 60_000)) {
      return NextResponse.json(
        { error: "تعداد تلاش‌های ورود زیاد است، لطفاً کمی بعد تلاش کنید" },
        { status: 429 }
      );
    }

    const body: unknown = await req.json().catch(() => null);
    if (!isRecord(body) || typeof body.username !== "string" || typeof body.password !== "string") {
      return NextResponse.json(
        { error: "نام کاربری و رمز عبور الزامی است" },
        { status: 400 }
      );
    }
    const { username, password } = body;
    if (!username.trim() || username.length > 100 || password.length === 0) {
      return NextResponse.json(
        { error: "نام کاربری یا رمز عبور معتبر نیست" },
        { status: 400 }
      );
    }
    if (new TextEncoder().encode(password).byteLength > 72) {
      return NextResponse.json(
        { error: "رمز عبور معتبر نیست" },
        { status: 400 }
      );
    }

    const [user] = await db
      .select()
      .from(users)
      .where(eq(users.username, username))
      .limit(1);

    if (!user || !user.isActive) {
      return NextResponse.json(
        { error: "نام کاربری یا رمز عبور اشتباه است" },
        { status: 401 }
      );
    }

    const valid = await verifyPassword(password, user.password);
    if (!valid) {
      return NextResponse.json(
        { error: "نام کاربری یا رمز عبور اشتباه است" },
        { status: 401 }
      );
    }

    // Existing installations may still have the former short/default password.
    // Let the verified user rotate it once, then only issue a normal session.
    if (passwordValidationError(password)) {
      if (typeof body.newPassword !== "string") {
        return NextResponse.json(
          {
            error: "رمز فعلی ضعیف یا پیش‌فرض است؛ برای ادامه، رمز تازه‌ای با حداقل ۱۲ نویسه انتخاب کنید.",
            requiresPasswordChange: true,
          },
          { status: 428 }
        );
      }
      const newPasswordError = passwordValidationError(body.newPassword);
      if (newPasswordError) {
        return NextResponse.json({ error: newPasswordError }, { status: 400 });
      }
      const passwordHash = await hashPassword(body.newPassword);
      await db
        .update(users)
        .set({ password: passwordHash, updatedAt: new Date() })
        .where(eq(users.id, user.id));
    }

    // Update last login
    await db
      .update(users)
      .set({ lastLogin: new Date() })
      .where(eq(users.id, user.id));

    const token = await createToken({
      userId: user.id,
      username: user.username,
      role: user.role,
    });

    const response = NextResponse.json({
      success: true,
      user: {
        id: user.id,
        username: user.username,
        fullName: user.fullName,
        role: user.role,
      },
    });

    response.cookies.set("auth_token", token, {
      httpOnly: true,
      // Only mark the cookie Secure when the request really is HTTPS.
      // Browsers silently drop Secure cookies on plain http://192.168.x.x,
      // which made LAN logins fail in production mode.
      secure: isHttpsRequest(req),
      path: "/",
      sameSite: "lax",
      maxAge: 60 * 60 * 8, // 8 hours
    });

    return response;
  } catch (error) {
    console.error("Login error:", error);
    return NextResponse.json({ error: "خطای سرور" }, { status: 500 });
  }
}
