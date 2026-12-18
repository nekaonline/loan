import { NextRequest, NextResponse } from "next/server";
import { findMemberForInquiry } from "@/lib/public-lookup";
import { clientKey, rateLimit } from "@/lib/rate-limit";
import { isRecord } from "@/lib/validation";

export async function POST(req: NextRequest) {
  if (!rateLimit(`inquiry:${clientKey(req.headers)}`, 10, 10 * 60_000)) {
    return NextResponse.json(
      { error: "تعداد درخواست‌ها زیاد است، لطفاً کمی بعد تلاش کنید" },
      { status: 429 }
    );
  }

  const body: unknown = await req.json().catch(() => null);
  if (!isRecord(body)) {
    return NextResponse.json({ error: "اطلاعات ارسالی معتبر نیست" }, { status: 400 });
  }
  const nationalId = typeof body.nationalId === "string" ? body.nationalId : "";
  const phone = typeof body.phone === "string" ? body.phone : "";
  if (!nationalId || !phone || nationalId.length > 64 || phone.length > 64) {
    return NextResponse.json(
      { error: "کد ملی و تلفن الزامی است" },
      { status: 400 }
    );
  }

  const inquiry = await findMemberForInquiry(nationalId, phone);
  if (!inquiry) {
    return NextResponse.json(
      { error: "اطلاعاتی با این مشخصات یافت نشد" },
      { status: 404 }
    );
  }
  return NextResponse.json({ inquiry });
}
