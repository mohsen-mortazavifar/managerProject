import sql, { type config as SqlConfig } from "mssql";

const globalForTaskFlowSql = globalThis as typeof globalThis & {
  taskFlowSqlPool?: sql.ConnectionPool;
  taskFlowSqlPoolPromise?: Promise<sql.ConnectionPool>;
};

function getTaskFlowSqlConfig(): SqlConfig {
  const server = process.env.TASKFLOW_DB_SERVER;
  const user = process.env.TASKFLOW_DB_USER;
  const password = process.env.TASKFLOW_DB_PASSWORD;
  const database = process.env.TASKFLOW_DB_NAME || "TaskFlow";

  if (!server || !user || !password) {
    throw new Error("TASKFLOW_DB_SERVER, TASKFLOW_DB_USER and TASKFLOW_DB_PASSWORD must be configured.");
  }

  const portValue = process.env.TASKFLOW_DB_PORT;
  const port = portValue ? Number(portValue) : 1433;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("TASKFLOW_DB_PORT must be a valid TCP port.");
  }

  return {
    server,
    port,
    user,
    password,
    database,
    connectionTimeout: 10_000,
    requestTimeout: 15_000,
    pool: { min: 0, max: 5, idleTimeoutMillis: 30_000 },
    options: {
      encrypt: process.env.TASKFLOW_DB_ENCRYPT !== "false",
      trustServerCertificate: process.env.TASKFLOW_DB_TRUST_SERVER_CERTIFICATE === "true",
    },
  };
}

export async function getTaskFlowSqlPool(): Promise<sql.ConnectionPool> {
  if (globalForTaskFlowSql.taskFlowSqlPool?.connected) {
    return globalForTaskFlowSql.taskFlowSqlPool;
  }

  if (!globalForTaskFlowSql.taskFlowSqlPoolPromise) {
    const pool = new sql.ConnectionPool(getTaskFlowSqlConfig());
    globalForTaskFlowSql.taskFlowSqlPoolPromise = pool.connect().then(
      (connectedPool) => {
        globalForTaskFlowSql.taskFlowSqlPool = connectedPool;
        return connectedPool;
      },
      (error: unknown) => {
        globalForTaskFlowSql.taskFlowSqlPoolPromise = undefined;
        throw error;
      },
    );
  }

  return globalForTaskFlowSql.taskFlowSqlPoolPromise;
}

export { sql as taskFlowSql };
