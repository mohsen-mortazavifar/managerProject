import { createDecipheriv } from "node:crypto";
import sql from "mssql";
import { getSqlPool, sql as masterSql } from "@/lib/db";

type TenantUserInput = {
  tenantId: string | number | bigint;
  masterUserId: string | number | bigint;
  userName: string;
  displayName: string;
  passwordHash: string;
  roleId: string | number | bigint;
  isActive?: boolean;
};

function decryptCredential(value: string): string {
  const keyHex = process.env.TENANT_CONNECTION_ENCRYPTION_KEY ?? "";
  if (!/^[a-fA-F0-9]{64}$/.test(keyHex)) throw new Error("TENANT_CONNECTION_ENCRYPTION_KEY_INVALID");
  const parts = String(value || "").split(".");
  if (parts.length !== 4 || parts[0] !== "v1") throw new Error("TENANT_CREDENTIAL_INVALID");
  const decipher = createDecipheriv("aes-256-gcm", Buffer.from(keyHex, "hex"), Buffer.from(parts[1], "base64url"));
  decipher.setAuthTag(Buffer.from(parts[2], "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(parts[3], "base64url")), decipher.final()]).toString("utf8");
}

async function getTenantPool(tenantId: TenantUserInput["tenantId"]) {
  const master = await getSqlPool();
  const result = await master.request().input("tenantId", masterSql.BigInt, tenantId).query(`
    SELECT TOP (1) DatabaseName, ServerName, SqlLoginName, SqlPasswordEncrypted
    FROM dbo.TenantDatabases
    WHERE TenantId = @tenantId AND IsActive = 1
    ORDER BY TenantDatabaseId DESC;
  `);
  const row = result.recordset[0];
  if (!row || !row.DatabaseName || !row.SqlLoginName || !row.SqlPasswordEncrypted) {
    throw new Error("TENANT_DATABASE_NOT_READY");
  }
  const password = decryptCredential(String(row.SqlPasswordEncrypted));
  const port = Number(process.env.TENANT_DB_PORT || process.env.DB_PORT || 1433);
  const pool = new sql.ConnectionPool({
    server: String(row.ServerName || process.env.DB_SERVER || ""),
    port,
    user: String(row.SqlLoginName),
    password,
    database: String(row.DatabaseName),
    connectionTimeout: 10000,
    requestTimeout: 15000,
    pool: { min: 0, max: 2, idleTimeoutMillis: 10000 },
    options: {
      encrypt: process.env.DB_ENCRYPT !== "false",
      trustServerCertificate: process.env.DB_TRUST_SERVER_CERTIFICATE === "true",
    },
  });
  return pool.connect();
}

export async function getTenantSecurityRoles(tenantId: string | number | bigint) {
  const pool = await getTenantPool(tenantId);
  try {
    const result = await pool.request().query(`
      SELECT RoleId, Name, Description, IsSystem
      FROM security.Roles
      ORDER BY Name;
    `);
    return result.recordset.map((row) => ({
      roleId: String(row.RoleId),
      name: String(row.Name),
      description: row.Description == null ? "" : String(row.Description),
      isSystem: Boolean(row.IsSystem),
    }));
  } finally {
    await pool.close();
  }
}

export async function syncTenantSecurityUser(input: TenantUserInput): Promise<void> {
  if (!input.userName.trim() || input.userName.length > 100 || !input.displayName.trim() || input.displayName.length > 150) {
    throw new Error("TENANT_USER_FIELDS_INVALID");
  }
  if (!input.passwordHash) throw new Error("TENANT_USER_PASSWORD_HASH_REQUIRED");
  const pool = await getTenantPool(input.tenantId);
  try {
    await pool.request()
      .input("masterUserId", sql.BigInt, input.masterUserId)
      .input("userName", sql.NVarChar(100), input.userName.trim())
      .input("displayName", sql.NVarChar(150), input.displayName.trim())
      .input("passwordHash", sql.NVarChar(300), input.passwordHash)
      .input("isActive", sql.Bit, input.isActive ?? true)
      .input("roleId", sql.BigInt, input.roleId)
      .query(`
        SET XACT_ABORT ON;

        BEGIN TRY
          BEGIN TRANSACTION;

          IF NOT EXISTS (SELECT 1 FROM security.Roles WHERE RoleId = @roleId)
            THROW 51010, 'TENANT_ROLE_NOT_FOUND', 1;

          DECLARE @userId BIGINT;
          DECLARE @mainBranchId BIGINT;

          SELECT @userId = UserId FROM security.Users WITH (UPDLOCK, HOLDLOCK)
          WHERE MasterUserId = @masterUserId;

          IF @userId IS NULL
          BEGIN
            SELECT @userId = UserId FROM security.Users WITH (UPDLOCK, HOLDLOCK)
            WHERE UserName = @userName AND MasterUserId IS NULL;

            IF @userId IS NOT NULL
              UPDATE security.Users
              SET MasterUserId = @masterUserId, DisplayName = @displayName,
                  PasswordHash = @passwordHash, IsActive = @isActive, UpdatedAt = SYSUTCDATETIME()
              WHERE UserId = @userId;
            ELSE
            BEGIN
              INSERT INTO security.Users (UserName, DisplayName, PasswordHash, IsActive, CreatedAt, UpdatedAt, MasterUserId)
              VALUES (@userName, @displayName, @passwordHash, @isActive, SYSUTCDATETIME(), SYSUTCDATETIME(), @masterUserId);
              SET @userId = SCOPE_IDENTITY();
            END
          END
          ELSE
            UPDATE security.Users
            SET UserName = @userName, DisplayName = @displayName,
                PasswordHash = @passwordHash, IsActive = @isActive, UpdatedAt = SYSUTCDATETIME()
            WHERE UserId = @userId;

          DELETE FROM security.UserRoles WHERE UserId = @userId;
          INSERT INTO security.UserRoles (UserId, RoleId, CreatedAt)
          VALUES (@userId, @roleId, SYSUTCDATETIME());

          IF @isActive = 1
          BEGIN
            SELECT TOP (1) @mainBranchId = BranchId
            FROM core.Branches WITH (UPDLOCK, HOLDLOCK)
            WHERE IsMain = 1 AND IsActive = 1 AND DeletedAt IS NULL
            ORDER BY BranchId;

            IF @mainBranchId IS NULL
              THROW 51012, 'TENANT_MAIN_BRANCH_NOT_FOUND', 1;

            UPDATE core.BranchUsers WITH (UPDLOCK, HOLDLOCK)
            SET IsActive = 1
            WHERE BranchId = @mainBranchId AND UserId = @userId;

            IF @@ROWCOUNT = 0
              INSERT INTO core.BranchUsers (BranchId, UserId, IsActive, AssignedAt)
              VALUES (@mainBranchId, @userId, 1, SYSUTCDATETIME());
          END;

          COMMIT TRANSACTION;
        END TRY
        BEGIN CATCH
          IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
          THROW;
        END CATCH;
      `);
  } finally {
    await pool.close();
  }
}

export async function setTenantSecurityUserRole(
  tenantId: string | number | bigint,
  masterUserId: string | number | bigint,
  roleId: string | number | bigint,
): Promise<void> {
  const pool = await getTenantPool(tenantId);
  try {
    await pool.request()
      .input("masterUserId", sql.BigInt, masterUserId)
      .input("roleId", sql.BigInt, roleId)
      .query(`
        IF NOT EXISTS (SELECT 1 FROM security.Roles WHERE RoleId = @roleId)
          THROW 51010, 'TENANT_ROLE_NOT_FOUND', 1;

        DECLARE @userId BIGINT;
        SELECT @userId = UserId
        FROM security.Users WITH (UPDLOCK, HOLDLOCK)
        WHERE MasterUserId = @masterUserId;

        IF @userId IS NULL
          THROW 51011, 'TENANT_USER_NOT_FOUND', 1;

        DELETE FROM security.UserRoles WHERE UserId = @userId;
        INSERT INTO security.UserRoles (UserId, RoleId, CreatedAt)
        VALUES (@userId, @roleId, SYSUTCDATETIME());
      `);
  } finally {
    await pool.close();
  }
}

export async function getTenantSecurityUserRoleId(
  tenantId: string | number | bigint,
  masterUserId: string | number | bigint,
): Promise<string | null> {
  const pool = await getTenantPool(tenantId);
  try {
    const result = await pool.request()
      .input("masterUserId", sql.BigInt, masterUserId)
      .query(`
        SELECT TOP (1) ur.RoleId
        FROM security.Users u
        INNER JOIN security.UserRoles ur ON ur.UserId = u.UserId
        WHERE u.MasterUserId = @masterUserId
        ORDER BY ur.RoleId;
      `);
    return result.recordset[0] ? String(result.recordset[0].RoleId) : null;
  } finally {
    await pool.close();
  }
}


/** Updates the tenant-local Repair login state for a centrally managed workspace member. */
export async function setTenantSecurityUserActive(
  tenantId: string | number | bigint,
  masterUserId: string | number | bigint,
  isActive: boolean,
): Promise<void> {
  const pool = await getTenantPool(tenantId);
  try {
    await pool.request()
      .input("masterUserId", sql.BigInt, masterUserId)
      .input("isActive", sql.Bit, isActive)
      .query(`
        SET XACT_ABORT ON;
        BEGIN TRY
          BEGIN TRANSACTION;
          DECLARE @userId BIGINT;
          DECLARE @mainBranchId BIGINT;
          SELECT @userId = UserId FROM security.Users WITH (UPDLOCK, HOLDLOCK)
          WHERE MasterUserId = @masterUserId;
          IF @userId IS NULL THROW 51011, 'TENANT_USER_NOT_FOUND', 1;

          IF @isActive = 0
          BEGIN
            IF EXISTS (
              SELECT 1 FROM security.UserRoles ur
              INNER JOIN security.Roles r ON r.RoleId = ur.RoleId
              WHERE ur.UserId = @userId AND r.Name = N'Administrator'
            )
            AND NOT EXISTS (
              SELECT 1
              FROM security.Users u
              INNER JOIN security.UserRoles ur ON ur.UserId = u.UserId
              INNER JOIN security.Roles r ON r.RoleId = ur.RoleId
              WHERE u.IsActive = 1 AND u.UserId <> @userId AND r.Name = N'Administrator'
            )
              THROW 51013, 'LAST_ADMIN', 1;

            UPDATE security.Users
            SET IsActive = 0, UpdatedAt = SYSUTCDATETIME()
            WHERE UserId = @userId;
            UPDATE core.BranchUsers SET IsActive = 0 WHERE UserId = @userId;
          END
          ELSE
          BEGIN
            UPDATE security.Users
            SET IsActive = 1, UpdatedAt = SYSUTCDATETIME()
            WHERE UserId = @userId;

            SELECT TOP (1) @mainBranchId = BranchId
            FROM core.Branches
            WHERE IsMain = 1 AND IsActive = 1 AND DeletedAt IS NULL
            ORDER BY BranchId;
            IF @mainBranchId IS NULL THROW 51012, 'TENANT_MAIN_BRANCH_NOT_FOUND', 1;
            UPDATE core.BranchUsers SET IsActive = 1
            WHERE BranchId = @mainBranchId AND UserId = @userId;
            IF @@ROWCOUNT = 0
              INSERT INTO core.BranchUsers (BranchId, UserId, IsActive, AssignedAt)
              VALUES (@mainBranchId, @userId, 1, SYSUTCDATETIME());
          END;
          COMMIT TRANSACTION;
        END TRY
        BEGIN CATCH
          IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
          THROW;
        END CATCH;
      `);
  } finally {
    await pool.close();
  }
}

/** Ensures an owner has a tenant-local Repair account after the Master password is set.
 * Existing mapped accounts keep their roles and activation state. A unique unlinked legacy
 * account may be attached; otherwise a new Administrator account is created.
 */
export async function ensureTenantSecurityOwnerPassword(
  tenantId: string | number | bigint,
  masterUserId: string | number | bigint,
  userName: string,
  displayName: string,
  passwordHash: string,
): Promise<void> {
  const normalizedUserName = userName.trim();
  const normalizedDisplayName = displayName.trim();
  if (!normalizedUserName || normalizedUserName.length > 100 ||
      !normalizedDisplayName || normalizedDisplayName.length > 150) {
    throw new Error("TENANT_USER_FIELDS_INVALID");
  }
  if (!passwordHash || passwordHash.length > 300) {
    throw new Error("TENANT_USER_PASSWORD_HASH_REQUIRED");
  }

  const pool = await getTenantPool(tenantId);
  try {
    await pool.request()
      .input("masterUserId", sql.BigInt, masterUserId)
      .input("userName", sql.NVarChar(100), normalizedUserName)
      .input("displayName", sql.NVarChar(150), normalizedDisplayName)
      .input("passwordHash", sql.NVarChar(300), passwordHash)
      .query(`
        SET XACT_ABORT ON;
        BEGIN TRY
          BEGIN TRANSACTION;

          DECLARE @userId BIGINT;
          DECLARE @unlinkedCount INT;
          DECLARE @adminRoleId BIGINT;
          DECLARE @mainBranchId BIGINT;

          SELECT @userId = UserId
          FROM security.Users WITH (UPDLOCK, HOLDLOCK)
          WHERE MasterUserId = @masterUserId;

          IF @userId IS NULL
          BEGIN
            SELECT @unlinkedCount = COUNT(*)
            FROM security.Users WITH (UPDLOCK, HOLDLOCK)
            WHERE UserName = @userName AND MasterUserId IS NULL;

            IF @unlinkedCount > 1
              THROW 51020, 'TENANT_OWNER_LEGACY_ACCOUNT_AMBIGUOUS', 1;

            IF @unlinkedCount = 1
            BEGIN
              SELECT @userId = UserId
              FROM security.Users WITH (UPDLOCK, HOLDLOCK)
              WHERE UserName = @userName AND MasterUserId IS NULL;

              IF EXISTS (
                SELECT 1
                FROM security.UserRoles ur
                WHERE ur.UserId = @userId
                  AND NOT EXISTS (
                    SELECT 1 FROM security.UserRoles adminUr
                    INNER JOIN security.Roles adminRole ON adminRole.RoleId = adminUr.RoleId
                    WHERE adminUr.UserId = @userId AND adminRole.Name = N'Administrator'
                  )
              )
                THROW 51021, 'TENANT_OWNER_LEGACY_ACCOUNT_ROLE_CONFLICT', 1;

              UPDATE security.Users
              SET MasterUserId = @masterUserId,
                  DisplayName = @displayName,
                  PasswordHash = @passwordHash,
                  UpdatedAt = SYSUTCDATETIME()
              WHERE UserId = @userId AND MasterUserId IS NULL;

              IF @@ROWCOUNT <> 1
                THROW 51022, 'TENANT_OWNER_LEGACY_ACCOUNT_LINK_FAILED', 1;

              IF NOT EXISTS (
                SELECT 1 FROM security.UserRoles ur
                INNER JOIN security.Roles r ON r.RoleId = ur.RoleId
                WHERE ur.UserId = @userId AND r.Name = N'Administrator'
              )
              BEGIN
                SELECT @adminRoleId = RoleId
                FROM security.Roles
                WHERE Name = N'Administrator';
                IF @adminRoleId IS NULL
                  THROW 51023, 'TENANT_ADMINISTRATOR_ROLE_NOT_FOUND', 1;
                INSERT INTO security.UserRoles (UserId, RoleId, CreatedAt)
                VALUES (@userId, @adminRoleId, SYSUTCDATETIME());
              END
            END
            ELSE
            BEGIN
              IF EXISTS (SELECT 1 FROM security.Users WITH (UPDLOCK, HOLDLOCK) WHERE UserName = @userName)
                THROW 51024, 'TENANT_OWNER_USERNAME_ALREADY_LINKED', 1;

              SELECT @adminRoleId = RoleId
              FROM security.Roles
              WHERE Name = N'Administrator';
              IF @adminRoleId IS NULL
                THROW 51023, 'TENANT_ADMINISTRATOR_ROLE_NOT_FOUND', 1;

              INSERT INTO security.Users
                (UserName, DisplayName, PasswordHash, IsActive, CreatedAt, UpdatedAt, MasterUserId)
              VALUES
                (@userName, @displayName, @passwordHash, 1, SYSUTCDATETIME(), SYSUTCDATETIME(), @masterUserId);
              SET @userId = SCOPE_IDENTITY();

              INSERT INTO security.UserRoles (UserId, RoleId, CreatedAt)
              VALUES (@userId, @adminRoleId, SYSUTCDATETIME());
            END
          END
          ELSE
          BEGIN
            UPDATE security.Users
            SET PasswordHash = @passwordHash, UpdatedAt = SYSUTCDATETIME()
            WHERE UserId = @userId;
            IF @@ROWCOUNT <> 1
              THROW 51025, 'TENANT_OWNER_PASSWORD_UPDATE_FAILED', 1;
          END;

          SELECT TOP (1) @mainBranchId = BranchId
          FROM core.Branches WITH (UPDLOCK, HOLDLOCK)
          WHERE IsMain = 1 AND IsActive = 1 AND DeletedAt IS NULL
          ORDER BY BranchId;

          IF @mainBranchId IS NULL
            THROW 51026, 'TENANT_MAIN_BRANCH_NOT_FOUND', 1;

          UPDATE core.BranchUsers
          SET IsActive = 1
          WHERE BranchId = @mainBranchId AND UserId = @userId;

          IF @@ROWCOUNT = 0
            INSERT INTO core.BranchUsers (BranchId, UserId, IsActive, AssignedAt)
            VALUES (@mainBranchId, @userId, 1, SYSUTCDATETIME());

          COMMIT TRANSACTION;
        END TRY
        BEGIN CATCH
          IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
          THROW;
        END CATCH;
      `);
  } finally {
    await pool.close();
  }
}

/** Updates only the mirrored password hash; membership, roles and activation remain untouched. */
export async function updateTenantSecurityUserPasswordHash(
  tenantId: string | number | bigint,
  masterUserId: string | number | bigint,
  passwordHash: string,
): Promise<void> {
  if (!passwordHash) throw new Error("TENANT_USER_PASSWORD_HASH_REQUIRED");
  const pool = await getTenantPool(tenantId);
  try {
    await pool.request()
      .input("masterUserId", sql.BigInt, masterUserId)
      .input("passwordHash", sql.NVarChar(300), passwordHash)
      .query(`
        UPDATE security.Users
        SET PasswordHash = @passwordHash, UpdatedAt = SYSUTCDATETIME()
        WHERE MasterUserId = @masterUserId;
        IF @@ROWCOUNT <> 1
          THROW 51027, 'TENANT_USER_NOT_FOUND_OR_MAPPING_INVALID', 1;
      `);
  } finally {
    await pool.close();
  }
}

