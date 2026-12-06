import { NextResponse } from "next/server";
import { getSqlPool, sql } from "@/lib/db";
import { requireAuth } from "@/lib/auth/guard";
import { hasSmsEntitlementForTenant } from "@/lib/auth/subscription";
import { hasTenantSecurityPermission } from "@/lib/tenant-security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ tenantId: string }> };

function parseTenantId(value: string): string | null {
  return /^\d{1,19}$/.test(value) && BigInt(value) > 0n ? value : null;
}

export async function GET(request: Request, context: RouteContext) {
  const auth = await requireAuth(request);
  if (!auth.ok) return auth.response;

  const { tenantId: rawTenantId } = await context.params;
  const tenantId = parseTenantId(rawTenantId);
  if (!tenantId) return NextResponse.json({ error: "شناسه تعمیرگاه معتبر نیست." }, { status: 400 });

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
    if (!membership.recordset[0]) {
      return NextResponse.json({ error: "عضویت فعال در این تعمیرگاه پیدا نشد." }, { status: 403 });
    }
    if (!membership.recordset[0].IsOwner &&
        !(await hasTenantSecurityPermission(tenantId, auth.user.userId, "sms-wallet.view"))) {
      return NextResponse.json({ error: "مجوز مشاهده کیف پول پیامک را ندارید." }, { status: 403 });
    }
    if (!(await hasSmsEntitlementForTenant(tenantId))) {
      return NextResponse.json({ error: "این کسب‌وکار مجوز فعال استفاده از سرویس پیامک را ندارد.", code: "SMS_NOT_ENABLED" }, { status: 403 });
    }

    const [wallet, transactions, topups] = await Promise.all([
      pool.request().input("tenantId", sql.BigInt, tenantId).query(`
        SELECT CONVERT(VARCHAR(30), SmsWalletId) AS SmsWalletId,
               CONVERT(VARCHAR(30), PaidBalanceToman) AS PaidBalanceToman,
               CONVERT(VARCHAR(30), BonusBalanceToman) AS BonusBalanceToman,
               CONVERT(VARCHAR(30), PaidReservedToman) AS PaidReservedToman,
               CONVERT(VARCHAR(30), BonusReservedToman) AS BonusReservedToman,
               IsEnabled, UpdatedAt
        FROM dbo.SmsWallets WHERE TenantId = @tenantId;
      `),
      pool.request().input("tenantId", sql.BigInt, tenantId).query(`
        SELECT TOP (20) CONVERT(VARCHAR(30), SmsWalletTransactionId) AS SmsWalletTransactionId,
               CONVERT(VARCHAR(30), TaskFlowSmsMessageId) AS TaskFlowSmsMessageId,
               TransactionType, CONVERT(VARCHAR(30), AmountToman) AS AmountToman,
               CONVERT(VARCHAR(30), PaidBalanceDeltaToman) AS PaidBalanceDeltaToman,
               CONVERT(VARCHAR(30), BonusBalanceDeltaToman) AS BonusBalanceDeltaToman,
               Description, CreatedAt
        FROM dbo.SmsWalletTransactions
        WHERE TenantId = @tenantId
        ORDER BY CreatedAt DESC, SmsWalletTransactionId DESC;
      `),
      pool.request().input("tenantId", sql.BigInt, tenantId).query(`
        SELECT TOP (10) CONVERT(VARCHAR(30), SmsTopUpRequestId) AS SmsTopUpRequestId,
               CONVERT(VARCHAR(30), AmountToman) AS AmountToman, TrackingNumber,
               Status, TenantDescription, AdminDescription, CreatedAt, DecidedAt
        FROM dbo.SmsTopUpRequests
        WHERE TenantId = @tenantId
        ORDER BY CreatedAt DESC, SmsTopUpRequestId DESC;
      `),
    ]);

    const row = wallet.recordset[0] ?? {
      PaidBalanceToman: "0", BonusBalanceToman: "0",
      PaidReservedToman: "0", BonusReservedToman: "0",
      IsEnabled: true, UpdatedAt: null,
    };
    return NextResponse.json({
      wallet: {
        paidBalanceToman: String(row.PaidBalanceToman),
        bonusBalanceToman: String(row.BonusBalanceToman),
        paidReservedToman: String(row.PaidReservedToman),
        bonusReservedToman: String(row.BonusReservedToman),
        availableToman: String(
          BigInt(row.PaidBalanceToman) + BigInt(row.BonusBalanceToman) -
          BigInt(row.PaidReservedToman) - BigInt(row.BonusReservedToman)
        ),
        isEnabled: Boolean(row.IsEnabled),
        updatedAt: row.UpdatedAt,
      },
      transactions: transactions.recordset.map((item) => ({
        ...item,
        amountToman: String(item.AmountToman),
        paidBalanceDeltaToman: String(item.PaidBalanceDeltaToman),
        bonusBalanceDeltaToman: String(item.BonusBalanceDeltaToman),
      })),
      topUpRequests: topups.recordset.map((item) => ({
        ...item,
        amountToman: String(item.AmountToman),
      })),
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("GET SMS wallet failed", error);
    return NextResponse.json({ error: "دریافت کیف پول پیامک ممکن نشد." }, { status: 503 });
  }
}
