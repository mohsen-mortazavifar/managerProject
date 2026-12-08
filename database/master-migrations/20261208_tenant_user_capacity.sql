SET XACT_ABORT ON;
BEGIN TRANSACTION;

IF OBJECT_ID(N'dbo.Tenants', N'U') IS NULL
  THROW 51200, 'dbo.Tenants must exist before applying tenant user capacity migration.', 1;

IF COL_LENGTH(N'dbo.Tenants', N'PlanMaxUsers') IS NULL
  ALTER TABLE dbo.Tenants ADD PlanMaxUsers INT NOT NULL
    CONSTRAINT DF_Tenants_PlanMaxUsers DEFAULT (0) WITH VALUES;

IF COL_LENGTH(N'dbo.Tenants', N'ExtraUsers') IS NULL
  ALTER TABLE dbo.Tenants ADD ExtraUsers INT NOT NULL
    CONSTRAINT DF_Tenants_ExtraUsers DEFAULT (0) WITH VALUES;

IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID(N'dbo.Tenants') AND name=N'CK_Tenants_PlanMaxUsers_NonNegative')
  ALTER TABLE dbo.Tenants ADD CONSTRAINT CK_Tenants_PlanMaxUsers_NonNegative CHECK (PlanMaxUsers >= 0);

IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID(N'dbo.Tenants') AND name=N'CK_Tenants_ExtraUsers_NonNegative')
  ALTER TABLE dbo.Tenants ADD CONSTRAINT CK_Tenants_ExtraUsers_NonNegative CHECK (ExtraUsers >= 0);

/* Backfill the currently effective plan capacity for existing tenants.
   Reserved subscriptions count only when already paid/approved and effective now. */
UPDATE t
SET PlanMaxUsers = COALESCE(effectivePlan.MaxUsers, 0),
    UpdatedAt = SYSUTCDATETIME()
FROM dbo.Tenants t
OUTER APPLY (
  SELECT TOP (1) p.MaxUsers
  FROM dbo.Subscriptions s
  INNER JOIN dbo.SubscriptionPlans p ON p.SubscriptionPlanId = s.SubscriptionPlanId
  WHERE s.TenantId = t.TenantId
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
            s.PriceAtSubscription = 0 AND p.IsTrial = 1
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
) effectivePlan;

COMMIT TRANSACTION;
