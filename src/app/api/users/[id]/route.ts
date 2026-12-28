import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { users } from "@/db/schema";
import { and, count, eq } from "drizzle-orm";
import { getSession, hashPassword } from "@/lib/auth";

export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getSession();
    if (!session)
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const { id } = await params;
    const userId = parseInt(id);
    if (!Number.isInteger(userId)) {
      return NextResponse.json({ error: "کاربر یافت نشد" }, { status: 404 });
    }
    if (session.role !== "admin" && session.userId !== userId)
      return NextResponse.json({ error: "دسترسی محدود" }, { status: 403 });

    const body = await req.json();

    const [target] = await db
      .select({ id: users.id, role: users.role, isActive: users.isActive })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    if (!target) {
      return NextResponse.json({ error: "کاربر یافت نشد" }, { status: 404 });
    }

    const ROLES = ["admin", "manager", "viewer"];
    if (body.role !== undefined && !ROLES.includes(body.role)) {
      return NextResponse.json({ error: "نقش کاربر معتبر نیست" }, { status: 400 });
    }

    // Never demote/deactivate the last active admin (lockout guard).
    const losesAdmin =
      target.role === "admin" &&
      target.isActive &&
      ((body.isActive !== undefined && !body.isActive) ||
        (body.role !== undefined && body.role !== "admin"));
    if (losesAdmin) {
      const [adminCount] = await db
        .select({ value: count() })
        .from(users)
        .where(and(eq(users.role, "admin"), eq(users.isActive, true)));
      if (adminCount.value <= 1) {
        return NextResponse.json(
          { error: "آخرین مدیر سیستم را نمی‌توان غیرفعال یا تنزل داد" },
          { status: 400 }
        );
      }
    }

    // Presence-based update: absent fields stay untouched.
    const updateData: Partial<typeof users.$inferInsert> = {
      updatedAt: new Date(),
    };
    if (body.fullName !== undefined) updateData.fullName = body.fullName;
    if (body.email !== undefined) updateData.email = body.email || null;
    if (body.phone !== undefined) updateData.phone = body.phone || null;

    if (session.role === "admin") {
      if (body.role !== undefined) updateData.role = body.role;
      if (body.isActive !== undefined) updateData.isActive = Boolean(body.isActive);
    }

    if (body.password) {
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

    return NextResponse.json({ user: updated });
  } catch (error) {
    console.error("User PUT error:", error);
    return NextResponse.json({ error: "خطای سرور" }, { status: 500 });
  }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getSession();
    if (!session)
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    if (session.role !== "admin")
      return NextResponse.json({ error: "دسترسی محدود" }, { status: 403 });

    const { id } = await params;
    const userId = parseInt(id);
    if (!Number.isInteger(userId)) {
      return NextResponse.json({ error: "کاربر یافت نشد" }, { status: 404 });
    }

    if (userId === session.userId) {
      return NextResponse.json(
        { error: "نمی‌توانید حساب خود را حذف کنید" },
        { status: 400 }
      );
    }

    const [target] = await db
      .select({ id: users.id, role: users.role, isActive: users.isActive })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    if (!target) {
      return NextResponse.json({ error: "کاربر یافت نشد" }, { status: 404 });
    }

    if (target.role === "admin" && target.isActive) {
      const [adminCount] = await db
        .select({ value: count() })
        .from(users)
        .where(and(eq(users.role, "admin"), eq(users.isActive, true)));
      if (adminCount.value <= 1) {
        return NextResponse.json(
          { error: "آخرین مدیر سیستم را نمی‌توان غیرفعال کرد" },
          { status: 400 }
        );
      }
    }

    await db
      .update(users)
      .set({ isActive: false, updatedAt: new Date() })
      .where(eq(users.id, userId));

    return NextResponse.json({ message: "کاربر غیرفعال شد" });
  } catch (error) {
    console.error("User DELETE error:", error);
    return NextResponse.json({ error: "خطای سرور" }, { status: 500 });
  }
}
