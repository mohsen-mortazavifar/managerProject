import { NextResponse } from "next/server";
import { getSqlPool, sql } from "@/lib/db";
import { hashPassword, isPasswordPolicyValid } from "@/lib/auth/password";
import { requireAuth } from "@/lib/auth/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const auth = await requireAuth(request);
  if (!auth.ok) return auth.response;
  if (auth.user.isPlatformUser || auth.user.isSystemAdmin) {
    return NextResponse.json({ error: "این عملیات مخصوص حساب کسب‌وکار است." }, { status: 403 });
  }

  let body: unknown;
  try { body = await request.json(); } catch {
    return NextResponse.json({ error: "درخواست نامعتبر است." }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      typeof (body as { password?: unknown }).password !== "string") {
    return NextResponse.json({ error: "رمز عبور معتبر نیست." }, { status: 400 });
  }
  const password = (body as { password: string }).password;
  if (!isPasswordPolicyValid(password)) {
    return NextResponse.json({ error: "رمز عبور باید حداقل ۱۲ کاراکتر و شامل حداقل یک حرف انگلیسی، یک عدد و یک نماد مانند @ باشد." }, { status: 400 });
  }

  try {
    const pool = await getSqlPool();
    const account = await pool.request().input("userId", sql.BigInt, auth.user.userId).input("tenantId", sql.BigInt, auth.user.tenantId).query(`
      SELECT TOP (1) MobileVerifiedAt, IsPlatformUser, IsSystemAdmin, Email, Mobile, FullName
      FROM dbo.Users WHERE UserId = @userId AND DeletedAt IS NULL AND IsActive = 1;
    `);
    const row = account.recordset[0];
    if (!row || !row.MobileVerifiedAt || Boolean(row.IsPlatformUser) || Boolean(row.IsSystemAdmin)) {
      return NextResponse.json({ error: "برای تعیین رمز عبور ابتدا باید حساب کسب‌وکار با پیامک تأیید شود." }, { status: 403 });
    }
    const ownerMembership = await pool.request().input("userId", sql.BigInt, auth.user.userId).query(`
      SELECT TOP (1) tu.TenantId
      FROM dbo.TenantUsers tu
      INNER JOIN dbo.Tenants t ON t.TenantId = tu.TenantId
      WHERE tu.UserId = @userId AND tu.TenantId = @tenantId AND tu.IsOwner = 1 AND tu.IsActive = 1
        AND t.DeletedAt IS NULL AND t.Status = N'Active';
    `);
    if (!ownerMembership.recordset.length) {
      return NextResponse.json({ error: "تنظیم رمز پشتیبان فقط برای مالک فعال کسب‌وکار مجاز است." }, { status: 403 });
    }

    const passwordHash = await hashPassword(password);
    await pool.request().input("userId", sql.BigInt, auth.user.userId)
      .input("passwordHash", sql.NVarChar(500), passwordHash).query(`
        UPDATE dbo.Users
        SET PasswordHash = @passwordHash, UpdatedAt = SYSUTCDATETIME()
        WHERE UserId = @userId AND DeletedAt IS NULL AND IsActive = 1;
      `);

    // Provision the tenant-local owner only after the owner has chosen a password.
    // The worker creates/migrates the database first and no longer seeds a passwordless user.
    const tenantId = ownerMembership.recordset[0]?.TenantId;
    if (!tenantId) {
      return NextResponse.json({ error: "کسب‌وکار مالک پیدا نشد." }, { status: 409 });
    }

    const { syncTenantSecurityUser } = await import("@/lib/tenant-security");
    await syncTenantSecurityUser({
      tenantId,
      masterUserId: auth.user.userId,
      userName: String(row.Mobile || row.Email || `owner-${auth.user.userId}`).trim().slice(0, 100),
      displayName: String(row.FullName || row.Mobile || row.Email || `owner-${auth.user.userId}`).trim().slice(0, 150),
      passwordHash,
      roleId: 1,
      isActive: true,
    });

    return NextResponse.json(
      { message: "رمز عبور تنظیم شد و حساب مالک در دیتابیس کسب‌وکار همگام شد." },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return NextResponse.json({ error: "تنظیم رمز عبور موقتاً ممکن نیست." }, { status: 503 });
  }
}
