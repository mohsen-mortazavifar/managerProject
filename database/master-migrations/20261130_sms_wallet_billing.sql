/*
  SMS wallet and tenant pricing schema.
  Target: Repair_Master (managerProject master database).
  Amounts are integer Toman. This is an operational wallet ledger, not general accounting.
  Apply only after reviewing the target database backup and migration plan.
*/
IF DB_NAME() <> N'Repair_Master'
    THROW 51110, 'Run this migration in the Repair_Master database.', 1;
GO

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
        CONSTRAINT UQ_SmsWallets_Id_Tenant UNIQUE(SmsWalletId, TenantId),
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
        CONSTRAINT FK_SmsWalletTransactions_WalletTenant FOREIGN KEY(SmsWalletId, TenantId) REFERENCES dbo.SmsWallets(SmsWalletId, TenantId),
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
    CREATE UNIQUE INDEX UX_SmsWalletTransactions_OneCapturePerMessage
        ON dbo.SmsWalletTransactions(TenantId, TaskFlowSmsMessageId)
        WHERE TransactionType = N'Capture' AND TaskFlowSmsMessageId IS NOT NULL;
END;


GO
IF OBJECT_ID(N'dbo.trg_SmsWalletTransactions_Immutable', N'TR') IS NULL
    EXEC(N'
        CREATE TRIGGER dbo.trg_SmsWalletTransactions_Immutable
        ON dbo.SmsWalletTransactions
        INSTEAD OF UPDATE, DELETE
        AS
        BEGIN
            SET NOCOUNT ON;
            THROW 51109, ''SmsWalletTransactions is append-only. Record a reversal or adjustment instead.'', 1;
        END;
    ');
GO

IF OBJECT_ID(N'dbo.SmsTopUpRequests', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.SmsTopUpRequests
    (
        SmsTopUpRequestId BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT PK_SmsTopUpRequests PRIMARY KEY,
        SmsWalletId BIGINT NOT NULL,
        TenantId BIGINT NOT NULL,
        AmountToman BIGINT NOT NULL,
        TrackingNumber NVARCHAR(100) NULL,
        IdempotencyKey NVARCHAR(200) NOT NULL,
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
        CONSTRAINT FK_SmsTopUpRequests_WalletTenant FOREIGN KEY(SmsWalletId, TenantId) REFERENCES dbo.SmsWallets(SmsWalletId, TenantId),
        CONSTRAINT FK_SmsTopUpRequests_Transaction FOREIGN KEY(WalletTransactionId) REFERENCES dbo.SmsWalletTransactions(SmsWalletTransactionId),
        CONSTRAINT CK_SmsTopUpRequests_Amount CHECK(AmountToman > 0),
        CONSTRAINT CK_SmsTopUpRequests_Status CHECK(Status IN(N'Pending',N'Approved',N'Rejected',N'Cancelled'))
    );
    CREATE UNIQUE INDEX UX_SmsTopUpRequests_Tenant_Idempotency
        ON dbo.SmsTopUpRequests(TenantId, IdempotencyKey);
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
        ChangedByUserId BIGINT NULL,
        CreatedAt DATETIME2(3) NOT NULL CONSTRAINT DF_SmsBaseTariffs_CreatedAt DEFAULT(SYSUTCDATETIME()),
        CONSTRAINT CK_SmsBaseTariffs_Encoding CHECK(Encoding IN(N'GSM7',N'UCS2')),
        CONSTRAINT CK_SmsBaseTariffs_Price CHECK(PricePerSegmentToman >= 0),
        CONSTRAINT CK_SmsBaseTariffs_Dates CHECK(ValidTo IS NULL OR ValidTo > ValidFrom)
    );
    CREATE INDEX IX_SmsBaseTariffs_Active
        ON dbo.SmsBaseTariffs(Encoding, ValidFrom DESC, ValidTo)
        INCLUDE(PricePerSegmentToman, Version);
    CREATE UNIQUE INDEX UX_SmsBaseTariffs_OneOpenVersion
        ON dbo.SmsBaseTariffs(Encoding) WHERE ValidTo IS NULL;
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
    CREATE UNIQUE INDEX UX_SmsTenantTariffs_OneOpenVersion
        ON dbo.SmsTenantTariffs(TenantId, Encoding) WHERE ValidTo IS NULL;
END;

COMMIT TRANSACTION;

GO
CREATE OR ALTER PROCEDURE dbo.usp_SmsWallet_Reserve
    @TenantId BIGINT,
    @TaskFlowSmsMessageId BIGINT,
    @ReservationId UNIQUEIDENTIFIER,
    @AmountToman BIGINT,
    @IdempotencyKey NVARCHAR(200),
    @CreatedByUserId BIGINT = NULL
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;

    IF @AmountToman <= 0
        THROW 51101, 'SMS reservation amount must be greater than zero.', 1;

    BEGIN TRANSACTION;
    BEGIN TRY
        DECLARE @SmsWalletId BIGINT,
                @AvailablePaid BIGINT,
                @AvailableBonus BIGINT,
                @PaidReserve BIGINT,
                @BonusReserve BIGINT,
                @ExistingTransactionId BIGINT,
                @ExistingTenantId BIGINT,
                @ExistingMessageId BIGINT,
                @ExistingReservationId UNIQUEIDENTIFIER,
                @ExistingAmount BIGINT;

        SELECT @ExistingTransactionId = SmsWalletTransactionId,
               @ExistingTenantId = TenantId,
               @ExistingMessageId = TaskFlowSmsMessageId,
               @ExistingReservationId = ReservationId,
               @ExistingAmount = AmountToman
        FROM dbo.SmsWalletTransactions WITH (UPDLOCK, HOLDLOCK)
        WHERE IdempotencyKey = @IdempotencyKey;

        IF @ExistingTransactionId IS NOT NULL
        BEGIN
            IF @ExistingTenantId <> @TenantId
               OR @ExistingMessageId <> @TaskFlowSmsMessageId
               OR @ExistingReservationId <> @ReservationId
               OR @ExistingAmount <> @AmountToman
                THROW 51107, 'SMS wallet reservation idempotency key was reused with different input.', 1;

            IF EXISTS
            (
                SELECT 1 FROM dbo.SmsWalletTransactions WITH (UPDLOCK, HOLDLOCK)
                WHERE ReservationId = @ReservationId
                  AND TransactionType IN (N'Capture', N'Release')
            )
                THROW 51111, 'SMS wallet reservation has already been finalized and cannot be reused.', 1;

            COMMIT TRANSACTION;
            SELECT CAST(1 AS BIT) AS Success, @ExistingTransactionId AS WalletTransactionId,
                   CAST(NULL AS NVARCHAR(50)) AS ErrorCode;
            RETURN;
        END;

        SELECT @SmsWalletId = SmsWalletId,
               @AvailablePaid = PaidBalanceToman - PaidReservedToman,
               @AvailableBonus = BonusBalanceToman - BonusReservedToman
        FROM dbo.SmsWallets WITH (UPDLOCK, HOLDLOCK)
        WHERE TenantId = @TenantId AND IsEnabled = 1;

        IF @SmsWalletId IS NULL
        BEGIN
            COMMIT TRANSACTION;
            SELECT CAST(0 AS BIT) AS Success, CAST(NULL AS BIGINT) AS WalletTransactionId,
                   N'WalletNotFoundOrDisabled' AS ErrorCode;
            RETURN;
        END;

        IF @AvailablePaid + @AvailableBonus < @AmountToman
        BEGIN
            COMMIT TRANSACTION;
            SELECT CAST(0 AS BIT) AS Success, CAST(NULL AS BIGINT) AS WalletTransactionId,
                   N'InsufficientBalance' AS ErrorCode;
            RETURN;
        END;

        -- Consume bonus credit first, then paid credit.
        SET @BonusReserve = CASE WHEN @AvailableBonus >= @AmountToman
                                 THEN @AmountToman ELSE @AvailableBonus END;
        SET @PaidReserve = @AmountToman - @BonusReserve;

        UPDATE dbo.SmsWallets
        SET PaidReservedToman = PaidReservedToman + @PaidReserve,
            BonusReservedToman = BonusReservedToman + @BonusReserve,
            UpdatedAt = SYSUTCDATETIME()
        WHERE SmsWalletId = @SmsWalletId;

        INSERT dbo.SmsWalletTransactions
        (
            SmsWalletId, TenantId, TaskFlowSmsMessageId, ReservationId, TransactionType,
            PaidReservedDeltaToman, BonusReservedDeltaToman, AmountToman,
            IdempotencyKey, Description, CreatedByUserId
        )
        VALUES
        (
            @SmsWalletId, @TenantId, @TaskFlowSmsMessageId, @ReservationId, N'Reserve',
            @PaidReserve, @BonusReserve, @AmountToman,
            @IdempotencyKey, N'Reserve SMS credit before provider submission.', @CreatedByUserId
        );

        SET @ExistingTransactionId = SCOPE_IDENTITY();
        COMMIT TRANSACTION;

        SELECT CAST(1 AS BIT) AS Success, @ExistingTransactionId AS WalletTransactionId,
               CAST(NULL AS NVARCHAR(50)) AS ErrorCode;
    END TRY
    BEGIN CATCH
        IF XACT_STATE() <> 0 ROLLBACK TRANSACTION;
        THROW;
    END CATCH;
END;
GO

CREATE OR ALTER PROCEDURE dbo.usp_SmsWallet_FinalizeReservation
    @ReservationId UNIQUEIDENTIFIER,
    @Action NVARCHAR(10), -- Capture or Release
    @IdempotencyKey NVARCHAR(200),
    @Description NVARCHAR(500) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;

    IF @Action NOT IN (N'Capture', N'Release')
        THROW 51102, 'SMS wallet reservation action must be Capture or Release.', 1;

    BEGIN TRANSACTION;
    BEGIN TRY
        DECLARE @SmsWalletId BIGINT,
                @TenantId BIGINT,
                @TaskFlowSmsMessageId BIGINT,
                @PaidReserved BIGINT,
                @BonusReserved BIGINT,
                @AmountToman BIGINT,
                @ExistingTransactionId BIGINT,
                @ExistingReservationId UNIQUEIDENTIFIER,
                @ExistingType NVARCHAR(30);

        SELECT @ExistingTransactionId = SmsWalletTransactionId,
               @ExistingReservationId = ReservationId,
               @ExistingType = TransactionType
        FROM dbo.SmsWalletTransactions WITH (UPDLOCK, HOLDLOCK)
        WHERE IdempotencyKey = @IdempotencyKey;

        IF @ExistingTransactionId IS NOT NULL
        BEGIN
            IF @ExistingReservationId <> @ReservationId OR @ExistingType <> @Action
                THROW 51108, 'SMS wallet finalization idempotency key was reused with different input.', 1;

            COMMIT TRANSACTION;
            SELECT CAST(1 AS BIT) AS Success, @ExistingTransactionId AS WalletTransactionId;
            RETURN;
        END;

        SELECT @SmsWalletId = SmsWalletId,
               @TenantId = TenantId,
               @TaskFlowSmsMessageId = TaskFlowSmsMessageId,
               @PaidReserved = PaidReservedDeltaToman,
               @BonusReserved = BonusReservedDeltaToman,
               @AmountToman = AmountToman
        FROM dbo.SmsWalletTransactions WITH (UPDLOCK, HOLDLOCK)
        WHERE ReservationId = @ReservationId AND TransactionType = N'Reserve';

        IF @SmsWalletId IS NULL
            THROW 51103, 'SMS wallet reservation was not found.', 1;

        IF EXISTS
        (
            SELECT 1 FROM dbo.SmsWalletTransactions WITH (UPDLOCK, HOLDLOCK)
            WHERE ReservationId = @ReservationId
              AND TransactionType IN (N'Capture', N'Release')
        )
        BEGIN
            THROW 51104, 'SMS wallet reservation has already been finalized with another operation.', 1;
        END;

        IF @Action = N'Capture'
        BEGIN
            UPDATE dbo.SmsWallets
            SET PaidBalanceToman = PaidBalanceToman - @PaidReserved,
                BonusBalanceToman = BonusBalanceToman - @BonusReserved,
                PaidReservedToman = PaidReservedToman - @PaidReserved,
                BonusReservedToman = BonusReservedToman - @BonusReserved,
                UpdatedAt = SYSUTCDATETIME()
            WHERE SmsWalletId = @SmsWalletId
              AND PaidBalanceToman >= @PaidReserved
              AND BonusBalanceToman >= @BonusReserved
              AND PaidReservedToman >= @PaidReserved
              AND BonusReservedToman >= @BonusReserved;

            IF @@ROWCOUNT <> 1
                THROW 51105, 'SMS wallet balances changed unexpectedly during capture.', 1;

            INSERT dbo.SmsWalletTransactions
            (
                SmsWalletId, TenantId, TaskFlowSmsMessageId, ReservationId, TransactionType,
                PaidBalanceDeltaToman, BonusBalanceDeltaToman,
                PaidReservedDeltaToman, BonusReservedDeltaToman,
                AmountToman, IdempotencyKey, Description
            )
            VALUES
            (
                @SmsWalletId, @TenantId, @TaskFlowSmsMessageId, @ReservationId, N'Capture',
                -@PaidReserved, -@BonusReserved, -@PaidReserved, -@BonusReserved,
                @AmountToman, @IdempotencyKey,
                COALESCE(@Description, N'Capture reserved SMS credit after provider acceptance.')
            );
        END
        ELSE
        BEGIN
            UPDATE dbo.SmsWallets
            SET PaidReservedToman = PaidReservedToman - @PaidReserved,
                BonusReservedToman = BonusReservedToman - @BonusReserved,
                UpdatedAt = SYSUTCDATETIME()
            WHERE SmsWalletId = @SmsWalletId
              AND PaidReservedToman >= @PaidReserved
              AND BonusReservedToman >= @BonusReserved;

            IF @@ROWCOUNT <> 1
                THROW 51106, 'SMS wallet reservation balances changed unexpectedly during release.', 1;

            INSERT dbo.SmsWalletTransactions
            (
                SmsWalletId, TenantId, TaskFlowSmsMessageId, ReservationId, TransactionType,
                PaidReservedDeltaToman, BonusReservedDeltaToman,
                AmountToman, IdempotencyKey, Description
            )
            VALUES
            (
                @SmsWalletId, @TenantId, @TaskFlowSmsMessageId, @ReservationId, N'Release',
                -@PaidReserved, -@BonusReserved,
                @AmountToman, @IdempotencyKey, N'Release reserved SMS credit after confirmed provider rejection.'
            );
        END;

        SET @ExistingTransactionId = SCOPE_IDENTITY();
        COMMIT TRANSACTION;

        SELECT CAST(1 AS BIT) AS Success, @ExistingTransactionId AS WalletTransactionId;
    END TRY
    BEGIN CATCH
        IF XACT_STATE() <> 0 ROLLBACK TRANSACTION;
        THROW;
    END CATCH;
END;
GO


/* Seed the versioned GSM-7/UCS-2 segmentation rules. Monetary tariffs remain
   unconfigured until the system administrator explicitly sets real prices. */
IF NOT EXISTS (SELECT 1 FROM dbo.SmsPricingProfiles WHERE Version = N'gsm-ucs2-v1')
BEGIN
    UPDATE dbo.SmsPricingProfiles SET IsActive = 0 WHERE IsActive = 1;
    INSERT dbo.SmsPricingProfiles
    (
        Version, Gsm7SingleSegmentLimit, Gsm7MultiSegmentLimit,
        Ucs2SingleSegmentLimit, Ucs2MultiSegmentLimit,
        Gsm7ExtensionCharacters, IsActive
    )
    VALUES
    (
        N'gsm-ucs2-v1', 160, 153, 70, 67,
        N'^{}\[~]|€', 1
    );
END;
GO
