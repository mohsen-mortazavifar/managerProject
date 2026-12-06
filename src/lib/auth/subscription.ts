import { getSqlPool, sql } from "@/lib/db";

/**
 * Checks whether a specific tenant has a currently valid active subscription.
 * This function is intentionally read-only: subscription-worker owns all
 * subscription lifecycle transitions.
 */
export async function hasActiveSubscriptionForTenant(tenantId: string | number): Promise<boolean> {
  const pool = await getSqlPool();

  const entitlement = await pool.request()
    .input("tenantId", sql.BigInt, tenantId)
    .query(`
      SELECT TOP (1) s.SubscriptionId
      FROM dbo.Subscriptions s
      INNER JOIN dbo.Tenants t ON t.TenantId = s.TenantId
      WHERE s.TenantId = @tenantId
        AND t.DeletedAt IS NULL
        AND t.Status = N'Active'
        AND s.Status = N'Active'
        AND s.StartsAt <= SYSUTCDATETIME()
        AND s.EndsAt > SYSUTCDATETIME()
      ORDER BY s.EndsAt DESC, s.SubscriptionId DESC;
    `);

  return entitlement.recordset.length === 1;
}

/**
 * Checks the subscription attached to the user's single active tenant
 * membership. A user linked to zero or multiple active tenants has no
 * unambiguous subscription context and is denied until the relationship
 * is resolved.
 */
export async function hasActiveSubscriptionForUser(userId: string | number): Promise<boolean> {
  const pool = await getSqlPool();

  const memberships = await pool.request()
    .input("userId", sql.BigInt, userId)
    .query(`
      SELECT TOP (2) t.TenantId
      FROM dbo.TenantUsers tu
      INNER JOIN dbo.Tenants t ON t.TenantId = tu.TenantId
      WHERE tu.UserId = @userId
        AND tu.IsActive = 1
        AND t.DeletedAt IS NULL
        AND t.Status = N'Active'
      ORDER BY t.TenantId;
    `);

  // Never choose an arbitrary tenant when the account has multiple memberships.
  if (memberships.recordset.length !== 1) return false;

  return hasActiveSubscriptionForTenant(memberships.recordset[0].TenantId);
}


/** SMS requires an active tenant subscription and an enabled tenant SMS wallet. */
export async function hasSmsEntitlementForTenant(tenantId: string | number): Promise<boolean> {
  if (!(await hasActiveSubscriptionForTenant(tenantId))) return false;
  const pool = await getSqlPool();
  const result = await pool.request()
    .input("tenantId", sql.BigInt, tenantId)
    .query(`
      SELECT TOP (1) IsEnabled
      FROM dbo.SmsWallets
      WHERE TenantId = @tenantId;
    `);
  // Preserve the existing default: a tenant without a wallet row is enabled
  // and its first top-up request can initialize the wallet.
  return result.recordset.length === 0 || Boolean(result.recordset[0].IsEnabled);
}
