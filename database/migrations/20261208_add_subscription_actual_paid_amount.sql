SET XACT_ABORT ON;
BEGIN TRANSACTION;

IF COL_LENGTH(N'dbo.PaymentTransactions', N'ActualPaidAmount') IS NULL
BEGIN
  ALTER TABLE dbo.PaymentTransactions
    ADD ActualPaidAmount DECIMAL(18,2) NULL;
END;

IF NOT EXISTS (
  SELECT 1 FROM sys.check_constraints
  WHERE parent_object_id = OBJECT_ID(N'dbo.PaymentTransactions')
    AND name = N'CK_PaymentTransactions_ActualPaidAmount'
)
BEGIN
  ALTER TABLE dbo.PaymentTransactions
    ADD CONSTRAINT CK_PaymentTransactions_ActualPaidAmount
    CHECK (ActualPaidAmount IS NULL OR ActualPaidAmount > 0);
END;

COMMIT TRANSACTION;
