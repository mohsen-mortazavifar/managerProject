SET XACT_ABORT ON;
BEGIN TRANSACTION;

IF OBJECT_ID(N'dbo.PasswordResetOtpChallenges', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.PasswordResetOtpChallenges (
    ChallengeId uniqueidentifier NOT NULL CONSTRAINT PK_PasswordResetOtpChallenges PRIMARY KEY,
    UserId bigint NOT NULL,
    Mobile nvarchar(40) NOT NULL,
    OtpHash varbinary(32) NOT NULL,
    ExpiresAt datetime2(3) NOT NULL,
    Attempts int NOT NULL CONSTRAINT DF_PasswordResetOtpChallenges_Attempts DEFAULT (0),
    MaxAttempts int NOT NULL CONSTRAINT DF_PasswordResetOtpChallenges_MaxAttempts DEFAULT (5),
    ConsumedAt datetime2(3) NULL,
    CreatedAt datetime2(3) NOT NULL CONSTRAINT DF_PasswordResetOtpChallenges_CreatedAt DEFAULT SYSUTCDATETIME(),
    ClientIpHash varbinary(32) NULL,
    CONSTRAINT CK_PasswordResetOtpChallenges_Attempts CHECK (Attempts >= 0 AND MaxAttempts BETWEEN 1 AND 10)
  );
  CREATE INDEX IX_PasswordResetOtpChallenges_Mobile_CreatedAt
    ON dbo.PasswordResetOtpChallenges(Mobile, CreatedAt DESC);
  CREATE INDEX IX_PasswordResetOtpChallenges_UserId_CreatedAt
    ON dbo.PasswordResetOtpChallenges(UserId, CreatedAt DESC);
END;

COMMIT TRANSACTION;
