IF DB_NAME() <> N'Repair_Master'
  THROW 51000, 'Run this migration in Repair_Master.', 1;
GO

IF OBJECT_ID(N'dbo.TenantTaskFlowSmsProvisioning', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.TenantTaskFlowSmsProvisioning
  (
    TenantId BIGINT NOT NULL
      CONSTRAINT PK_TenantTaskFlowSmsProvisioning PRIMARY KEY,
    Status NVARCHAR(20) NOT NULL
      CONSTRAINT DF_TenantTaskFlowSmsProvisioning_Status DEFAULT (N'Pending'),
    AttemptCount INT NOT NULL
      CONSTRAINT DF_TenantTaskFlowSmsProvisioning_AttemptCount DEFAULT (0),
    MaxAttempts INT NOT NULL
      CONSTRAINT DF_TenantTaskFlowSmsProvisioning_MaxAttempts DEFAULT (10),
    NextAttemptAt DATETIME2(3) NOT NULL
      CONSTRAINT DF_TenantTaskFlowSmsProvisioning_NextAttemptAt DEFAULT (SYSUTCDATETIME()),
    WorkerId NVARCHAR(200) NULL,
    LockedUntil DATETIME2(3) NULL,
    LastError NVARCHAR(2000) NULL,
    CreatedAt DATETIME2(3) NOT NULL
      CONSTRAINT DF_TenantTaskFlowSmsProvisioning_CreatedAt DEFAULT (SYSUTCDATETIME()),
    UpdatedAt DATETIME2(3) NOT NULL
      CONSTRAINT DF_TenantTaskFlowSmsProvisioning_UpdatedAt DEFAULT (SYSUTCDATETIME()),
    CompletedAt DATETIME2(3) NULL,
    CONSTRAINT FK_TenantTaskFlowSmsProvisioning_Tenants
      FOREIGN KEY (TenantId) REFERENCES dbo.Tenants(TenantId),
    CONSTRAINT CK_TenantTaskFlowSmsProvisioning_Status
      CHECK (Status IN (N'Pending', N'Running', N'RetryScheduled', N'Succeeded', N'Failed')),
    CONSTRAINT CK_TenantTaskFlowSmsProvisioning_Attempts
      CHECK (AttemptCount >= 0 AND MaxAttempts BETWEEN 1 AND 50)
  );

  CREATE INDEX IX_TenantTaskFlowSmsProvisioning_Claim
    ON dbo.TenantTaskFlowSmsProvisioning(Status, NextAttemptAt, CreatedAt)
    INCLUDE (TenantId, AttemptCount, MaxAttempts, LockedUntil);
END;
GO
