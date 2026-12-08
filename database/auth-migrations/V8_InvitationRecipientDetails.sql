SET XACT_ABORT ON;
BEGIN TRANSACTION;

IF OBJECT_ID(N'dbo.WorkspaceInvitations', N'U') IS NULL
  THROW 51020, 'dbo.WorkspaceInvitations must exist before applying this migration.', 1;

IF COL_LENGTH(N'dbo.WorkspaceInvitations', N'Mobile') IS NULL
  ALTER TABLE dbo.WorkspaceInvitations ADD Mobile nvarchar(40) NULL;
IF COL_LENGTH(N'dbo.WorkspaceInvitations', N'FullName') IS NULL
  ALTER TABLE dbo.WorkspaceInvitations ADD FullName nvarchar(200) NULL;

COMMIT TRANSACTION;
