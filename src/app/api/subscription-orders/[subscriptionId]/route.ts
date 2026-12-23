import { NextResponse } from "next/server";
import { getSqlPool, sql } from "@/lib/db";
import { requireAuth } from "@/lib/auth/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function fail(message: string, status: number) {
  return NextResponse.json({ error: message }, { status, headers: { "Cache-Control": "no-store" } });
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ subscriptionId: string }> },
) {
  const auth = await requireAuth(request);
  if (!auth.ok) return auth.response;
  if (auth.user.isPlatformUser || auth.user.isSystemAdmin) {
    return fail("این عملیات فقط برای مالک کسب‌وکار مجاز است.", 403);
  }

  const { subscriptionId } = await context.params;
  if (!/^[1-9]\d{0,18}$/.test(subscriptionId)) {
    return fail("شناسه سفارش معتبر نیست.", 400);
  }

  try {
    const pool = await getSqlPool();
    const owner = await pool.request()
      .input("userId", sql.BigInt, auth.user.userId)
      .input("tenantId", sql.BigInt, auth.user.tenantId)
      .query(`
        SELECT TOP (1) t.TenantId, t.Status
        FROM dbo.TenantUsers tu
        INNER JOIN dbo.Tenants t ON t.TenantId = tu.TenantId
        WHERE tu.UserId = @userId
          AND tu.TenantId = @tenantId
          AND tu.IsOwner = 1
          AND tu.IsActive = 1
          AND t.DeletedAt IS NULL
        ORDER BY tu.JoinedAt DESC;
      `);

    const tenant = owner.recordset[0] as { TenantId: string | number; Status: string } | undefined;
    if (!tenant) return fail("فقط مالک کسب‌وکار می‌تواند سفارش را حذف کند.", 403);
    if (tenant.Status === "Suspended") return fail("کسب‌وکار تعلیق شده است.", 403);

    const result = await pool.request()
      .input("tenantId", sql.BigInt, tenant.TenantId)
      .input("subscriptionId", sql.BigInt, subscriptionId)
      .query(`
        SET XACT_ABORT ON;
        BEGIN TRANSACTION;

        DECLARE @LockedTenantId BIGINT;
        DECLARE @Deleted TABLE (SubscriptionId BIGINT);

        -- Use the tenant row as the serialization point shared with order creation.
        SELECT @LockedTenantId = TenantId
        FROM dbo.Tenants WITH (UPDLOCK, HOLDLOCK)
        WHERE TenantId = @tenantId AND DeletedAt IS NULL;

        IF @LockedTenantId IS NULL
          THROW 51101, 'TENANT_NOT_AVAILABLE', 1;

        IF NOT EXISTS (
          SELECT 1
          FROM dbo.Subscriptions s WITH (UPDLOCK, HOLDLOCK)
          INNER JOIN dbo.PaymentTransactions pt WITH (UPDLOCK, HOLDLOCK)
            ON pt.SubscriptionId = s.SubscriptionId
           AND pt.TenantId = s.TenantId
          WHERE s.SubscriptionId = @subscriptionId
            AND s.TenantId = @tenantId
            AND s.Status = N'PendingPayment'
            AND pt.Status = N'Pending'
            AND pt.Gateway = N'Manual'
        )
          THROW 51102, 'ORDER_NOT_DELETABLE', 1;

        DELETE pt
        FROM dbo.PaymentTransactions pt
        INNER JOIN dbo.Subscriptions s ON s.SubscriptionId = pt.SubscriptionId AND s.TenantId = pt.TenantId
        WHERE s.SubscriptionId = @subscriptionId
          AND s.TenantId = @tenantId
          AND s.Status = N'PendingPayment'
          AND pt.Status = N'Pending'
          AND pt.Gateway = N'Manual';

        DELETE FROM dbo.Subscriptions
        OUTPUT DELETED.SubscriptionId INTO @Deleted (SubscriptionId)
        WHERE SubscriptionId = @subscriptionId
          AND TenantId = @tenantId
          AND Status = N'PendingPayment';

        IF NOT EXISTS (SELECT 1 FROM @Deleted)
          THROW 51102, 'ORDER_NOT_DELETABLE', 1;

        COMMIT TRANSACTION;
        SELECT SubscriptionId FROM @Deleted;
      `);

    if (result.recordset.length === 0) {
      return fail("سفارش پرداخت‌نشده پیدا نشد یا امکان حذف آن وجود ندارد.", 409);
    }

    return NextResponse.json(
      { message: "سفارش پرداخت‌نشده حذف شد.", subscriptionId: String(result.recordset[0].SubscriptionId) },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (cause) {
    const error = cause as { number?: number };
    if (error.number === 51101) return fail("کسب‌وکار موردنظر در دسترس نیست.", 404);
    if (error.number === 51102) return fail("فقط سفارش پرداخت‌نشده با وضعیت پرداخت در انتظار و درگاه دستی قابل حذف است.", 409);
    return fail("حذف سفارش انجام نشد. ساختار دیتابیس و ارتباط پرداخت با اشتراک را بررسی کنید.", 503);
  }
}
