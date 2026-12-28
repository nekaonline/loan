import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { members, loans } from "@/db/schema";
import { and, eq, like, or, desc, count, sql } from "drizzle-orm";
import { getSession } from "@/lib/auth";
import {
  generateMemberCode,
  getIranTodayISO,
  normalizeDateInput,
  normalizeCodeDigits,
  parsePagination,
} from "@/lib/utils";

export async function GET(req: NextRequest) {
  try {
    const session = await getSession();
    if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const { searchParams } = new URL(req.url);
    const search = searchParams.get("search") || "";
    const { page, limit, offset } = parsePagination(
      searchParams.get("page"),
      searchParams.get("limit")
    );
    const activeOnly = searchParams.get("active") === "true";

    // One shared condition set for both the page query and the total count
    // (previously the count ignored `active` and employeeId searches).
    const conditions = [];
    if (search) {
      conditions.push(
        or(
          like(members.firstName, `%${search}%`),
          like(members.lastName, `%${search}%`),
          like(members.nationalId, `%${search}%`),
          like(members.phone, `%${search}%`),
          like(members.memberCode, `%${search}%`),
          like(members.employeeId, `%${search}%`)
        )
      );
    }
    if (activeOnly) {
      conditions.push(eq(members.isActive, true));
    }
    const whereClause = conditions.length ? and(...conditions) : undefined;

    const [totalResult] = await db
      .select({ count: count() })
      .from(members)
      .where(whereClause);

    const results = await db
      .select({
        id: members.id,
        memberCode: members.memberCode,
        firstName: members.firstName,
        lastName: members.lastName,
        nationalId: members.nationalId,
        phone: members.phone,
        phone2: members.phone2,
        email: members.email,
        address: members.address,
        city: members.city,
        department: members.department,
        jobTitle: members.jobTitle,
        employeeId: members.employeeId,
        isActive: members.isActive,
        joinDate: members.joinDate,
        guarantorName: members.guarantorName,
        guarantorPhone: members.guarantorPhone,
        notes: members.notes,
        createdAt: members.createdAt,
      })
      .from(members)
      .where(whereClause)
      .orderBy(desc(members.createdAt))
      .limit(limit)
      .offset(offset);

    return NextResponse.json({
      members: results,
      total: totalResult.count,
      page,
      limit,
    });
  } catch (error) {
    console.error("Members GET error:", error);
    return NextResponse.json({ error: "خطای سرور" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const session = await getSession();
    if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    if (session.role === "viewer") return NextResponse.json({ error: "دسترسی محدود" }, { status: 403 });

    const body = await req.json();

    if (!body.firstName || !body.lastName || !body.nationalId || !body.phone) {
      return NextResponse.json(
        { error: "نام، نام خانوادگی، کد ملی و تلفن عضو الزامی است" },
        { status: 400 }
      );
    }
    const nationalId = normalizeCodeDigits(body.nationalId);
    const phone = normalizeCodeDigits(body.phone);

    // Check duplicate national ID
    const existing = await db
      .select({ id: members.id })
      .from(members)
      .where(eq(members.nationalId, nationalId))
      .limit(1);

    if (existing.length > 0) {
      return NextResponse.json({ error: "کد ملی تکراری است" }, { status: 400 });
    }

    const memberCode = generateMemberCode();

    const [newMember] = await db
      .insert(members)
      .values({
        memberCode,
        firstName: body.firstName,
        lastName: body.lastName,
        nationalId,
        phone,
        phone2: body.phone2 || null,
        email: body.email || null,
        address: body.address || null,
        city: body.city || null,
        postalCode: body.postalCode || null,
        birthDate: normalizeDateInput(body.birthDate),
        jobTitle: body.jobTitle || null,
        department: body.department || null,
        employeeId: body.employeeId || null,
        guarantorName: body.guarantorName || null,
        guarantorPhone: body.guarantorPhone || null,
        guarantorNationalId: body.guarantorNationalId || null,
        guarantorId: body.guarantorId ? parseInt(body.guarantorId) : null,
        isActive: true,
        notes: body.notes || null,
        joinDate: normalizeDateInput(body.joinDate) || getIranTodayISO(),
        createdBy: session.userId,
      })
      .returning();

    return NextResponse.json({ member: newMember }, { status: 201 });
  } catch (error) {
    console.error("Members POST error:", error);
    return NextResponse.json({ error: "خطای سرور" }, { status: 500 });
  }
}
