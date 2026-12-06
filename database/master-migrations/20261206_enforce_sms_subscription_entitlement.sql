/*
  Enforce the SMS entitlement at the central wallet ledger boundary.
  SMS is enabled only when the tenant has an active subscription plan with
  MaxSmsPerMonth > 0 and the tenant itself is active.
  Apply only to Repair_Master after reviewing the target database backup.
*/
IF DB_NAME() <> N'Repair_Master'
  THROW 51130, 'Run this migration in the Repair_Master database.', 1;
GO

IF OBJECT_ID(N'dbo.SmsWalletTransactions', N'U') IS NULL
  THROW 51131, 'dbo.SmsWalletTransactions is required before applying SMS entitlement enforcement.', 1;
IF OBJECT_ID(N'dbo.Subscriptions', N'U') IS NULL OR OBJECT_ID(N'dbo.SubscriptionPlans', N'U') IS NULL
  THROW 51132, 'Subscription tables are required before applying SMS entitlement enforcement.', 1;
GO

CREATE OR ALTER TRIGGER dbo.trg_SmsWalletTransactions_RequireSmsEntitlement
ON dbo.SmsWalletTransactions
AFTER INSERT
AS
BEGIN
  SET NOCOUNT ON;

  IF EXISTS
  (
    SELECT 1
    FROM inserted i
    WHERE i.TransactionType = N'Reserve'
      AND NOT EXISTS
      (
        SELECT 1
        FROM dbo.Tenants t
        INNER JOIN dbo.Subscriptions s
          ON s.TenantId = t.TenantId
         AND s.Status = N'Active'
         AND s.StartsAt <= SYSUTCDATETIME()
         AND s.EndsAt > SYSUTCDATETIME()
        INNER JOIN dbo.SubscriptionPlans p
          ON p.SubscriptionPlanId = s.SubscriptionPlanId
         AND p.MaxSmsPerMonth > 0
        WHERE t.TenantId = i.TenantId
          AND t.DeletedAt IS NULL
          AND t.Status = N'Active'
      )
  )
    THROW 51133, 'SMS_ENTITLEMENT_REQUIRED', 1;
END;
GO
