/* Global, system-managed repair intake catalog. Apply to Repair_Master. */
SET XACT_ABORT ON;
GO
IF OBJECT_ID(N'dbo.RepairFaults',N'U') IS NULL
BEGIN
 CREATE TABLE dbo.RepairFaults(
  FaultId INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_RepairFaults PRIMARY KEY,
  Code NVARCHAR(50) NOT NULL,
  Title NVARCHAR(160) NOT NULL,
  Description NVARCHAR(500) NULL,
  Category NVARCHAR(100) NULL,
  SortOrder INT NOT NULL CONSTRAINT DF_RepairFaults_SortOrder DEFAULT(0),
  IsActive BIT NOT NULL CONSTRAINT DF_RepairFaults_IsActive DEFAULT(1),
  CreatedAt DATETIME2(3) NOT NULL CONSTRAINT DF_RepairFaults_CreatedAt DEFAULT SYSUTCDATETIME(),
  UpdatedAt DATETIME2(3) NULL,
  CONSTRAINT UQ_RepairFaults_Code UNIQUE(Code)
 );
END;
GO
IF OBJECT_ID(N'dbo.RepairDeviceFaultTemplates',N'U') IS NULL
BEGIN
 CREATE TABLE dbo.RepairDeviceFaultTemplates(
  DeviceTypeId INT NOT NULL,
  FaultId INT NOT NULL,
  SortOrder INT NOT NULL CONSTRAINT DF_RepairDeviceFaultTemplates_SortOrder DEFAULT(0),
  IsActive BIT NOT NULL CONSTRAINT DF_RepairDeviceFaultTemplates_IsActive DEFAULT(1),
  CreatedAt DATETIME2(3) NOT NULL CONSTRAINT DF_RepairDeviceFaultTemplates_CreatedAt DEFAULT SYSUTCDATETIME(),
  CONSTRAINT PK_RepairDeviceFaultTemplates PRIMARY KEY(DeviceTypeId,FaultId),
  CONSTRAINT FK_RepairDeviceFaultTemplates_Types FOREIGN KEY(DeviceTypeId) REFERENCES dbo.RepairDeviceTypes(DeviceTypeId),
  CONSTRAINT FK_RepairDeviceFaultTemplates_Faults FOREIGN KEY(FaultId) REFERENCES dbo.RepairFaults(FaultId)
 );
END;
GO
IF OBJECT_ID(N'dbo.RepairDeviceAccessories',N'U') IS NULL
BEGIN
 CREATE TABLE dbo.RepairDeviceAccessories(
  AccessoryId INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_RepairDeviceAccessories PRIMARY KEY,
  DeviceTypeId INT NOT NULL,
  Name NVARCHAR(160) NOT NULL,
  Description NVARCHAR(500) NULL,
  SortOrder INT NOT NULL CONSTRAINT DF_RepairDeviceAccessories_SortOrder DEFAULT(0),
  IsActive BIT NOT NULL CONSTRAINT DF_RepairDeviceAccessories_IsActive DEFAULT(1),
  CreatedAt DATETIME2(3) NOT NULL CONSTRAINT DF_RepairDeviceAccessories_CreatedAt DEFAULT SYSUTCDATETIME(),
  UpdatedAt DATETIME2(3) NULL,
  CONSTRAINT FK_RepairDeviceAccessories_Types FOREIGN KEY(DeviceTypeId) REFERENCES dbo.RepairDeviceTypes(DeviceTypeId),
  CONSTRAINT UQ_RepairDeviceAccessories_TypeName UNIQUE(DeviceTypeId,Name)
 );
END;
GO
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.RepairDeviceAccessories') AND name=N'IX_RepairDeviceAccessories_Lookup')
 CREATE INDEX IX_RepairDeviceAccessories_Lookup ON dbo.RepairDeviceAccessories(DeviceTypeId,IsActive,SortOrder,Name);
GO
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.RepairDeviceFaultTemplates') AND name=N'IX_RepairDeviceFaultTemplates_Lookup')
 CREATE INDEX IX_RepairDeviceFaultTemplates_Lookup ON dbo.RepairDeviceFaultTemplates(DeviceTypeId,IsActive,SortOrder,FaultId);
GO