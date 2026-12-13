import { createHash, randomBytes, randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { getSqlPool, sql } from "@/lib/db";
import { requireAuth } from "@/lib/auth/guard";
import { getTenantSecurityRoles } from "@/lib/tenant-security";
import { generateOtp, hashOtp, normalizeMobile, OTP_MAX_ATTEMPTS, OTP_TTL_SECONDS } from "@/lib/auth/otp";
import { sendSms } from "@/lib/sms/sendSMS";
import { getLoginClientIp } from "@/lib/auth/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const json = (body: object, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
const digest = (value: string) => createHash("sha256").update(value, "utf8").digest();

async function ownerTenant(userId: string, tenantId: string) {
  const pool = await getSqlPool();
  const result = await pool.request().input("userId", sql.BigInt, userId).input("tenantId", sql.BigInt, tenantId).query(`
    SELECT TOP (1) tu.TenantId
    FROM dbo.TenantUsers tu JOIN dbo.Tenants t ON t.TenantId = tu.TenantId
    WHERE tu.UserId = @userId AND tu.TenantId = @tenantId AND tu.IsOwner = 1 AND tu.IsActive = 1
      AND t.DeletedAt IS NULL AND t.Status = N'Active'
    ORDER BY t.CreatedAt DESC;
  `);
  return result.recordset[0] ?? null;
}

export async function GET(request: Request) {
  const auth = await requireAuth(request);
  if (!auth.ok) return auth.response;
  if (auth.user.isPlatformUser) return json({ error: "این بخش مخصوص مالک کسب‌وکار است." }, 403);
  try {
    const tenant = await ownerTenant(auth.user.userId, auth.user.tenantId!);
    if (!tenant) return json({ error: "دسترسی مالک کسب‌وکار لازم است یا کسب‌وکار هنوز فعال نشده است." }, 403);
    const pool = await getSqlPool();
    const result = await pool.request().input("tenantId", sql.BigInt, tenant.TenantId).query(`
      SELECT InvitationId, RoleName, Mobile, FullName, ExpiresAt, AcceptedAt, RevokedAt, CreatedAt
      FROM dbo.WorkspaceInvitations WHERE TenantId = @tenantId
      ORDER BY CreatedAt DESC;
    `);
    return json({ invitations: result.recordset.map((r) => ({
      invitationId: String(r.InvitationId), roleName: String(r.RoleName),
      mobile: r.Mobile == null ? "" : String(r.Mobile), fullName: r.FullName == null ? "" : String(r.FullName),
      expiresAt: r.ExpiresAt, acceptedAt: r.AcceptedAt, revokedAt: r.RevokedAt, createdAt: r.CreatedAt, isExpired: new Date(r.ExpiresAt).getTime() <= Date.now()
    })) });
  } catch { return json({ error: "دریافت دعوت‌نامه‌ها انجام نشد." }, 503); }
}

export async function POST(request: Request) {
  const auth = await requireAuth(request);
  if (!auth.ok) return auth.response;
  if (auth.user.isPlatformUser) return json({ error: "این بخش مخصوص مالک کسب‌وکار است." }, 403);
  let body: unknown;
  try { body = await request.json(); } catch { return json({ error: "درخواست نامعتبر است." }, 400); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: "درخواست نامعتبر است." }, 400);
  const input = body as { roleId?: unknown; mobile?: unknown; fullName?: unknown };
  const roleId = input.roleId;
  if ((typeof roleId !== "string" && typeof roleId !== "number") || !/^[0-9]+$/.test(String(roleId))) {
    return json({ error: "نقش انتخاب‌شده معتبر نیست." }, 400);
  }
  if (typeof input.mobile !== "string" || typeof input.fullName !== "string" || !input.fullName.trim() || input.fullName.trim().length > 200) {
    return json({ error: "نام و شماره موبایل کاربر الزامی است." }, 400);
  }
  let mobile: string;
  try { mobile = normalizeMobile(input.mobile); } catch { return json({ error: "شماره موبایل معتبر نیست." }, 400); }
  const fullName = input.fullName.trim();
  try {
    const tenant = await ownerTenant(auth.user.userId, auth.user.tenantId!);
    if (!tenant) return json({ error: "دسترسی مالک کسب‌وکار لازم است یا کسب‌وکار هنوز فعال نشده است." }, 403);
    const tenantRoles = await getTenantSecurityRoles(tenant.TenantId);
    const selectedRole = tenantRoles.find((role) => role.roleId === String(roleId));
    if (!selectedRole) return json({ error: "نقش انتخاب‌شده در دیتابیس کسب‌وکار وجود ندارد." }, 400);
    const roleName = selectedRole.name;
    const pool = await getSqlPool();
    const token = randomBytes(32).toString("base64url");
    const invitationId = randomUUID();
    const challengeId = randomUUID().toLowerCase();
    const otp = generateOtp();
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const challengeExpiresAt = new Date(Date.now() + OTP_TTL_SECONDS * 1000);
    const configuredPublicOrigin = process.env.MANAGER_PUBLIC_URL?.trim();
    let origin: string;
    try {
      const publicUrl = new URL(
        configuredPublicOrigin || (process.env.NODE_ENV !== "production" ? request.url : ""),
      );
      const hostname = publicUrl.hostname.toLowerCase();
      const isInternalHost =
        hostname === "localhost" ||
        hostname === "0.0.0.0" ||
        hostname === "::1" ||
        hostname === "127.0.0.1" ||
        hostname.startsWith("127.");
      if (
        (process.env.NODE_ENV === "production" && publicUrl.protocol !== "https:") ||
        (process.env.NODE_ENV === "production" && isInternalHost)
      ) {
        throw new Error("MANAGER_PUBLIC_URL must be a public HTTPS origin.");
      }
      origin = publicUrl.origin;
    } catch {
      return json({ error: "آدرس عمومی و امن سامانه مدیریت تنظیم نشده است." }, 503);
    }
    const inviteUrl = `${origin}/join/${token}`;
    const ip = getLoginClientIp(request);
    const ipHash = ip ? digest(ip) : null;

    // Serialize all invitation reservations for this tenant on the Tenants row.
    // The transaction prevents concurrent requests from consuming the same final slot.
    const tx = new sql.Transaction(pool);
    await tx.begin();
    try {
      const capacityResult = await new sql.Request(tx)
        .input("tenantId", sql.BigInt, tenant.TenantId)
        .query(`
          SELECT TenantId, PlanMaxUsers + ExtraUsers AS MaxUsers
          FROM dbo.Tenants WITH (UPDLOCK, HOLDLOCK)
          WHERE TenantId = @tenantId AND DeletedAt IS NULL AND Status = N'Active';
        `);
      const capacity = capacityResult.recordset[0];
      if (!capacity) {
        await tx.rollback();
        return json({ error: "کسب‌وکار فعال یا قابل دسترسی نیست." }, 403);
      }

      const usageResult = await new sql.Request(tx)
        .input("tenantId", sql.BigInt, tenant.TenantId)
        .query(`
          SELECT
            (SELECT COUNT_BIG(*)
             FROM dbo.TenantUsers tu
             INNER JOIN dbo.Users u ON u.UserId = tu.UserId
             WHERE tu.TenantId = @tenantId AND tu.IsActive = 1 AND u.DeletedAt IS NULL) AS ActiveUsers,
            (SELECT COUNT_BIG(*)
             FROM dbo.WorkspaceInvitations i
             WHERE i.TenantId = @tenantId AND i.AcceptedAt IS NULL AND i.RevokedAt IS NULL
               AND i.ExpiresAt > SYSUTCDATETIME()) AS PendingInvitations;
        `);
      const activeUsers = Number(usageResult.recordset[0]?.ActiveUsers ?? 0);
      const pendingInvitations = Number(usageResult.recordset[0]?.PendingInvitations ?? 0);
      const maxUsers = Number(capacity.MaxUsers ?? 0);
      if (activeUsers + pendingInvitations >= maxUsers) {
        await tx.rollback();
        return json({
          error: maxUsers <= 0
            ? "برای این کسب‌وکار ظرفیت کاربر فعالی از طرف پلن تخصیص داده نشده است."
            : `ظرفیت کاربران تکمیل است. ظرفیت مجاز: ${maxUsers}، کاربران فعال: ${activeUsers}، دعوت‌های در انتظار: ${pendingInvitations}.`,
          code: "USER_CAPACITY_EXCEEDED",
          capacity: { maxUsers, activeUsers, pendingInvitations, availableUsers: 0 },
        }, 409);
      }

      const duplicate = await new sql.Request(tx)
        .input("tenantId", sql.BigInt, tenant.TenantId)
        .input("mobile", sql.NVarChar(40), mobile)
        .query(`
          SELECT
            CASE WHEN EXISTS (
              SELECT 1 FROM dbo.TenantUsers tu
              INNER JOIN dbo.Users u ON u.UserId = tu.UserId
              WHERE tu.TenantId = @tenantId AND tu.IsActive = 1
                AND u.Mobile = @mobile AND u.DeletedAt IS NULL
            ) THEN 1 ELSE 0 END AS AlreadyMember,
            CASE WHEN EXISTS (
              SELECT 1 FROM dbo.WorkspaceInvitations i
              WHERE i.TenantId = @tenantId AND i.Mobile = @mobile
                AND i.AcceptedAt IS NULL AND i.RevokedAt IS NULL
                AND i.ExpiresAt > SYSUTCDATETIME()
            ) THEN 1 ELSE 0 END AS PendingInvitation;
        `);
      if (Boolean(duplicate.recordset[0]?.AlreadyMember)) {
        await tx.rollback();
        return json({ error: "این شماره موبایل از قبل عضو فعال همین کسب‌وکار است." }, 409);
      }
      if (Boolean(duplicate.recordset[0]?.PendingInvitation)) {
        await tx.rollback();
        return json({ error: "برای این شماره موبایل دعوت‌نامه فعالی وجود دارد." }, 409);
      }

      const activeInvitations = await new sql.Request(tx).input("tenantId", sql.BigInt, tenant.TenantId)
        .query(`
          SELECT COUNT_BIG(*) AS Total FROM dbo.WorkspaceInvitations
          WHERE TenantId = @tenantId AND AcceptedAt IS NULL AND RevokedAt IS NULL
            AND ExpiresAt > SYSUTCDATETIME();
        `);
      if (Number(activeInvitations.recordset[0]?.Total ?? 0) >= 20) {
        await tx.rollback();
        return json({ error: "حداکثر ۲۰ دعوت‌نامه فعال مجاز است." }, 409);
      }

      await new sql.Request(tx)
        .input("invitationId", sql.UniqueIdentifier, invitationId)
        .input("tokenHash", sql.VarBinary(32), digest(token))
        .input("tenantId", sql.BigInt, tenant.TenantId)
        .input("roleName", sql.NVarChar(200), roleName)
        .input("mobile", sql.NVarChar(40), mobile)
        .input("fullName", sql.NVarChar(200), fullName)
        .input("createdByUserId", sql.BigInt, auth.user.userId)
        .input("expiresAt", sql.DateTime2, expiresAt)
        .query(`
          INSERT INTO dbo.WorkspaceInvitations
            (InvitationId, TokenHash, TenantId, RoleName, Mobile, FullName, CreatedByUserId, ExpiresAt)
          VALUES (@invitationId, @tokenHash, @tenantId, @roleName, @mobile, @fullName, @createdByUserId, @expiresAt);
        `);

      await new sql.Request(tx)
        .input("challengeId", sql.UniqueIdentifier, challengeId)
        .input("invitationId", sql.UniqueIdentifier, invitationId)
        .input("mobile", sql.NVarChar(40), mobile)
        .input("fullName", sql.NVarChar(200), fullName)
        .input("otpHash", sql.VarBinary(32), hashOtp(challengeId, otp))
        .input("expiresAt", sql.DateTime2, challengeExpiresAt)
        .input("maxAttempts", sql.Int, OTP_MAX_ATTEMPTS)
        .input("ipHash", sql.VarBinary(32), ipHash)
        .query(`
          INSERT INTO dbo.WorkspaceInviteOtpChallenges
            (ChallengeId, InvitationId, Mobile, FullName, OtpHash, ExpiresAt, MaxAttempts, ClientIpHash)
          VALUES (@challengeId, @invitationId, @mobile, @fullName, @otpHash, @expiresAt, @maxAttempts, @ipHash);
        `);
      await tx.commit();
    } catch (error) {
      try { await tx.rollback(); } catch { /* transaction may already be complete */ }
      throw error;
    }

    const sms = await sendSms(mobile, `دعوت همکاری در Repair Master\nلینک فعال‌سازی: ${inviteUrl}\nکد تأیید: ${otp}\nاعتبار کد: ۵ دقیقه`);
    if (!sms.success) {
      await pool.request().input("invitationId", sql.UniqueIdentifier, invitationId)
        .query("UPDATE dbo.WorkspaceInvitations SET RevokedAt=SYSUTCDATETIME() WHERE InvitationId=@invitationId;");
      await pool.request().input("challengeId", sql.UniqueIdentifier, challengeId)
        .query("UPDATE dbo.WorkspaceInviteOtpChallenges SET ConsumedAt=SYSUTCDATETIME() WHERE ChallengeId=@challengeId;");
      return json({ error: "ارسال پیامک دعوت انجام نشد؛ دعوت‌نامه ایجاد نشد. تنظیمات پیامک را بررسی کنید." }, 503);
    }

    return json({
      message: "دعوت‌نامه و پیامک فعال‌سازی برای شماره ثبت‌شده ارسال شد.",
      invitation: { invitationId, roleName, mobile, fullName, expiresAt: expiresAt.toISOString() },
      inviteUrl
    }, 201);
  } catch { return json({ error: "ایجاد دعوت‌نامه انجام نشد." }, 503); }
}

