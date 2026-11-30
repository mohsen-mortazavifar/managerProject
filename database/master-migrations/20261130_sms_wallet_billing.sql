/*
  SMS wallet and tenant pricing schema.
  Target: Repair_Master (managerProject master database).
  Amounts are integer Toman. This is an operational wallet ledger, not general accounting.
  Apply only after reviewing the target database backup and migration plan.
*/
SET XACT_ABORT ON;
BEGIN TRANSACTION;

IF OBJECT_ID(N'dbo.Tenants', N'U') IS NULL
    THROW 51100, 'dbo.Tenants is required before applying SMS wallet migration.', 1;

IF OBJECT_ID(N'dbo.SmsWallets', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.SmsWallets
    (
        SmsWalletId BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT PK_SmsWallets PRIMARY KEY,
        TenantId BIGINT NOT NULL,
        PaidBalanceToman BIGINT NOT NULL CONSTRAINT DF_SmsWallets_PaidBalance DEFAULT(0),
        BonusBalanceToman BIGINT NOT NULL CONSTRAINT DF_SmsWallets_BonusBalance DEFAULT(0),
        PaidReservedToman BIGINT NOT NULL CONSTRAINT DF_SmsWallets_PaidReserved DEFAULT(0),
        BonusReservedToman BIGINT NOT NULL CONSTRAINT DF_SmsWallets_BonusReserved DEFAULT(0),
        IsEnabled BIT NOT NULL CONSTRAINT DF_SmsWallets_IsEnabled DEFAULT(1),
        RowVersion ROWVERSION NOT NULL,
        CreatedAt DATETIME2(3) NOT NULL CONSTRAINT DF_SmsWallets_CreatedAt DEFAULT(SYSUTCDATETIME()),
        UpdatedAt DATETIME2(3) NOT NULL CONSTRAINT DF_SmsWallets_UpdatedAt DEFAULT(SYSUTCDATETIME()),
        CONSTRAINT UQ_SmsWallets_Tenant UNIQUE(TenantId),
        CONSTRAINT FK_SmsWallets_Tenant FOREIGN KEY(TenantId) REFERENCES dbo.Tenants(TenantId),
        CONSTRAINT CK_SmsWallets_NonNegative CHECK
        (
            PaidBalanceToman >= 0 AND BonusBalanceToman >= 0
            AND PaidReservedToman >= 0 AND BonusReservedToman >= 0
            AND PaidReservedToman <= PaidBalanceToman
            AND BonusReservedToman <= BonusBalanceToman
        )
    );
END;

IF OBJECT_ID(N'dbo.SmsWalletTransactions', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.SmsWalletTransactions
    (
        SmsWalletTransactionId BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT PK_SmsWalletTransactions PRIMARY KEY,
        SmsWalletId BIGINT NOT NULL,
        TenantId BIGINT NOT NULL,
        TaskFlowSmsMessageId BIGINT NULL,
        ReservationId UNIQUEIDENTIFIER NULL,
        TransactionType NVARCHAR(30) NOT NULL,
        PaidBalanceDeltaToman BIGINT NOT NULL CONSTRAINT DF_SmsWalletTransactions_PaidDelta DEFAULT(0),
        BonusBalanceDeltaToman BIGINT NOT NULL CONSTRAINT DF_SmsWalletTransactions_BonusDelta DEFAULT(0),
        PaidReservedDeltaToman BIGINT NOT NULL CONSTRAINT DF_SmsWalletTransactions_PaidReservedDelta DEFAULT(0),
        BonusReservedDeltaToman BIGINT NOT NULL CONSTRAINT DF_SmsWalletTransactions_BonusReservedDelta DEFAULT(0),
        AmountToman BIGINT NOT NULL,
        IdempotencyKey NVARCHAR(200) NOT NULL,
        Description NVARCHAR(500) NULL,
        CreatedByUserId BIGINT NULL,
        CreatedAt DATETIME2(3) NOT NULL CONSTRAINT DF_SmsWalletTransactions_CreatedAt DEFAULT(SYSUTCDATETIME()),
        CONSTRAINT FK_SmsWalletTransactions_Wallet FOREIGN KEY(SmsWalletId) REFERENCES dbo.SmsWallets(SmsWalletId),
        CONSTRAINT UQ_SmsWalletTransactions_Idempotency UNIQUE(IdempotencyKey),
        CONSTRAINT CK_SmsWalletTransactions_Type CHECK
        (
            TransactionType IN
            (N'TopUp',N'Bonus',N'Reserve',N'Capture',N'Release',N'Refund',N'Adjustment',N'Reversal')
        ),
        CONSTRAINT CK_SmsWalletTransactions_NonZero CHECK
        (
            AmountToman > 0 AND (PaidBalanceDeltaToman <> 0 OR BonusBalanceDeltaToman <> 0
            OR PaidReservedDeltaToman <> 0 OR BonusReservedDeltaToman <> 0)
        )
    );
    CREATE INDEX IX_SmsWalletTransactions_Tenant_Created
        ON dbo.SmsWalletTransactions(TenantId, CreatedAt DESC, SmsWalletTransactionId DESC)
        INCLUDE(TransactionType, TaskFlowSmsMessageId, AmountToman);
    CREATE INDEX IX_SmsWalletTransactions_TaskFlowMessage
        ON dbo.SmsWalletTransactions(TenantId, TaskFlowSmsMessageId, SmsWalletTransactionId)
        WHERE TaskFlowSmsMessageId IS NOT NULL;
    CREATE INDEX IX_SmsWalletTransactions_Reservation
        ON dbo.SmsWalletTransactions(ReservationId, SmsWalletTransactionId)
        WHERE ReservationId IS NOT NULL;
END;

IF OBJECT_ID(N'dbo.SmsTopUpRequests', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.SmsTopUpRequests
    (
        SmsTopUpRequestId BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT PK_SmsTopUpRequests PRIMARY KEY,
        SmsWalletId BIGINT NOT NULL,
        TenantId BIGINT NOT NULL,
        AmountToman BIGINT NOT NULL,
        TrackingNumber NVARCHAR(100) NULL,
        ReceiptFileKey NVARCHAR(500) NULL,
        Status NVARCHAR(20) NOT NULL CONSTRAINT DF_SmsTopUpRequests_Status DEFAULT(N'Pending'),
        TenantDescription NVARCHAR(500) NULL,
        AdminDescription NVARCHAR(500) NULL,
        DecidedByUserId BIGINT NULL,
        DecidedAt DATETIME2(3) NULL,
        WalletTransactionId BIGINT NULL,
        CreatedAt DATETIME2(3) NOT NULL CONSTRAINT DF_SmsTopUpRequests_CreatedAt DEFAULT(SYSUTCDATETIME()),
        UpdatedAt DATETIME2(3) NOT NULL CONSTRAINT DF_SmsTopUpRequests_UpdatedAt DEFAULT(SYSUTCDATETIME()),
        RowVersion ROWVERSION NOT NULL,
        CONSTRAINT FK_SmsTopUpRequests_Wallet FOREIGN KEY(SmsWalletId) REFERENCES dbo.SmsWallets(SmsWalletId),
        CONSTRAINT FK_SmsTopUpRequests_Transaction FOREIGN KEY(WalletTransactionId) REFERENCES dbo.SmsWalletTransactions(SmsWalletTransactionId),
        CONSTRAINT CK_SmsTopUpRequests_Amount CHECK(AmountToman > 0),
        CONSTRAINT CK_SmsTopUpRequests_Status CHECK(Status IN(N'Pending',N'Approved',N'Rejected',N'Cancelled'))
    );
    CREATE INDEX IX_SmsTopUpRequests_Status_Created
        ON dbo.SmsTopUpRequests(Status, CreatedAt DESC, SmsTopUpRequestId DESC)
        INCLUDE(TenantId, AmountToman);
    CREATE INDEX IX_SmsTopUpRequests_Tenant_Created
        ON dbo.SmsTopUpRequests(TenantId, CreatedAt DESC, SmsTopUpRequestId DESC);
END;

IF OBJECT_ID(N'dbo.SmsPricingProfiles', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.SmsPricingProfiles
    (
        SmsPricingProfileId BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT PK_SmsPricingProfiles PRIMARY KEY,
        Version NVARCHAR(50) NOT NULL,
        Gsm7SingleSegmentLimit SMALLINT NOT NULL,
        Gsm7MultiSegmentLimit SMALLINT NOT NULL,
        Ucs2SingleSegmentLimit SMALLINT NOT NULL,
        Ucs2MultiSegmentLimit SMALLINT NOT NULL,
        Gsm7ExtensionCharacters NVARCHAR(100) NOT NULL,
        IsActive BIT NOT NULL CONSTRAINT DF_SmsPricingProfiles_IsActive DEFAULT(0),
        CreatedAt DATETIME2(3) NOT NULL CONSTRAINT DF_SmsPricingProfiles_CreatedAt DEFAULT(SYSUTCDATETIME()),
        CONSTRAINT UQ_SmsPricingProfiles_Version UNIQUE(Version),
        CONSTRAINT CK_SmsPricingProfiles_Limits CHECK
        (
            Gsm7SingleSegmentLimit > 0 AND Gsm7MultiSegmentLimit > 0
            AND Ucs2SingleSegmentLimit > 0 AND Ucs2MultiSegmentLimit > 0
        )
    );
    CREATE UNIQUE INDEX UX_SmsPricingProfiles_Active
        ON dbo.SmsPricingProfiles(IsActive) WHERE IsActive = 1;
END;

IF OBJECT_ID(N'dbo.SmsBaseTariffs', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.SmsBaseTariffs
    (
        SmsBaseTariffId BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT PK_SmsBaseTariffs PRIMARY KEY,
        Encoding NVARCHAR(10) NOT NULL,
        PricePerSegmentToman BIGINT NOT NULL,
        Version NVARCHAR(50) NOT NULL,
        ValidFrom DATETIME2(3) NOT NULL,
        ValidTo DATETIME2(3) NULL,
        CreatedAt DATETIME2(3) NOT NULL CONSTRAINT DF_SmsBaseTariffs_CreatedAt DEFAULT(SYSUTCDATETIME()),
        CONSTRAINT CK_SmsBaseTariffs_Encoding CHECK(Encoding IN(N'GSM7',N'UCS2')),
        CONSTRAINT CK_SmsBaseTariffs_Price CHECK(PricePerSegmentToman >= 0),
        CONSTRAINT CK_SmsBaseTariffs_Dates CHECK(ValidTo IS NULL OR ValidTo > ValidFrom)
    );
    CREATE INDEX IX_SmsBaseTariffs_Active
        ON dbo.SmsBaseTariffs(Encoding, ValidFrom DESC, ValidTo)
        INCLUDE(PricePerSegmentToman, Version);
END;

IF OBJECT_ID(N'dbo.SmsTenantTariffs', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.SmsTenantTariffs
    (
        SmsTenantTariffId BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT PK_SmsTenantTariffs PRIMARY KEY,
        TenantId BIGINT NOT NULL,
        Encoding NVARCHAR(10) NOT NULL,
        PricePerSegmentToman BIGINT NOT NULL,
        Version NVARCHAR(50) NOT NULL,
        ValidFrom DATETIME2(3) NOT NULL,
        ValidTo DATETIME2(3) NULL,
        ChangedByUserId BIGINT NULL,
        CreatedAt DATETIME2(3) NOT NULL CONSTRAINT DF_SmsTenantTariffs_CreatedAt DEFAULT(SYSUTCDATETIME()),
        CONSTRAINT FK_SmsTenantTariffs_Tenant FOREIGN KEY(TenantId) REFERENCES dbo.Tenants(TenantId),
        CONSTRAINT CK_SmsTenantTariffs_Encoding CHECK(Encoding IN(N'GSM7',N'UCS2')),
        CONSTRAINT CK_SmsTenantTariffs_Price CHECK(PricePerSegmentToman >= 0),
        CONSTRAINT CK_SmsTenantTariffs_Dates CHECK(ValidTo IS NULL OR ValidTo > ValidFrom)
    );
    CREATE INDEX IX_SmsTenantTariffs_Active
        ON dbo.SmsTenantTariffs(TenantId, Encoding, ValidFrom DESC, ValidTo)
        INCLUDE(PricePerSegmentToman, Version);
END;

COMMIT TRANSACTION;
GO
