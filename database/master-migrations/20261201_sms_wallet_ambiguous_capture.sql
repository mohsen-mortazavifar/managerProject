/*
  Extend SMS wallet finalization with an auditable description.
  Required for the approved SubmissionState=4 capture policy.
  Target: Repair_Master. Apply before deploying the matching TaskFlow Worker.
*/
IF DB_NAME() <> N'Repair_Master'
    THROW 51120, 'Run this migration in the Repair_Master database.', 1;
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
