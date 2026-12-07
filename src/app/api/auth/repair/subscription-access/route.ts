import { NextResponse } from "next/server";
import { getSqlPool, sql } from "@/lib/db";
import { getBearerToken, verifyAccessToken } from "@/lib/auth/jwt";
import { isRepairIntegrationRequest } from "@/lib/auth/repair-integration";
import { getSubscriptionAccessForTenant } from "@/lib/auth/subscription";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const respond = (body: object, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store", Pragma: "no-cache" } });

/** Server-to-server subscription entitlement endpoint for the authenticated Repair workspace. */
export async function POST(request: Request) {
  if (!isRepairIntegrationRequest(request)) return respond({ error: "Unauthorized service." }, 401);

  const token = getBearerToken(request);
  const user = token ? verifyAccessToken(token) : null;
  if (!user || user.isSystemAdmin || user.isPlatformUser || !user.tenantId) {
    return respond({ error: "Invalid workspace access token." }, 401);
  }

  let body: unknown;
  try { body = await request.json(); } catch { return respond({ error: "Invalid request." }, 400); }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return respond({ error: "Invalid request." }, 400);
  }

  const input = body as { tenantId?: unknown };
  if (typeof input.tenantId !== "string" || !/^\d{1,19}$/.test(input.tenantId)) {
    return respond({ error: "Invalid tenant identifier." }, 400);
  }
  if (input.tenantId !== user.tenantId) {
    return respond({ error: "The requested tenant is not the selected tenant for this session." }, 403);
  }

  try {
    const pool = await getSqlPool();
    const membership = await pool.request()
      .input("userId", sql.BigInt, user.userId)
      .input("tenantId", sql.BigInt, user.tenantId)
      .query(`
        SELECT TOP (1) t.TenantId
        FROM dbo.TenantUsers tu
        INNER JOIN dbo.Tenants t ON t.TenantId = tu.TenantId
        WHERE tu.UserId = @userId
          AND tu.TenantId = @tenantId
          AND tu.IsActive = 1
          AND t.DeletedAt IS NULL
          AND t.Status = N'Active';
      `);

    if (!membership.recordset[0]) {
      return respond({ error: "Workspace membership is inactive.", code: "TENANT_ACCESS_REVOKED" }, 403);
    }

    const access = await getSubscriptionAccessForTenant(user.tenantId);
    return respond({ subscriptionAccess: access });
  } catch (error) {
    console.error("Repair subscription access resolution failed", error);
    return respond({ error: "Subscription access could not be resolved." }, 503);
  }
}
