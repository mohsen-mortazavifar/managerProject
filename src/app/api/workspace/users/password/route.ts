import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Passwords are set by users themselves through OTP invitation or password recovery. */
export async function POST() {
  return NextResponse.json({
    error: "تعیین رمز توسط مالک غیرفعال است. کاربر باید رمز خود را از طریق دعوت‌نامه یا بازیابی OTP تعیین کند.",
    code: "SELF_SERVICE_PASSWORD_REQUIRED",
  }, { status: 410, headers: { "Cache-Control": "no-store", Pragma: "no-cache" } });
}
