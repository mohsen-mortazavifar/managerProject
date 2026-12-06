/*
  Adds TaskFlow manual resend metadata to tenant SMS history.
  Applied by the tenant migration worker after V30.
*/
IF OBJECT_ID(N'notification.SmsLogs', N'U') IS NULL
    THROW 50131, 'notification.SmsLogs does not exist. Apply V27 SMS log migration first.', 1;
GO

IF COL_LENGTH(N'notification.SmsLogs', N'TaskFlowRetryEligible') IS NULL
BEGIN
    ALTER TABLE notification.SmsLogs ADD TaskFlowRetryEligible BIT NOT NULL
        CONSTRAINT DF_TenantSmsLogs_TaskFlowRetryEligible DEFAULT(0) WITH VALUES;
END;
GO

IF COL_LENGTH(N'notification.SmsLogs', N'TaskFlowRetryChargeToman') IS NULL
    ALTER TABLE notification.SmsLogs ADD TaskFlowRetryChargeToman BIGINT NULL;
GO

IF COL_LENGTH(N'notification.SmsLogs', N'TaskFlowRetryWalletState') IS NULL
    ALTER TABLE notification.SmsLogs ADD TaskFlowRetryWalletState TINYINT NULL;
GO
