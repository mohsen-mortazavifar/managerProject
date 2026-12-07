/*
  Multi-tenant membership model:
  - A central user account may have multiple active TenantUsers memberships.
  - Tenant access is authorized per membership and per selected-tenant session.
  - A mobile number remains a unique central account identifier.
  This migration does not deactivate, delete, or transfer any membership.
*/
SET XACT_ABORT ON;

BEGIN TRY
  BEGIN TRANSACTION;

  IF EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE object_id = OBJECT_ID(N'dbo.TenantUsers')
      AND name = N'UX_TenantUsers_OneActiveTenantPerUser'
  )
  BEGIN
    DROP INDEX UX_TenantUsers_OneActiveTenantPerUser ON dbo.TenantUsers;
  END;

  IF EXISTS (
    SELECT Mobile
    FROM dbo.Users
    WHERE DeletedAt IS NULL AND Mobile IS NOT NULL AND Mobile <> N''
    GROUP BY Mobile
    HAVING COUNT_BIG(*) > 1
  )
  BEGIN
    SELECT Mobile, COUNT_BIG(*) AS AccountCount
    FROM dbo.Users
    WHERE DeletedAt IS NULL AND Mobile IS NOT NULL AND Mobile <> N''
    GROUP BY Mobile
    HAVING COUNT_BIG(*) > 1;

    THROW 51030, 'Duplicate central mobile accounts must be reconciled before enforcing unique mobile identity.', 1;
  END;

  IF NOT EXISTS (
    SELECT 1 FROM sys.indexes
    WHERE object_id = OBJECT_ID(N'dbo.Users')
      AND name = N'UX_Users_Mobile_Active'
  )
  BEGIN
    CREATE UNIQUE INDEX UX_Users_Mobile_Active
      ON dbo.Users(Mobile)
      WHERE DeletedAt IS NULL AND Mobile IS NOT NULL AND Mobile <> N'';
  END;

  COMMIT TRANSACTION;
END TRY
BEGIN CATCH
  IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
  THROW;
END CATCH;
