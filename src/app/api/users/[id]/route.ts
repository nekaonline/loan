import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { users } from "@/db/schema";
import { eq } from "drizzle-orm";
import { getSession, hashPassword, passwordValidationError } from "@/lib/auth";
import { isRecord } from "@/lib/validation";
import { parseDatabaseId } from "@/lib/utils";

type Context = { params: Promise<{ id: string }> };

function parseUserId(rawId: string): number | null {
  return parseDatabaseId(rawId);
}

export async function PUT(req: NextRequest, { params }: Context) {
  try {
    const session = await getSession();
    if (!session)
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const userId = parseUserId((await params).id);
    if (userId === null) {
      return NextResponse.json({ error: "شناسه کاربر معتبر نیست" }, { status: 400 });
    }
    if (session.role !== "admin" && session.userId !== userId) {
      return NextResponse.json({ error: "دسترسی محدود" }, { status: 403 });
    }

    const body: unknown = await req.json().catch(() => null);
    if (!isRecord(body)) {
      return NextResponse.json({ error: "اطلاعات کاربر معتبر نیست" }, { status: 400 });
    }

    const updateData: Partial<typeof users.$inferInsert> = { updatedAt: new Date() };
    if (body.fullName !== undefined) {
      if (typeof body.fullName !== "string" || !body.fullName.trim() || body.fullName.length > 200) {
        return NextResponse.json({ error: "نام کامل معتبر نیست" }, { status: 400 });
      }
      updateData.fullName = body.fullName.trim();
    }
    if (body.email !== undefined) {
      if (body.email !== null && body.email !== "" && (typeof body.email !== "string" || body.email.length > 200)) {
        return NextResponse.json({ error: "ایمیل معتبر نیست" }, { status: 400 });
      }
      updateData.email = typeof body.email === "string" && body.email !== "" ? body.email : null;
    }
    if (body.phone !== undefined) {
      if (body.phone !== null && body.phone !== "" && (typeof body.phone !== "string" || body.phone.length > 20)) {
        return NextResponse.json({ error: "تلفن معتبر نیست" }, { status: 400 });
      }
      updateData.phone = typeof body.phone === "string" && body.phone !== "" ? body.phone : null;
    }

    if (session.role === "admin") {
      if (body.role !== undefined) {
        if (typeof body.role !== "string" || !["admin", "manager", "viewer"].includes(body.role)) {
          return NextResponse.json({ error: "سطح دسترسی معتبر نیست" }, { status: 400 });
        }
        updateData.role = body.role as "admin" | "manager" | "viewer";
      }
      if (body.isActive !== undefined) {
        if (typeof body.isActive !== "boolean") {
          return NextResponse.json({ error: "وضعیت کاربر معتبر نیست" }, { status: 400 });
        }
        updateData.isActive = body.isActive;
      }
    }

    if (body.password !== undefined && body.password !== "") {
      if (typeof body.password !== "string") {
        return NextResponse.json({ error: "رمز عبور معتبر نیست" }, { status: 400 });
      }
      const passwordError = passwordValidationError(body.password);
      if (passwordError) {
        return NextResponse.json({ error: passwordError }, { status: 400 });
      }
      updateData.password = await hashPassword(body.password);
    }

    const [updated] = await db
      .update(users)
      .set(updateData)
      .where(eq(users.id, userId))
      .returning({
        id: users.id,
        username: users.username,
        fullName: users.fullName,
        role: users.role,
        isActive: users.isActive,
      });
    if (!updated) return NextResponse.json({ error: "کاربر یافت نشد" }, { status: 404 });
    return NextResponse.json({ user: updated });
  } catch (error) {
    console.error("User PUT error:", error);
    return NextResponse.json({ error: "خطای سرور" }, { status: 500 });
  }
}

export async function DELETE(_req: NextRequest, { params }: Context) {
  try {
    const session = await getSession();
    if (!session)
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    if (session.role !== "admin")
      return NextResponse.json({ error: "دسترسی محدود" }, { status: 403 });

    const userId = parseUserId((await params).id);
    if (userId === null) {
      return NextResponse.json({ error: "شناسه کاربر معتبر نیست" }, { status: 400 });
    }
    if (userId === session.userId) {
      return NextResponse.json(
        { error: "نمی‌توانید حساب خود را حذف کنید" },
        { status: 400 }
      );
    }

    const [deactivated] = await db
      .update(users)
      .set({ isActive: false, updatedAt: new Date() })
      .where(eq(users.id, userId))
      .returning({ id: users.id });
    if (!deactivated) return NextResponse.json({ error: "کاربر یافت نشد" }, { status: 404 });

    return NextResponse.json({ message: "کاربر غیرفعال شد" });
  } catch (error) {
    console.error("User DELETE error:", error);
    return NextResponse.json({ error: "خطای سرور" }, { status: 500 });
  }
}
