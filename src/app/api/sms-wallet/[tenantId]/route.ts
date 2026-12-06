import { NextResponse } from "next/server";
import { getSqlPool, sql } from "@/lib/db";
import { requireAuth } from "@/lib/auth/guard";
import { isRepairIntegrationRequest } from "@/lib/auth/repair-integration";
import { getTenantSmsEntitlement } from "@/lib/auth/sms-entitlement";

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
    if (!membership.recordset[0] || (!Boolean(membership.recordset[0].IsOwner) && !isRepairIntegrationRequest(request))) {
      return NextResponse.json({ error: "مشاهده کیف پول فقط برای مالک یا درخواست معتبر سامانه تعمیرات مجاز است." }, { status: 403 });
    }

    const [wallet, transactions, topups, smsEntitlement] = await Promise.all([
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
        SELECT TOP (50) CONVERT(VARCHAR(30), SmsWalletTransactionId) AS SmsWalletTransactionId,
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
        SELECT TOP (20) CONVERT(VARCHAR(30), SmsTopUpRequestId) AS SmsTopUpRequestId,
               CONVERT(VARCHAR(30), AmountToman) AS AmountToman, TrackingNumber,
               Status, TenantDescription, AdminDescription, CreatedAt, DecidedAt
        FROM dbo.SmsTopUpRequests
        WHERE TenantId = @tenantId
        ORDER BY CreatedAt DESC, SmsTopUpRequestId DESC;
      `),
      getTenantSmsEntitlement(tenantId),
    ]);

    const row = wallet.recordset[0] ?? {
      PaidBalanceToman: "0", BonusBalanceToman: "0",
      PaidReservedToman: "0", BonusReservedToman: "0",
      IsEnabled: true, UpdatedAt: null,
    };
    return NextResponse.json({
      smsEntitlement,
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
