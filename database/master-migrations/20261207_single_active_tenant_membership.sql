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

  /*
    Mobile is the central account identifier. Existing values must already use
    normalizeMobile's canonical +989XXXXXXXXX representation before enforcing
    uniqueness; this migration reports rather than silently rewriting accounts.
  */
  IF EXISTS (
    SELECT 1
    FROM dbo.Users u
    CROSS APPLY (VALUES (
      REPLACE(REPLACE(REPLACE(REPLACE(LTRIM(RTRIM(u.Mobile)), N' ', N''), N'-', N''), N'(', N''), N')', N'')
    )) p(CompactMobile)
    CROSS APPLY (VALUES (
      CASE
        WHEN LEN(p.CompactMobile) = 11 AND LEFT(p.CompactMobile, 2) = N'09'
          THEN N'+98' + SUBSTRING(p.CompactMobile, 2, 10)
        WHEN LEN(p.CompactMobile) = 12 AND LEFT(p.CompactMobile, 3) = N'989'
          THEN N'+' + p.CompactMobile
        ELSE p.CompactMobile
      END
    )) n(CanonicalMobile)
    WHERE u.Mobile IS NOT NULL AND LTRIM(RTRIM(u.Mobile)) <> N''
      AND (
        u.Mobile <> n.CanonicalMobile
        OR n.CanonicalMobile NOT LIKE N'+989[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]'
      )
  )
  BEGIN
    SELECT u.UserId, u.Mobile
    FROM dbo.Users u
    CROSS APPLY (VALUES (
      REPLACE(REPLACE(REPLACE(REPLACE(LTRIM(RTRIM(u.Mobile)), N' ', N''), N'-', N''), N'(', N''), N')', N'')
    )) p(CompactMobile)
    CROSS APPLY (VALUES (
      CASE
        WHEN LEN(p.CompactMobile) = 11 AND LEFT(p.CompactMobile, 2) = N'09'
          THEN N'+98' + SUBSTRING(p.CompactMobile, 2, 10)
        WHEN LEN(p.CompactMobile) = 12 AND LEFT(p.CompactMobile, 3) = N'989'
          THEN N'+' + p.CompactMobile
        ELSE p.CompactMobile
      END
    )) n(CanonicalMobile)
    WHERE u.Mobile IS NOT NULL AND LTRIM(RTRIM(u.Mobile)) <> N''
      AND (
        u.Mobile <> n.CanonicalMobile
        OR n.CanonicalMobile NOT LIKE N'+989[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]'
      );

    THROW 51021, 'Cannot enforce unique mobile accounts: non-canonical or invalid mobile values must be reviewed first.', 1;
  END;

  IF EXISTS (
    SELECT CanonicalMobile
    FROM (
      SELECT
        CASE
          WHEN LEN(p.CompactMobile) = 11 AND LEFT(p.CompactMobile, 2) = N'09'
            THEN N'+98' + SUBSTRING(p.CompactMobile, 2, 10)
          WHEN LEN(p.CompactMobile) = 12 AND LEFT(p.CompactMobile, 3) = N'989'
            THEN N'+' + p.CompactMobile
          ELSE p.CompactMobile
        END AS CanonicalMobile
      FROM dbo.Users u
      CROSS APPLY (VALUES (
        REPLACE(REPLACE(REPLACE(REPLACE(LTRIM(RTRIM(u.Mobile)), N' ', N''), N'-', N''), N'(', N''), N')', N'')
      )) p(CompactMobile)
      WHERE u.Mobile IS NOT NULL AND LTRIM(RTRIM(u.Mobile)) <> N''
    ) normalized
    GROUP BY CanonicalMobile
    HAVING COUNT_BIG(*) > 1
  )
  BEGIN
    SELECT
      CanonicalMobile,
      COUNT_BIG(*) AS AccountCount
    FROM (
      SELECT
        u.UserId,
        CASE
          WHEN LEN(p.CompactMobile) = 11 AND LEFT(p.CompactMobile, 2) = N'09'
            THEN N'+98' + SUBSTRING(p.CompactMobile, 2, 10)
          WHEN LEN(p.CompactMobile) = 12 AND LEFT(p.CompactMobile, 3) = N'989'
            THEN N'+' + p.CompactMobile
          ELSE p.CompactMobile
        END AS CanonicalMobile
      FROM dbo.Users u
      CROSS APPLY (VALUES (
        REPLACE(REPLACE(REPLACE(REPLACE(LTRIM(RTRIM(u.Mobile)), N' ', N''), N'-', N''), N'(', N''), N')', N'')
      )) p(CompactMobile)
      WHERE u.Mobile IS NOT NULL AND LTRIM(RTRIM(u.Mobile)) <> N''
    ) normalized
    GROUP BY CanonicalMobile
    HAVING COUNT_BIG(*) > 1;

    THROW 51022, 'Cannot enforce unique mobile accounts: multiple central users resolve to the same mobile number.', 1;
  END;

  IF NOT EXISTS (
    SELECT 1
    FROM sys.check_constraints
    WHERE parent_object_id = OBJECT_ID(N'dbo.Users')
      AND name = N'CK_Users_Mobile_Canonical'
  )
  BEGIN
    ALTER TABLE dbo.Users WITH CHECK
      ADD CONSTRAINT CK_Users_Mobile_Canonical
      CHECK (
        Mobile IS NULL OR LTRIM(RTRIM(Mobile)) = N''
        OR Mobile LIKE N'+989[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]'
      );
  END;

  IF NOT EXISTS (
    SELECT 1 FROM sys.indexes
    WHERE object_id = OBJECT_ID(N'dbo.Users')
      AND name = N'UX_Users_Mobile'
  )
  BEGIN
    CREATE UNIQUE INDEX UX_Users_Mobile
      ON dbo.Users(Mobile)
      WHERE Mobile IS NOT NULL AND Mobile <> N'';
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

  END;

  IF OBJECT_ID(N'dbo.TenantMembershipTransfers', N'U') IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM sys.indexes
      WHERE object_id = OBJECT_ID(N'dbo.TenantMembershipTransfers')
        AND name = N'IX_TenantMembershipTransfers_UserId_TransferredAt'
    )
  BEGIN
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
