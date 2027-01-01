import { getSqlPool, sql } from "@/lib/db";

export type SubscriptionAccessLevel = "full" | "read-only" | "renewal-only";

export type SubscriptionAccessSnapshot = {
  tenantId: string;
  accessLevel: SubscriptionAccessLevel;
  reason: "active" | "grace-period" | "expired" | "scheduled";
  checkedAt: string;
  validUntil: string | null;
  graceEndsAt: string | null;
  subscription: {
    subscriptionId: string;
    status: string;
    startsAt: string;
    endsAt: string;
    planName: string | null;
    maxImagesPerPeriod: number;
  } | null;
  nextSubscription: {
    subscriptionId: string;
    startsAt: string;
    endsAt: string;
    planName: string | null;
  } | null;
};

type SubscriptionRow = {
  CheckedAt: Date | string;
  CurrentSubscriptionId: string | number | null;
  CurrentStatus: string | null;
  CurrentStartsAt: Date | string | null;
  CurrentEndsAt: Date | string | null;
  CurrentPlanName: string | null;
  CurrentMaxImagesPerPeriod: number | null;
  PreviousSubscriptionId: string | number | null;
  PreviousStatus: string | null;
  PreviousStartsAt: Date | string | null;
  PreviousEndsAt: Date | string | null;
  PreviousPlanName: string | null;
  PreviousMaxImagesPerPeriod: number | null;
  NextSubscriptionId: string | number | null;
  NextStartsAt: Date | string | null;
  NextEndsAt: Date | string | null;
  NextPlanName: string | null;
};

const GRACE_PERIOD_MS = 3 * 24 * 60 * 60 * 1000;

