/*
  Receipt attachments for SMS wallet top-up requests.
  Target: Repair_Master. Existing top-up and ledger rows are preserved.
*/
IF DB_NAME() <> N'Repair_Master'
    THROW 51140, 'Run this migration in Repair_Master.', 1;
GO
IF COL_LENGTH(N'dbo.SmsTopUpRequests', N'ReceiptData') IS NULL
    ALTER TABLE dbo.SmsTopUpRequests ADD ReceiptData VARBINARY(MAX) NULL;
GO
IF COL_LENGTH(N'dbo.SmsTopUpRequests', N'ReceiptFileName') IS NULL
    ALTER TABLE dbo.SmsTopUpRequests ADD ReceiptFileName NVARCHAR(255) NULL;
GO
IF COL_LENGTH(N'dbo.SmsTopUpRequests', N'ReceiptContentType') IS NULL
    ALTER TABLE dbo.SmsTopUpRequests ADD ReceiptContentType NVARCHAR(100) NULL;
GO
IF COL_LENGTH(N'dbo.SmsTopUpRequests', N'ReceiptUploadedAt') IS NULL
    ALTER TABLE dbo.SmsTopUpRequests ADD ReceiptUploadedAt DATETIME2(3) NULL;
GO
IF COL_LENGTH(N'dbo.SmsTopUpRequests', N'ReceiptSha256') IS NULL
    ALTER TABLE dbo.SmsTopUpRequests ADD ReceiptSha256 VARBINARY(32) NULL;
GO
