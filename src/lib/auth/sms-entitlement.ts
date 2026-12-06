import { getSqlPool, sql } from "@/lib/db";

export type TenantSmsEntitlement = {
  enabled: boolean;
  maxSmsPerMonth: number;
  subscriptionEndsAt: string | null;
  reason: "SUBSCRIPTION_REQUIRED" | "SMS_NOT_INCLUDED_IN_PLAN" | "SMS_WALLET_DISABLED" | null;
};

/**
 * SMS is an explicit subscription-plan capability: MaxSmsPerMonth must be
 * greater than zero, and the tenant wallet must not be administratively disabled.
 */
export async function getTenantSmsEntitlement(tenantId: string | number): Promise<TenantSmsEntitlement> {
  const pool = await getSqlPool();
  const result = await pool.request()
    .input("tenantId", sql.BigInt, tenantId)
    .query(`
      SELECT TOP (1)
        p.MaxSmsPerMonth,
        s.EndsAt AS SubscriptionEndsAt,
        CASE WHEN w.SmsWalletId IS NULL THEN CAST(1 AS BIT) ELSE w.IsEnabled END AS WalletEnabled
      FROM dbo.Tenants t
      LEFT JOIN dbo.Subscriptions s
        ON s.TenantId = t.TenantId
       AND s.Status = N'Active'
       AND s.StartsAt <= SYSUTCDATETIME()
       AND s.EndsAt > SYSUTCDATETIME()
      LEFT JOIN dbo.SubscriptionPlans p ON p.SubscriptionPlanId = s.SubscriptionPlanId
      LEFT JOIN dbo.SmsWallets w ON w.TenantId = t.TenantId
      WHERE t.TenantId = @tenantId
        AND t.DeletedAt IS NULL
        AND t.Status = N'Active'
      ORDER BY s.EndsAt DESC, s.SubscriptionId DESC;
    `);

  const row = result.recordset[0];
  if (!row || row.MaxSmsPerMonth == null) {
    return { enabled: false, maxSmsPerMonth: 0, subscriptionEndsAt: null, reason: "SUBSCRIPTION_REQUIRED" };
  }

  const maxSmsPerMonth = Number(row.MaxSmsPerMonth);
  const walletEnabled = Boolean(row.WalletEnabled);
  const subscriptionEndsAt = row.SubscriptionEndsAt == null
    ? null
    : new Date(row.SubscriptionEndsAt).toISOString();
  if (maxSmsPerMonth <= 0) {
    return { enabled: false, maxSmsPerMonth, subscriptionEndsAt: subscriptionEndsAt, reason: "SMS_NOT_INCLUDED_IN_PLAN" };
  }
  if (!walletEnabled) {
    return { enabled: false, maxSmsPerMonth, subscriptionEndsAt: subscriptionEndsAt, reason: "SMS_WALLET_DISABLED" };
  }

  return {
    enabled: true,
    maxSmsPerMonth,
    subscriptionEndsAt: subscriptionEndsAt,
    reason: null,
  };
}
