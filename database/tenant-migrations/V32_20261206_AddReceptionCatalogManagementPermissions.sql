/*
  Grant the built-in Reception role permission to manage reusable service and part
  catalog entries without granting either pricing-management permission.
  Idempotent: existing permissions and assignments are preserved.
*/
SET XACT_ABORT ON;

IF OBJECT_ID(N'security.Permissions', N'U') IS NULL
  THROW 51150, 'security.Permissions is required before applying V32.', 1;
IF OBJECT_ID(N'security.Roles', N'U') IS NULL
  THROW 51151, 'security.Roles is required before applying V32.', 1;
IF OBJECT_ID(N'security.RolePermissions', N'U') IS NULL
  THROW 51152, 'security.RolePermissions is required before applying V32.', 1;

DECLARE @ReceptionRoleId BIGINT =
  (SELECT TOP (1) RoleId FROM security.Roles WHERE Name = N'Reception' ORDER BY RoleId);

IF @ReceptionRoleId IS NULL
  THROW 51153, 'The built-in Reception role was not found. Apply the initial security migration first.', 1;

DECLARE @CatalogPermissions TABLE (PermissionKey NVARCHAR(100) NOT NULL);
INSERT INTO @CatalogPermissions (PermissionKey)
VALUES (N'services.manage'), (N'inventory.parts.manage');

IF EXISTS (
  SELECT 1
  FROM @CatalogPermissions requested
  LEFT JOIN security.Permissions p ON p.PermissionKey = requested.PermissionKey
  WHERE p.PermissionId IS NULL
)
  THROW 51154, 'Required catalog permissions are missing. Apply the security permissions migration first.', 1;

INSERT INTO security.RolePermissions (RoleId, PermissionId)
SELECT @ReceptionRoleId, p.PermissionId
FROM security.Permissions p
INNER JOIN @CatalogPermissions requested ON requested.PermissionKey = p.PermissionKey
WHERE NOT EXISTS (
  SELECT 1
  FROM security.RolePermissions assigned
  WHERE assigned.RoleId = @ReceptionRoleId
    AND assigned.PermissionId = p.PermissionId
);

-- Intentionally do not grant services.prices.manage or inventory.prices.manage.
