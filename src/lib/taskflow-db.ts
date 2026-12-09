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
  const port = process.env.TASKFLOW_DB_PORT ? Number(process.env.TASKFLOW_DB_PORT) : 1433;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("TASKFLOW_DB_PORT is invalid.");
  return {
    server, port, user, password, database,
    connectionTimeout: 10000, requestTimeout: 15000,
    pool: { min: 0, max: 5, idleTimeoutMillis: 30000 },
    options: {
      encrypt: process.env.TASKFLOW_DB_ENCRYPT !== "false",
      trustServerCertificate: process.env.TASKFLOW_DB_TRUST_SERVER_CERTIFICATE === "true",
    },
  };
}

export async function getTaskFlowSqlPool(): Promise<sql.ConnectionPool> {
  if (globalForTaskFlowSql.taskFlowSqlPool?.connected) return globalForTaskFlowSql.taskFlowSqlPool;
  if (!globalForTaskFlowSql.taskFlowSqlPoolPromise) {
    const pool = new sql.ConnectionPool(getTaskFlowSqlConfig());
    globalForTaskFlowSql.taskFlowSqlPoolPromise = pool.connect().then(
      (connected) => { globalForTaskFlowSql.taskFlowSqlPool = connected; return connected; },
      (error: unknown) => { globalForTaskFlowSql.taskFlowSqlPoolPromise = undefined; throw error; },
    );
  }
  return globalForTaskFlowSql.taskFlowSqlPoolPromise;
}

export { sql as taskFlowSql };
