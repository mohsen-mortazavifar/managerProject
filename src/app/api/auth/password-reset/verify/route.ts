import { NextResponse } from "next/server";
import { getSqlPool, sql } from "@/lib/db";
import { normalizeMobile, safeCompareOtpHash } from "@/lib/auth/otp";
import { hashPassword, isPasswordPolicyValid } from "@/lib/auth/password";
import { ensureTenantSecurityOwnerPassword, updateTenantSecurityUserPasswordHash } from "@/lib/tenant-security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const json = (body: object, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store", Pragma: "no-cache" } });

export async function POST(request: Request) {
  let body: unknown;
  try { body = await request.json(); } catch { return json({ error: "درخواست نامعتبر است." }, 400); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: "درخواست نامعتبر است." }, 400);
  const input = body as { mobile?: unknown; challengeId?: unknown; code?: unknown; password?: unknown; confirmPassword?: unknown };
  if (typeof input.mobile !== "string" || typeof input.challengeId !== "string" ||
      !/^[0-9a-f-]{36}$/i.test(input.challengeId) || typeof input.code !== "string" ||
      !/^\d{6}$/.test(input.code) || typeof input.password !== "string" ||
      !isPasswordPolicyValid(input.password) ||
      input.password !== input.confirmPassword) {
    return json({ error: "اطلاعات بازیابی معتبر نیست؛ رمز باید حداقل ۱۲ کاراکتر و شامل حرف انگلیسی، عدد و نماد (مانند @) باشد و تکرار آن مطابقت داشته باشد." }, 400);
  }
  let mobile: string;
  try { mobile = normalizeMobile(input.mobile); } catch { return json({ error: "کد یا شماره موبایل معتبر نیست." }, 400); }

  let masterPasswordSaved = false;
  try {
    const pool = await getSqlPool();
    const tx = new sql.Transaction(pool);
    await tx.begin();
    let userId: string | null = null;
    try {
      const found = await new sql.Request(tx)
        .input("challengeId", sql.UniqueIdentifier, input.challengeId)
        .input("mobile", sql.NVarChar(40), mobile)
        .query(`
          SELECT c.ChallengeId, c.UserId, c.OtpHash, c.ExpiresAt, c.Attempts, c.MaxAttempts, c.ConsumedAt,
                 u.IsActive, u.DeletedAt, u.MobileVerifiedAt, u.Mobile, u.FullName
          FROM dbo.PasswordResetOtpChallenges c WITH (UPDLOCK, HOLDLOCK)
          INNER JOIN dbo.Users u WITH (UPDLOCK, HOLDLOCK) ON u.UserId=c.UserId
          WHERE c.ChallengeId=@challengeId AND c.Mobile=@mobile AND u.Mobile=@mobile;
        `);
      const row = found.recordset[0];
      if (!row || row.ConsumedAt || row.DeletedAt || !Boolean(row.IsActive) || !row.MobileVerifiedAt ||
          new Date(row.ExpiresAt).getTime() <= Date.now() || Number(row.Attempts) >= Number(row.MaxAttempts)) {
        await tx.rollback();
        return json({ error: "کد معتبر نیست یا منقضی شده است." }, 400);
      }
      if (!safeCompareOtpHash(Buffer.from(row.OtpHash), String(row.ChallengeId).toLowerCase(), input.code)) {
        await new sql.Request(tx).input("challengeId", sql.UniqueIdentifier, input.challengeId)
          .query("UPDATE dbo.PasswordResetOtpChallenges SET Attempts=Attempts+1 WHERE ChallengeId=@challengeId;");
        await tx.commit();
        return json({ error: "کد معتبر نیست یا منقضی شده است." }, 400);
      }

      const passwordHash = await hashPassword(input.password);
      const consumed = await new sql.Request(tx).input("challengeId", sql.UniqueIdentifier, input.challengeId)
        .query("UPDATE dbo.PasswordResetOtpChallenges SET ConsumedAt=SYSUTCDATETIME() WHERE ChallengeId=@challengeId AND ConsumedAt IS NULL;");
      if (consumed.rowsAffected[0] !== 1) throw new Error("OTP_ALREADY_CONSUMED");
      const masterUpdate = await new sql.Request(tx).input("userId", sql.BigInt, row.UserId)
        .input("passwordHash", sql.NVarChar(1000), passwordHash)
        .query("UPDATE dbo.Users SET PasswordHash=@passwordHash, UpdatedAt=SYSUTCDATETIME() WHERE UserId=@userId AND IsActive=1 AND DeletedAt IS NULL;");
      if (masterUpdate.rowsAffected[0] !== 1) throw new Error("MASTER_PASSWORD_UPDATE_FAILED");
      userId = String(row.UserId);
      await tx.commit();
      masterPasswordSaved = true;

      const memberships = await pool.request().input("userId", sql.BigInt, userId).query(`
        SELECT TenantId, IsOwner FROM dbo.TenantUsers
        WHERE UserId=@userId AND IsActive=1;
      `);
      if (memberships.recordset.length === 0)
        throw new Error("TENANT_ACTIVE_MEMBERSHIP_NOT_FOUND");

      const userName = String(row.Mobile || mobile).trim();
      const displayName = String(row.FullName || row.Mobile || mobile).trim();
      for (const membership of memberships.recordset) {
        if (Boolean(membership.IsOwner)) {
          await ensureTenantSecurityOwnerPassword(
            membership.TenantId, userId, userName, displayName, passwordHash,
          );
        } else {
          await updateTenantSecurityUserPasswordHash(membership.TenantId, userId, passwordHash);
        }
      }
      return json({ message: "رمز عبور با موفقیت تغییر کرد و حساب تعمیرگاه همگام شد. اکنون می‌توانید وارد شوید." });
    } catch (error) {
      try { await tx.rollback(); } catch { /* transaction may already be complete */ }
      throw error;
    }
  } catch (error) {
    console.error("Password reset verification failed", error);
    return masterPasswordSaved
      ? json({ error: "رمز در حساب مرکزی ثبت شد، اما همگام‌سازی حساب تعمیرگاه کامل نشد. دوباره درخواست کد بازیابی کنید تا همگام‌سازی تکرار شود.", code: "TENANT_PASSWORD_SYNC_FAILED" }, 503)
      : json({ error: "ثبت رمز جدید انجام نشد. لطفاً دوباره تلاش کنید." }, 503);
  }
}
