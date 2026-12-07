/*
  Enforce one active Tenant membership per central user.

  This migration deliberately does not deactivate or delete duplicate memberships.
  Resolve the rows reported by the preflight query with the business owner first,
  then rerun this script.
*/
SET XACT_ABORT ON;

BEGIN TRY
  BEGIN TRANSACTION;

  IF EXISTS (
    SELECT 1
    FROM dbo.TenantUsers
    WHERE IsActive = 1
    GROUP BY UserId
    HAVING COUNT_BIG(*) > 1
  )
  BEGIN
    SELECT
      UserId,
      COUNT_BIG(*) AS ActiveMembershipCount,
      STRING_AGG(CONVERT(nvarchar(max), TenantId), N',') AS ActiveTenantIds
    FROM dbo.TenantUsers
    WHERE IsActive = 1
    GROUP BY UserId
    HAVING COUNT_BIG(*) > 1;

    THROW 51020, 'Cannot enforce single active Tenant membership: duplicate active memberships must be reviewed and resolved first.', 1;
  END;

  IF OBJECT_ID(N'dbo.TenantMembershipTransfers', N'U') IS NULL
  BEGIN
    CREATE TABLE dbo.TenantMembershipTransfers (
      TransferId bigint IDENTITY(1,1) NOT NULL
        CONSTRAINT PK_TenantMembershipTransfers PRIMARY KEY,
      UserId bigint NOT NULL,
      FromTenantId bigint NOT NULL,
      ToTenantId bigint NOT NULL,
      FromTenantUserId bigint NOT NULL,
      ToTenantUserId bigint NOT NULL,
      InvitationId uniqueidentifier NOT NULL,
      TransferredAt datetime2(3) NOT NULL
        CONSTRAINT DF_TenantMembershipTransfers_TransferredAt DEFAULT SYSUTCDATETIME()
    );

    CREATE INDEX IX_TenantMembershipTransfers_UserId_TransferredAt
      ON dbo.TenantMembershipTransfers(UserId, TransferredAt DESC);
  END;

  IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE object_id = OBJECT_ID(N'dbo.TenantUsers')
      AND name = N'UX_TenantUsers_OneActiveTenantPerUser'
  )
  BEGIN
    CREATE UNIQUE INDEX UX_TenantUsers_OneActiveTenantPerUser
      ON dbo.TenantUsers(UserId)
      WHERE IsActive = 1;
  END;

  COMMIT TRANSACTION;
END TRY
BEGIN CATCH
  IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
  THROW;
END CATCH;
