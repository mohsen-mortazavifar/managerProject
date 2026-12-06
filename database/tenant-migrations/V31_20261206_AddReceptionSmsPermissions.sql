/*
  Add dedicated SMS permissions and grant them to the built-in Reception role.
  Idempotent: existing role assignments and permission rows are preserved.
*/
SET XACT_ABORT ON;

IF OBJECT_ID(N'security.Permissions', N'U') IS NULL
  THROW 51140, 'security.Permissions is required before applying V31.', 1;
IF OBJECT_ID(N'security.Roles', N'U') IS NULL
  THROW 51141, 'security.Roles is required before applying V31.', 1;
IF OBJECT_ID(N'security.RolePermissions', N'U') IS NULL
  THROW 51142, 'security.RolePermissions is required before applying V31.', 1;

BEGIN TRANSACTION;

DECLARE @SmsPermissions TABLE
(
  PermissionKey NVARCHAR(100) NOT NULL,
  Name NVARCHAR(150) NOT NULL,
  Module NVARCHAR(80) NOT NULL,
  Description NVARCHAR(300) NOT NULL
);

INSERT INTO @SmsPermissions (PermissionKey, Name, Module, Description)
VALUES
  (N'notifications.view', N'مشاهده سوابق پیامک', N'notifications', N'مشاهده تمام پیامک‌های کسب‌وکار، مستقل از کاربر ثبت‌کننده سفارش'),
  (N'notifications.retry', N'ارسال مجدد پیامک', N'notifications', N'ثبت درخواست ارسال مجدد تکی برای پیامک‌های واجد شرایط'),
  (N'sms-wallet.view', N'مشاهده کیف پول پیامک', N'sms-wallet', N'مشاهده موجودی، تراکنش‌ها و درخواست‌های شارژ کیف پول پیامک'),
  (N'sms-wallet.manage', N'ثبت درخواست شارژ پیامک', N'sms-wallet', N'ثبت درخواست شارژ و بارگذاری رسید پرداخت');

INSERT INTO security.Permissions (PermissionKey, Name, Module, Description)
SELECT p.PermissionKey, p.Name, p.Module, p.Description
FROM @SmsPermissions p
WHERE NOT EXISTS
(
  SELECT 1
  FROM security.Permissions existing
  WHERE existing.PermissionKey = p.PermissionKey
);

DECLARE @ReceptionRoleId BIGINT =
  (SELECT TOP (1) RoleId FROM security.Roles WHERE Name = N'Reception' ORDER BY RoleId);

IF @ReceptionRoleId IS NULL
  THROW 51143, 'The built-in Reception role was not found. Apply the initial security migration first.', 1;

INSERT INTO security.RolePermissions (RoleId, PermissionId)
SELECT @ReceptionRoleId, p.PermissionId
FROM security.Permissions p
INNER JOIN @SmsPermissions requested
  ON requested.PermissionKey = p.PermissionKey
WHERE NOT EXISTS
(
  SELECT 1
  FROM security.RolePermissions assigned
  WHERE assigned.RoleId = @ReceptionRoleId
    AND assigned.PermissionId = p.PermissionId
);

COMMIT TRANSACTION;
