import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { getSqlPool, sql } from "@/lib/db";
import { verifyPassword } from "@/lib/auth/password";
import { createAccessToken, JWT_TTL_SECONDS } from "@/lib/auth/jwt";
import { normalizeMobile } from "@/lib/auth/otp";
import { checkLoginRateLimit, getLoginClientIp, recordLoginAttempt } from "@/lib/auth/rate-limit";
import { hasActiveSubscriptionForTenant } from "@/lib/auth/subscription";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function serviceAllowed(request: Request) {
  const expected = process.env.REPAIR_INTEGRATION_SECRET ?? "";
  const supplied = request.headers.get("x-repair-integration-key") ?? "";
  if (Buffer.byteLength(expected, "utf8") < 32) return false;
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(supplied, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

const respond = (data: object, status = 200) =>
  NextResponse.json(data, { status, headers: { "Cache-Control": "no-store", Pragma: "no-cache" } });

export async function POST(request: Request) {
  if (!serviceAllowed(request)) return respond({ error: "Unauthorized service." }, 401);
  let body: unknown;
  try { body = await request.json(); } catch { return respond({ error: "Invalid request." }, 400); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return respond({ error: "Invalid request." }, 400);

  const input = body as { mobile?: unknown; password?: unknown; tenantId?: unknown };
  if (typeof input.mobile !== "string" || typeof input.password !== "string" ||
    input.password.length < 1 || input.password.length > 1024 ||
    (input.tenantId !== undefined && (typeof input.tenantId !== "string" || !/^\d{1,19}$/.test(input.tenantId)))) {
    return respond({ error: "Invalid credentials." }, 400);
  }

  let mobile: string;
  try { mobile = normalizeMobile(input.mobile); } catch {
    return respond({ error: "موبایل یا پسورد اشتباه است." }, 401);
  }
  const ip = getLoginClientIp(request);

  try {
    const limit = await checkLoginRateLimit(mobile, ip);
    if (!limit.allowed) return respond({ error: "Too many login attempts." }, 429);
    const pool = await getSqlPool();
    const result = await pool.request().input("mobile", sql.NVarChar(40), mobile).query(`
      SELECT TOP (1) UserId, Mobile, Email, PasswordHash, FullName, IsActive,
        IsSystemAdmin, IsPlatformUser, MobileVerifiedAt
      FROM dbo.Users WHERE Mobile=@mobile AND DeletedAt IS NULL;
    `);
    const user = result.recordset[0];
    const valid = user?.PasswordHash ? await verifyPassword(input.password, String(user.PasswordHash)) : false;
    if (!user || !valid || !Boolean(user.IsActive) || !user.MobileVerifiedAt ||
      Boolean(user.IsSystemAdmin) || Boolean(user.IsPlatformUser)) {
      await recordLoginAttempt(mobile, ip, false, request);
      return respond({ error: "موبایل یا پسورد اشتباه است." }, 401);
    }

    // Resolve workspace membership independently from database provisioning.
    // A valid active membership must remain selectable even when its database is
    // missing/inactive or its subscription is expired.
    const memberships = await pool.request().input("userId", sql.BigInt, user.UserId)
      .input("tenantId", sql.BigInt, typeof input.tenantId === "string" ? input.tenantId : null).query(`
      SELECT tu.TenantUserId, tu.TenantId, tu.IsOwner,
        t.Name AS TenantName, t.Code AS TenantCode
      FROM dbo.TenantUsers tu
      INNER JOIN dbo.Tenants t ON t.TenantId=tu.TenantId
      WHERE tu.UserId=@userId AND tu.IsActive=1 AND t.Status=N'Active' AND t.DeletedAt IS NULL
        AND (@tenantId IS NULL OR tu.TenantId = @tenantId)
      ORDER BY tu.IsOwner DESC, tu.TenantUserId;
    `);

    if (memberships.recordset.length === 0) {
      await recordLoginAttempt(mobile, ip, false, request);
      if (input.tenantId) return respond({ error: "عضویت فعال در فضای کاری انتخاب‌شده وجود ندارد.", code: "TENANT_ACCESS_REVOKED" }, 403);
      return respond({ error: "هیچ فضای کاری فعالی برای این حساب پیدا نشد.", code: "NO_ACTIVE_WORKSPACE" }, 403);
    }
    if (typeof input.tenantId !== "string" && memberships.recordset.length > 1) {
      return respond({
        error: "برای ورود، فضای کاری موردنظر را انتخاب کنید.",
        code: "TENANT_SELECTION_REQUIRED",
        workspaces: memberships.recordset.map((item) => ({
          tenantId: String(item.TenantId), tenantName: String(item.TenantName),
          tenantCode: String(item.TenantCode), isOwner: Boolean(item.IsOwner),
        })),
      }, 409);
    }

    const m = memberships.recordset[0];
    const databaseResult = await pool.request().input("tenantId", sql.BigInt, m.TenantId).query(`
      SELECT TOP (1) TenantDatabaseId, DatabaseName, ServerName, SchemaVersion
      FROM dbo.TenantDatabases
      WHERE TenantId=@tenantId AND IsActive=1
      ORDER BY CreatedAt DESC, TenantDatabaseId DESC;
    `);
    const database = databaseResult.recordset[0];
    if (!database || !String(database.DatabaseName ?? "").trim() || !String(database.ServerName ?? "").trim()) {
      return respond({ error: "بانک اطلاعاتی فضای کاری انتخاب‌شده فعال یا کامل نیست.", code: "TENANT_DATABASE_NOT_READY" }, 503);
    }

    const subscriptionIsActive = await hasActiveSubscriptionForTenant(m.TenantId);
    if (!subscriptionIsActive) {
      await recordLoginAttempt(mobile, ip, false, request);
      return respond({
        error: "اشتراک شما به پایان رسیده است لطفا نسبت به تهیه و فعال سازی اشتراک  اقدام فرمائید.",
        code: "SUBSCRIPTION_REQUIRED",
      }, 403);
    }

    const publicUser = {
      userId: String(user.UserId), email: user.Email == null ? "" : String(user.Email),
      fullName: String(user.FullName), isSystemAdmin: false, isPlatformUser: false,
      tenantId: String(m.TenantId),
    };
    const accessToken = createAccessToken(publicUser);
    await recordLoginAttempt(mobile, ip, true, request);
    return respond({
      accessToken, tokenType: "Bearer", expiresIn: JWT_TTL_SECONDS, user: publicUser,
      membership: {
        tenantUserId: String(m.TenantUserId), tenantId: String(m.TenantId),
        isOwner: Boolean(m.IsOwner), tenantName: String(m.TenantName), tenantCode: String(m.TenantCode),
      },
      database: {
        tenantDatabaseId: String(database.TenantDatabaseId), databaseName: String(database.DatabaseName),
        serverName: String(database.ServerName), schemaVersion: database.SchemaVersion == null ? null : String(database.SchemaVersion),
      },
    });
  } catch (error) {
    console.error("Repair integration login failed", error);
    return respond({ error: "فرآیند احراز هویت موقتا در دسترس نیست." }, 503);
  }
}
