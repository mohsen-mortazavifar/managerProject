/* Adds separate tenant-local permissions for SMS history, retry and wallet access. */
SET XACT_ABORT ON;

DECLARE @Permissions TABLE
(
  PermissionKey NVARCHAR(100) NOT NULL,
  Name NVARCHAR(150) NOT NULL,
  Module NVARCHAR(80) NOT NULL,
  Description NVARCHAR(300) NOT NULL
);

INSERT INTO @Permissions(PermissionKey, Name, Module, Description) VALUES
(N'notifications.view', N'مشاهده سوابق پیامک', N'notifications', N'مشاهده تمام پیامک‌های کسب‌وکار و وضعیت ارسال آن‌ها'),
(N'notifications.retry', N'ارسال مجدد پیامک', N'notifications', N'ثبت درخواست ارسال مجدد برای پیامک‌های واجد شرایط'),
(N'sms-wallet.view', N'مشاهده کیف پول پیامک', N'notifications', N'مشاهده موجودی و سوابق تراکنش‌های کیف پول پیامک'),
(N'sms-wallet.manage', N'درخواست شارژ کیف پول پیامک', N'notifications', N'ثبت درخواست شارژ و بارگذاری رسید پرداخت');

INSERT INTO security.Permissions(PermissionKey, Name, Module, Description)
SELECT p.PermissionKey, p.Name, p.Module, p.Description
FROM @Permissions p
WHERE NOT EXISTS
(
  SELECT 1 FROM security.Permissions existing
  WHERE existing.PermissionKey = p.PermissionKey
);

DECLARE @AdminRoleId BIGINT = (SELECT TOP (1) RoleId FROM security.Roles WHERE Name=N'Administrator');
DECLARE @ReceptionRoleId BIGINT = (SELECT TOP (1) RoleId FROM security.Roles WHERE Name=N'Reception');

IF @AdminRoleId IS NOT NULL
BEGIN
  INSERT INTO security.RolePermissions(RoleId, PermissionId)
  SELECT @AdminRoleId, p.PermissionId
  FROM security.Permissions p
  WHERE p.PermissionKey IN(N'notifications.view',N'notifications.retry',N'sms-wallet.view',N'sms-wallet.manage')
    AND NOT EXISTS(SELECT 1 FROM security.RolePermissions rp WHERE rp.RoleId=@AdminRoleId AND rp.PermissionId=p.PermissionId);
END;

IF @ReceptionRoleId IS NOT NULL
BEGIN
  INSERT INTO security.RolePermissions(RoleId, PermissionId)
  SELECT @ReceptionRoleId, p.PermissionId
  FROM security.Permissions p
  WHERE p.PermissionKey IN(N'notifications.view',N'notifications.retry',N'sms-wallet.view',N'sms-wallet.manage')
    AND NOT EXISTS(SELECT 1 FROM security.RolePermissions rp WHERE rp.RoleId=@ReceptionRoleId AND rp.PermissionId=p.PermissionId);
END;