export async function PATCH(request: Request) {
  const auth = await requireAuth(request);
  if (!auth.ok) return auth.response;
  if (auth.user.isPlatformUser) return json({ error: "این بخش مخصوص مالک کسب‌وکار است." }, 403);
  let body: unknown;
  try { body = await request.json(); } catch { return json({ error: "درخواست نامعتبر است." }, 400); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: "درخواست نامعتبر است." }, 400);
  const id = (body as { invitationId?: unknown }).invitationId;
  if (typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id)) return json({ error: "شناسه دعوت‌نامه معتبر نیست." }, 400);
  try {
    const tenant = await ownerTenant(auth.user.userId, auth.user.tenantId!);
    if (!tenant) return json({ error: "دسترسی مالک لازم است." }, 403);
    const pool = await getSqlPool();
    const result = await pool.request().input("tenantId", sql.BigInt, tenant.TenantId)
      .input("invitationId", sql.UniqueIdentifier, id)
      .query(`
        UPDATE dbo.WorkspaceInvitations SET RevokedAt = SYSUTCDATETIME()
        WHERE TenantId = @tenantId AND InvitationId = @invitationId
          AND AcceptedAt IS NULL AND RevokedAt IS NULL;
      `);
    if (!result.rowsAffected[0]) return json({ error: "دعوت‌نامه پیدا نشد یا قبلاً استفاده/لغو شده است." }, 404);
    return json({ message: "دعوت‌نامه لغو شد." });
  } catch { return json({ error: "لغو دعوت‌نامه انجام نشد." }, 503); }
}
