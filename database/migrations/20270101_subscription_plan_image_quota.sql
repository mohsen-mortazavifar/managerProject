SET XACT_ABORT ON;
BEGIN TRANSACTION;

IF COL_LENGTH(N'dbo.SubscriptionPlans', N'MaxImagesPerPeriod') IS NULL
BEGIN
  ALTER TABLE dbo.SubscriptionPlans
    ADD MaxImagesPerPeriod INT NOT NULL
      CONSTRAINT DF_SubscriptionPlans_MaxImagesPerPeriod DEFAULT (0) WITH VALUES;
END;

IF NOT EXISTS (
  SELECT 1 FROM sys.check_constraints
  WHERE parent_object_id = OBJECT_ID(N'dbo.SubscriptionPlans')
    AND name = N'CK_SubscriptionPlans_MaxImagesPerPeriod'
)
BEGIN
  ALTER TABLE dbo.SubscriptionPlans
    ADD CONSTRAINT CK_SubscriptionPlans_MaxImagesPerPeriod
    CHECK (MaxImagesPerPeriod >= 0);
END;

COMMIT TRANSACTION;
