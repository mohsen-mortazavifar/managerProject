/* Allow repeated system-admin trial assignments while preserving trial history. Apply to Repair_Master. */
SET XACT_ABORT ON;
BEGIN TRANSACTION;

IF EXISTS (
  SELECT 1
  FROM sys.indexes
  WHERE object_id=OBJECT_ID(N'dbo.TenantTrialRequests')
    AND name=N'UX_TenantTrialRequests_Tenant'
)
  DROP INDEX UX_TenantTrialRequests_Tenant ON dbo.TenantTrialRequests;

IF NOT EXISTS (
  SELECT 1
  FROM sys.indexes
  WHERE object_id=OBJECT_ID(N'dbo.TenantTrialRequests')
    AND name=N'IX_TenantTrialRequests_Tenant_RequestedAt'
)
  CREATE INDEX IX_TenantTrialRequests_Tenant_RequestedAt
    ON dbo.TenantTrialRequests(TenantId,RequestedAt DESC);

COMMIT TRANSACTION;
