import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { members, loans } from "@/db/schema";
import { eq, ilike, or, and, desc, count } from "drizzle-orm";
import { getSession } from "@/lib/auth";
import {
  generateMemberCode,
  getIranTodayISO,
  normalizeDateInput,
  parseDatabaseId,
  parsePositiveIntegerInput,
} from "@/lib/utils";
import { isRecord } from "@/lib/validation";

export async function GET(req: NextRequest) {
  try {
    const session = await getSession();
    if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const { searchParams } = new URL(req.url);
    const search = (searchParams.get("search") || "").trim();
    const page = parsePositiveIntegerInput(searchParams.get("page") || "1");
    const limit = parsePositiveIntegerInput(searchParams.get("limit") || "20");
    if (search.length > 200 || page === null || limit === null || limit > 100) {
      return NextResponse.json({ error: "پارامترهای جست‌وجو یا صفحه‌بندی معتبر نیستند" }, { status: 400 });
    }
    const offset = (page - 1) * limit;
    if (!Number.isSafeInteger(offset)) {
      return NextResponse.json({ error: "شماره صفحه بیش از حد مجاز است" }, { status: 400 });
    }
    const activeOnly = searchParams.get("active") === "true";
    const filters = [];
    if (search) {
      const pattern = `%${search}%`;
      filters.push(or(
        ilike(members.firstName, pattern),
        ilike(members.lastName, pattern),
        ilike(members.nationalId, pattern),
        ilike(members.phone, pattern),
        ilike(members.memberCode, pattern),
        ilike(members.employeeId, pattern)
      ));
    }
    if (activeOnly) filters.push(eq(members.isActive, true));
    const where = filters.length ? and(...filters) : undefined;

    const query = db.select({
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
    }).from(members);

    const [totalResult] = await db
      .select({ count: count() })
      .from(members)
      .where(where);

    const results = await query
      .where(where)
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
    const guarantorId = body.guarantorId ? parseDatabaseId(body.guarantorId) : null;
    if (body.guarantorId && guarantorId === null) {
      return NextResponse.json({ error: "شناسه ضامن معتبر نیست" }, { status: 400 });
    }

    // Check duplicate national ID
    const existing = await db
      .select({ id: members.id })
      .from(members)
      .where(eq(members.nationalId, body.nationalId))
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
        nationalId: body.nationalId,
        phone: body.phone,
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
        guarantorId,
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
