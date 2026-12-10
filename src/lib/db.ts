import { createHash } from "node:crypto";
import sql, { type config as SqlConfig } from "mssql";

const globalForSql = globalThis as typeof globalThis & {
  sqlPool?: sql.ConnectionPool;
  sqlPoolPromise?: Promise<sql.ConnectionPool>;
  sqlPoolConfigHash?: string;
};

function getSqlConfig(): SqlConfig {
  const server = process.env.DB_SERVER;
  const user = process.env.DB_USER;
  const password = process.env.DB_PASSWORD;
  const database = process.env.DB_NAME;

  if (!server || ! user || !password || !database) {
    throw new Error("SQL Server environment variables are not fully configured.");
  }

  const portValue = process.env.DB_PORT;
  const port = portValue ? Number(portValue) : 1433;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("DB_PORT must be a valid TCP port.");
  }

  return {
    server,
    port,
    user,
    password,
    database,
    connectionTimeout: 10_000,
    requestTimeout: 15_000,
    pool: { min: 0, max: 10, idleTimeoutMillis: 30_000 },
    options: {
      encrypt: process.env.DB_ENCRYPT !== "false",
      trustServerCertificate: process.env.DB_TRUST_SERVER_CERTIFICATE === "true",
    },
  };
}

function getSqlConfigHash(config: SqlConfig): string {
  // Keep only a one-way fingerprint in globalThis; never retain credentials as a cache key.
  return createHash("sha256").update(JSON.stringify(config)).digest("hex");
}

export async function getSqlPool(): Promise<sql.ConnectionPool> {
  const config = getSqlConfig();
  const configHash = getSqlConfigHash(config);

  if (globalForSql.sqlPoolConfigHash !== configHash) {
    const previousPool = globalForSql.sqlPool;
    globalForSql.sqlPool = undefined;
    globalForSql.sqlPoolPromise = undefined;
    globalForSql.sqlPoolConfigHash = configHash;

    // A pending connection closes itself when it resolves and detects that its
    // configuration is no longer current (see the guarded assignment below).
    if (previousPool) {
      void previousPool.close().catch((error: unknown) => {
        console.error("[database] failed to close the previous SQL pool:", error);
      });
    }
  }

  if (globalForSql.sqlPool?.connected) {
    return globalForSql.sqlPool;
  }

  if (!globalForSql.sqlPoolPromise) {
    const pool = new sql.ConnectionPool(config);
    let connectionPromise: Promise<sql.ConnectionPool>;

    connectionPromise = pool.connect().then(
      (connectedPool) => {
        if (
          globalForSql.sqlPoolConfigHash === configHash &&
          globalForSql.sqlPoolPromise === connectionPromise
        ) {
          globalForSql.sqlPool = connectedPool;
        } else {
          // The environment changed while this connection was opening.
          void connectedPool.close().catch((error: unknown) => {
            console.error("[database] failed to close a superseded SQL pool:", error);
          });
        }
        return connectedPool;
      },
      (error: unknown) => {
        if (
          globalForSql.sqlPoolConfigHash === configHash &&
          globalForSql.sqlPoolPromise === connectionPromise
        ) {
          globalForSql.sqlPool = undefined;
          globalForSql.sqlPoolPromise = undefined;
          globalForSql.sqlPoolConfigHash = undefined;
        }
        throw error;
      },
    );

    globalForSql.sqlPoolPromise = connectionPromise;
  }

  return globalForSql.sqlPoolPromise;
}

export { sql };
