import { NextResponse } from "next/server";
import { getSqlPool, sql } from "@/lib/db";
import { requireAuth } from "@/lib/auth/guard";
import { isRepairIntegrationRequest } from "@/lib/auth/repair-integration";
import { getTenantSmsEntitlement } from "@/lib/auth/sms-entitlement";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ tenantId: string }> };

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
        SELECT TOP (1) tu.IsOwner
        FROM dbo.TenantUsers tu
        INNER JOIN dbo.Tenants t ON t.TenantId = tu.TenantId
        WHERE tu.UserId = @userId AND tu.TenantId = @tenantId
          AND tu.IsActive = 1 AND t.DeletedAt IS NULL AND t.Status = N'Active';
      `);
    const isOwner = Boolean(membership.recordset[0]?.IsOwner);
    if (!membership.recordset[0] || (!isOwner && !isRepairIntegrationRequest(request))) {
      return NextResponse.json({ error: "مشاهده وضعیت مجوز پیامک برای این کسب‌وکار مجاز نیست." }, { status: 403 });
    }

    const smsEntitlement = await getTenantSmsEntitlement(tenantId);
    return NextResponse.json({ smsEntitlement }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("GET tenant SMS entitlement failed", error);
    return NextResponse.json({ error: "بررسی مجوز پیامک کسب‌وکار انجام نشد." }, { status: 503 });
  }
}
