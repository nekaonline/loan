import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { users } from "@/db/schema";
import { desc, eq } from "drizzle-orm";
import {
  getSession,
  hashPassword,
  passwordValidationError,
} from "@/lib/auth";
import { isRecord } from "@/lib/validation";

const USER_ROLES = new Set(["admin", "manager", "viewer"]);
const USERNAME_PATTERN = /^[\p{L}\p{N}_.@-]{1,100}$/u;

export async function GET() {
  try {
    const session = await getSession();
    if (!session)
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    if (session.role !== "admin")
      return NextResponse.json({ error: "دسترسی محدود" }, { status: 403 });

    const allUsers = await db
      .select({
        id: users.id,
        username: users.username,
        fullName: users.fullName,
        email: users.email,
        phone: users.phone,
        role: users.role,
        isActive: users.isActive,
        lastLogin: users.lastLogin,
        createdAt: users.createdAt,
      })
      .from(users)
      .orderBy(desc(users.createdAt));

    return NextResponse.json({ users: allUsers });
  } catch (error) {
    console.error("Users GET error:", error);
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

    const body: unknown = await req.json().catch(() => null);
    if (!isRecord(body)) {
      return NextResponse.json({ error: "اطلاعات کاربر معتبر نیست" }, { status: 400 });
    }

    const username = typeof body.username === "string" ? body.username.trim() : "";
    const fullName = typeof body.fullName === "string" ? body.fullName.trim() : "";
    const password = typeof body.password === "string" ? body.password : "";
    const role = body.role ?? "viewer";
    const email = body.email == null || body.email === "" ? null : body.email;
    const phone = body.phone == null || body.phone === "" ? null : body.phone;

    if (!USERNAME_PATTERN.test(username)) {
      return NextResponse.json(
        { error: "نام کاربری فقط می‌تواند شامل حروف، عدد، نقطه، خط تیره، زیرخط یا @ باشد و حداکثر ۱۰۰ نویسه است" },
        { status: 400 }
      );
    }
    if (!fullName || fullName.length > 200) {
      return NextResponse.json({ error: "نام کامل الزامی است و نباید بیشتر از ۲۰۰ نویسه باشد" }, { status: 400 });
    }
    if (typeof role !== "string" || !USER_ROLES.has(role)) {
      return NextResponse.json({ error: "سطح دسترسی معتبر نیست" }, { status: 400 });
    }
    if (typeof email !== "string" && email !== null) {
      return NextResponse.json({ error: "ایمیل معتبر نیست" }, { status: 400 });
    }
    if (typeof phone !== "string" && phone !== null) {
      return NextResponse.json({ error: "تلفن معتبر نیست" }, { status: 400 });
    }
    if ((email?.length || 0) > 200 || (phone?.length || 0) > 20) {
      return NextResponse.json({ error: "طول ایمیل یا تلفن از حد مجاز بیشتر است" }, { status: 400 });
    }
    const passwordError = passwordValidationError(password);
    if (passwordError) {
      return NextResponse.json({ error: passwordError }, { status: 400 });
    }

    const hashedPassword = await hashPassword(password);
    const [newUser] = await db
      .insert(users)
      .values({
        username,
        password: hashedPassword,
        fullName,
        email,
        phone,
        role: role as "admin" | "manager" | "viewer",
        isActive: true,
      })
      .onConflictDoNothing({ target: users.username })
      .returning({
        id: users.id,
        username: users.username,
        fullName: users.fullName,
        role: users.role,
        isActive: users.isActive,
      });

    if (!newUser) {
      return NextResponse.json({ error: "نام کاربری تکراری است" }, { status: 400 });
    }
    return NextResponse.json({ user: newUser }, { status: 201 });
  } catch (error) {
    console.error("Users POST error:", error);
    return NextResponse.json({ error: "خطای سرور" }, { status: 500 });
  }
}
