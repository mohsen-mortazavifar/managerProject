import { createHash, randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { getSqlPool, sql } from "@/lib/db";
import { generateOtp, hashOtp, normalizeMobile, OTP_MAX_ATTEMPTS, OTP_RESEND_COOLDOWN_SECONDS, OTP_TTL_SECONDS, sendOtpSms } from "@/lib/auth/otp";
import { getLoginClientIp } from "@/lib/auth/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const json = (body: object, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store", Pragma: "no-cache" } });
const digest = (value: string) => createHash("sha256").update(value, "utf8").digest();

export async function POST(request: Request) {
  let body: unknown;
  try { body = await request.json(); } catch { return json({ error: "درخواست نامعتبر است." }, 400); }
  if (!body || typeof body !== "object" || Array.isArray(body) || typeof (body as {mobile?:unknown}).mobile !== "string") {
    return json({ error: "شماره موبایل معتبر نیست." }, 400);
  }
  let mobile: string;
  try { mobile = normalizeMobile(String((body as {mobile:string}).mobile)); }
  catch { return json({ error: "شماره موبایل معتبر نیست." }, 400); }

  const challengeId = randomUUID().toLowerCase();
  const genericMessage = "اگر این شماره متعلق به حساب فعال و تأییدشده‌ای باشد، کد بازیابی برای آن ارسال می‌شود.";
  try {
    const pool = await getSqlPool();
    const userResult = await pool.request().input("mobile", sql.NVarChar(40), mobile).query(`
      SELECT TOP (1) UserId FROM dbo.Users
      WHERE Mobile = @mobile AND IsActive = 1 AND DeletedAt IS NULL
        AND MobileVerifiedAt IS NOT NULL AND IsSystemAdmin = 0 AND IsPlatformUser = 0;
    `);
    const user = userResult.recordset[0];
    if (!user) return json({ message: genericMessage, challengeId });

    const ip = getLoginClientIp(request);
    const ipHash = ip ? digest(ip) : null;
    const limits = await pool.request().input("mobile", sql.NVarChar(40), mobile)
      .input("ipHash", sql.VarBinary(32), ipHash).query(`
        SELECT
          (SELECT COUNT_BIG(*) FROM dbo.PasswordResetOtpChallenges WHERE Mobile=@mobile AND CreatedAt >= DATEADD(hour,-1,SYSUTCDATETIME())) AS MobileCount,
          (SELECT COUNT_BIG(*) FROM dbo.PasswordResetOtpChallenges WHERE @ipHash IS NOT NULL AND ClientIpHash=@ipHash AND CreatedAt >= DATEADD(hour,-1,SYSUTCDATETIME())) AS IpCount,
          (SELECT TOP (1) CreatedAt FROM dbo.PasswordResetOtpChallenges WHERE Mobile=@mobile ORDER BY CreatedAt DESC) AS LastCreatedAt;
      `);
    const row = limits.recordset[0];
    if (Number(row?.MobileCount ?? 0) >= 5 || Number(row?.IpCount ?? 0) >= 20 ||
        (row?.LastCreatedAt && new Date(row.LastCreatedAt).getTime() > Date.now() - OTP_RESEND_COOLDOWN_SECONDS * 1000)) {
      return json({ message: "برای ارسال کد باید کمی صبر کنید.", challengeId }, 429);
    }

    const otp = generateOtp();
    await pool.request()
      .input("challengeId", sql.UniqueIdentifier, challengeId)
      .input("userId", sql.BigInt, user.UserId)
      .input("mobile", sql.NVarChar(40), mobile)
      .input("otpHash", sql.VarBinary(32), hashOtp(challengeId, otp))
      .input("expiresAt", sql.DateTime2, new Date(Date.now() + OTP_TTL_SECONDS * 1000))
      .input("maxAttempts", sql.Int, OTP_MAX_ATTEMPTS)
      .input("ipHash", sql.VarBinary(32), ipHash)
      .query(`
        INSERT INTO dbo.PasswordResetOtpChallenges
          (ChallengeId, UserId, Mobile, OtpHash, ExpiresAt, MaxAttempts, ClientIpHash)
        VALUES (@challengeId, @userId, @mobile, @otpHash, @expiresAt, @maxAttempts, @ipHash);
      `);
    try { await sendOtpSms(mobile, otp); }
    catch {
      await pool.request().input("challengeId", sql.UniqueIdentifier, challengeId)
        .query("UPDATE dbo.PasswordResetOtpChallenges SET ConsumedAt=SYSUTCDATETIME() WHERE ChallengeId=@challengeId;");
    }
    return json({ message: genericMessage, challengeId });
  } catch {
    return json({ error: "درخواست بازیابی فعلاً در دسترس نیست." }, 503);
  }
}
