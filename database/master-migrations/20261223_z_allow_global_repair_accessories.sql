/* Allow accessories to be global (DeviceTypeId NULL) or device-type-specific. Apply to Repair_Master. */
SET XACT_ABORT ON;
GO

IF OBJECT_ID(N'dbo.RepairDeviceAccessories', N'U') IS NULL
  THROW 51000, 'dbo.RepairDeviceAccessories must exist before applying this migration.', 1;
GO

IF EXISTS (
  SELECT 1
  FROM sys.columns
  WHERE object_id = OBJECT_ID(N'dbo.RepairDeviceAccessories')
    AND name = N'DeviceTypeId'
    AND is_nullable = 0
)
BEGIN
  ALTER TABLE dbo.RepairDeviceAccessories ALTER COLUMN DeviceTypeId INT NULL;
END;
GO
