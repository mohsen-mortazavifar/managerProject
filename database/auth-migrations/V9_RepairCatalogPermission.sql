/* Adds a dedicated permission for the global repair catalog. */
SET XACT_ABORT ON;
IF OBJECT_ID(N'dbo.SystemPermissions',N'U') IS NULL
 THROW 51030, 'Run V5_SystemAdminRbac.sql before this migration.', 1;
MERGE dbo.SystemPermissions AS target
USING (SELECT N'repair.catalog.manage' Code,N'مدیریت کاتالوگ تعمیرات' Name,N'مدیریت سراسری متعلقات و ایرادات انواع دستگاه' Description,N'repair-catalog' Category) AS source
ON target.Code=source.Code
WHEN MATCHED THEN UPDATE SET Name=source.Name,Description=source.Description,Category=source.Category,IsActive=1
WHEN NOT MATCHED THEN INSERT(Code,Name,Description,Category) VALUES(source.Code,source.Name,source.Description,source.Category);
