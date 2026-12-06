import { NextResponse } from "next/server";
import { getSqlPool, sql } from "@/lib/db";
import { requireAuth } from "@/lib/auth/guard";
import { hasSmsEntitlementForTenant } from "@/lib/auth/subscription";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ tenantId: string }> };

/** Exposes only the tenant SMS entitlement flag; no wallet balance or ledger data. */
export async function GET(request: Request, context: RouteContext) {
  const auth = await requireAuth(request);
  if (!auth.ok) return auth.response;

  const { tenantId } = await context.params;
  if (!/^\d{1,19}$/.test(tenantId) || BigInt(tenantId) <= 0n) {
    return NextResponse.json({ error: "شناسه تعمیرگاه معتبر نیست." }, { status: 400 });
  }

  try {
    const pool = await getSqlPool();
    const membership = await pool.request()
      .input("userId", sql.BigInt, auth.user.userId)
      .input("tenantId", sql.BigInt, tenantId)
      .query(`
        SELECT TOP (1) 1 AS IsMember
        FROM dbo.TenantUsers tu
        INNER JOIN dbo.Tenants t ON t.TenantId = tu.TenantId
        WHERE tu.UserId = @userId AND tu.TenantId = @tenantId
          AND tu.IsActive = 1 AND t.DeletedAt IS NULL AND t.Status = N'Active';
      `);
    if (!membership.recordset[0]) {
      return NextResponse.json({ error: "عضویت فعال در این تعمیرگاه پیدا نشد." }, { status: 403 });
    }

    const enabled = await hasSmsEntitlementForTenant(tenantId);
    return NextResponse.json({ enabled }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("GET SMS entitlement failed", error);
    return NextResponse.json({ error: "بررسی مجوز سرویس پیامک انجام نشد." }, { status: 503 });
  }
}