function iso(value: Date | string | null): string | null {
  if (value == null) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function minIso(...values: Array<string | null>): string | null {
  const valid = values.filter((value): value is string => value !== null);
  if (valid.length === 0) return null;
  return valid.reduce((min, value) => Date.parse(value) < Date.parse(min) ? value : min);
}

/**
 * Resolves access from the authoritative subscription/payment records.
 * A paid/approved Reserved subscription becomes effective at StartsAt even
 * before the housekeeping worker updates its Status to Active.
 */
export async function getSubscriptionAccessForTenant(
  tenantId: string | number,
): Promise<SubscriptionAccessSnapshot> {
  const pool = await getSqlPool();
  const result = await pool.request()
    .input("tenantId", sql.BigInt, tenantId)
    .query<SubscriptionRow>(`
      DECLARE @Now DATETIME2(3) = SYSUTCDATETIME();

      SELECT
        @Now AS CheckedAt,
        currentSub.SubscriptionId AS CurrentSubscriptionId,
        currentSub.Status AS CurrentStatus,
        currentSub.StartsAt AS CurrentStartsAt,
        currentSub.EndsAt AS CurrentEndsAt,
        currentSub.MaxImagesPerPeriod AS CurrentMaxImagesPerPeriod,
        currentSub.PlanName AS CurrentPlanName,
        previousSub.SubscriptionId AS PreviousSubscriptionId,
        previousSub.Status AS PreviousStatus,
        previousSub.StartsAt AS PreviousStartsAt,
        previousSub.EndsAt AS PreviousEndsAt,
        previousSub.MaxImagesPerPeriod AS PreviousMaxImagesPerPeriod,
        previousSub.PlanName AS PreviousPlanName,
        nextSub.SubscriptionId AS NextSubscriptionId,
        nextSub.StartsAt AS NextStartsAt,
        nextSub.EndsAt AS NextEndsAt,
        nextSub.PlanName AS NextPlanName
      FROM (SELECT @tenantId AS TenantId) tenant
      OUTER APPLY (
        SELECT TOP (1)
          s.SubscriptionId, s.Status, s.StartsAt, s.EndsAt, p.Name AS PlanName, p.MaxImagesPerPeriod
        FROM dbo.Subscriptions s
        INNER JOIN dbo.SubscriptionPlans p ON p.SubscriptionPlanId = s.SubscriptionPlanId
        WHERE s.TenantId = tenant.TenantId
          AND s.StartsAt <= @Now
          AND s.EndsAt > @Now
          AND (
            s.Status = N'Active'
            OR (
              s.Status = N'Reserved'
              AND (
                EXISTS (
                  SELECT 1 FROM dbo.PaymentTransactions pt
                  WHERE pt.SubscriptionId = s.SubscriptionId
                    AND pt.TenantId = s.TenantId
                    AND pt.Status = N'Paid'
                )
                OR (
                  s.PriceAtSubscription = 0
                  AND p.IsTrial = 1
                  AND EXISTS (
                    SELECT 1 FROM dbo.TenantTrialRequests tr
                    WHERE tr.SubscriptionId = s.SubscriptionId
                      AND tr.TenantId = s.TenantId
                      AND tr.Status = N'Approved'
                  )
                )
              )
            )
          )
        ORDER BY s.StartsAt DESC, s.CreatedAt DESC, s.SubscriptionId DESC
      ) currentSub
      OUTER APPLY (
        SELECT TOP (1)
          s.SubscriptionId, s.Status, s.StartsAt, s.EndsAt, p.Name AS PlanName, p.MaxImagesPerPeriod
        FROM dbo.Subscriptions s
        INNER JOIN dbo.SubscriptionPlans p ON p.SubscriptionPlanId = s.SubscriptionPlanId
        WHERE s.TenantId = tenant.TenantId
          AND s.EndsAt <= @Now
          AND s.Status IN (N'Active', N'Expired', N'Reserved')
          AND (
            s.Status = N'Active'
            OR EXISTS (
              SELECT 1 FROM dbo.PaymentTransactions pt
              WHERE pt.SubscriptionId = s.SubscriptionId
                AND pt.TenantId = s.TenantId
                AND pt.Status = N'Paid'
            )
            OR (
              s.PriceAtSubscription = 0
              AND p.IsTrial = 1
              AND EXISTS (
                SELECT 1 FROM dbo.TenantTrialRequests tr
                WHERE tr.SubscriptionId = s.SubscriptionId
                  AND tr.TenantId = s.TenantId
                  AND tr.Status = N'Approved'
              )
            )
          )
        ORDER BY s.EndsAt DESC, s.StartsAt DESC, s.SubscriptionId DESC
      ) previousSub
      OUTER APPLY (
        SELECT TOP (1)
          s.SubscriptionId, s.StartsAt, s.EndsAt, p.Name AS PlanName
        FROM dbo.Subscriptions s
        INNER JOIN dbo.SubscriptionPlans p ON p.SubscriptionPlanId = s.SubscriptionPlanId
        WHERE s.TenantId = tenant.TenantId
          AND s.Status = N'Reserved'
          AND s.StartsAt > @Now
          AND s.EndsAt > @Now
          AND (
            EXISTS (
              SELECT 1 FROM dbo.PaymentTransactions pt
              WHERE pt.SubscriptionId = s.SubscriptionId
                AND pt.TenantId = s.TenantId
                AND pt.Status = N'Paid'
            )
            OR (
              s.PriceAtSubscription = 0
              AND p.IsTrial = 1
              AND EXISTS (
                SELECT 1 FROM dbo.TenantTrialRequests tr
                WHERE tr.SubscriptionId = s.SubscriptionId
                  AND tr.TenantId = s.TenantId
                  AND tr.Status = N'Approved'
              )
            )
          )
        ORDER BY s.StartsAt, s.CreatedAt, s.SubscriptionId
      ) nextSub;
    `);

  const row = result.recordset[0];
  if (!row) throw new Error("SUBSCRIPTION_ACCESS_NOT_RESOLVED");

  const checkedAt = iso(row.CheckedAt);
  if (!checkedAt) throw new Error("SUBSCRIPTION_ACCESS_INVALID_TIMESTAMP");
  const nowMs = Date.parse(checkedAt);

  const currentStartsAt = iso(row.CurrentStartsAt);
  const currentEndsAt = iso(row.CurrentEndsAt);
  const previousStartsAt = iso(row.PreviousStartsAt);
  const previousEndsAt = iso(row.PreviousEndsAt);
  const nextStartsAt = iso(row.NextStartsAt);
  const nextEndsAt = iso(row.NextEndsAt);

  const currentIsValid = Boolean(
    row.CurrentSubscriptionId && currentStartsAt && currentEndsAt &&
    Date.parse(currentStartsAt) <= nowMs && nowMs < Date.parse(currentEndsAt),
  );

  const graceEndsAt = previousEndsAt
    ? new Date(Date.parse(previousEndsAt) + GRACE_PERIOD_MS).toISOString()
    : null;
  const inGrace = !currentIsValid && Boolean(
    graceEndsAt && nowMs < Date.parse(graceEndsAt),
  );

  const accessLevel: SubscriptionAccessLevel = currentIsValid
    ? "full"
    : inGrace ? "read-only" : "renewal-only";

  const subscriptionId = currentIsValid ? row.CurrentSubscriptionId : row.PreviousSubscriptionId;
  const subscriptionStatus = currentIsValid ? row.CurrentStatus : row.PreviousStatus;
  const subscriptionStartsAt = currentIsValid ? currentStartsAt : previousStartsAt;
  const subscriptionEndsAt = currentIsValid ? currentEndsAt : previousEndsAt;
  const subscriptionPlanName = currentIsValid ? row.CurrentPlanName : row.PreviousPlanName;
  const subscriptionMaxImagesPerPeriod = Number((currentIsValid ? row.CurrentMaxImagesPerPeriod : row.PreviousMaxImagesPerPeriod) ?? 0);

  let validUntil: string | null;
  if (currentIsValid) {
    validUntil = minIso(currentEndsAt, nextStartsAt);
  } else if (inGrace) {
    validUntil = minIso(graceEndsAt, nextStartsAt);
  } else {
    validUntil = nextStartsAt;
  }

  return {
    tenantId: String(tenantId),
    accessLevel,
    reason: currentIsValid ? "active" : inGrace ? "grace-period" : nextStartsAt ? "scheduled" : "expired",
    checkedAt,
    validUntil,
    graceEndsAt,
    subscription: subscriptionId && subscriptionStartsAt && subscriptionEndsAt
      ? {
          subscriptionId: String(subscriptionId),
          status: String(subscriptionStatus ?? "Expired"),
          startsAt: subscriptionStartsAt,
          endsAt: subscriptionEndsAt,
          planName: subscriptionPlanName == null ? null : String(subscriptionPlanName),
          maxImagesPerPeriod: subscriptionMaxImagesPerPeriod,
        }
      : null,
    nextSubscription: row.NextSubscriptionId && nextStartsAt && nextEndsAt
      ? {
          subscriptionId: String(row.NextSubscriptionId),
          startsAt: nextStartsAt,
          endsAt: nextEndsAt,
          planName: row.NextPlanName == null ? null : String(row.NextPlanName),
        }
      : null,
  };
}

/** Used by ManagerProject's own guards; access is based on effective dates, not worker timing. */
export async function hasActiveSubscriptionForTenant(tenantId: string | number): Promise<boolean> {
  const pool = await getSqlPool();
  const result = await pool.request()
    .input("tenantId", sql.BigInt, tenantId)
    .query(`
      SELECT TOP (1) s.SubscriptionId
      FROM dbo.Subscriptions s
      INNER JOIN dbo.SubscriptionPlans p ON p.SubscriptionPlanId = s.SubscriptionPlanId
      INNER JOIN dbo.Tenants t ON t.TenantId = s.TenantId
      WHERE s.TenantId = @tenantId
        AND t.DeletedAt IS NULL
        AND t.Status = N'Active'
        AND s.StartsAt <= SYSUTCDATETIME()
        AND s.EndsAt > SYSUTCDATETIME()
        AND (
          s.Status = N'Active'
          OR (
            s.Status = N'Reserved'
            AND (
              EXISTS (
                SELECT 1 FROM dbo.PaymentTransactions pt
                WHERE pt.SubscriptionId = s.SubscriptionId
                  AND pt.TenantId = s.TenantId
                  AND pt.Status = N'Paid'
              )
              OR (
                s.PriceAtSubscription = 0
                AND p.IsTrial = 1
                AND EXISTS (
                  SELECT 1 FROM dbo.TenantTrialRequests tr
                  WHERE tr.SubscriptionId = s.SubscriptionId
                    AND tr.TenantId = s.TenantId
                    AND tr.Status = N'Approved'
                )
              )
            )
          )
        );
    `);
  return result.recordset.length > 0;
}

/**
 * Checks the subscription attached to the user's single active tenant membership.
 * A user linked to zero or multiple active tenants has no unambiguous context.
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

  if (memberships.recordset.length !== 1) return false;
  return hasActiveSubscriptionForTenant(memberships.recordset[0].TenantId);
}
