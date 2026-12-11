import mysql, { Pool, PoolConnection } from "mysql2/promise";
import { env } from "../config/env.js";

let pool: Pool | null = null;

export function createPool(databaseOverride?: string): Pool {
  const newPool = mysql.createPool({
    host: env.db.host,
    port: env.db.port,
    user: env.db.user,
    password: env.db.password,
    database: databaseOverride ?? env.db.database,
    connectionLimit: env.db.connectionLimit,
    waitForConnections: true,
    queueLimit: 0,
    decimalNumbers: false, // Keep DECIMAL as exact strings for decimal.js
    supportBigNumbers: true,
    bigNumberStrings: false,
    timezone: "Z",
    dateStrings: false,
    multipleStatements: false,
    namedPlaceholders: false,
  });
  return newPool;
}

export function getPool(): Pool {
  if (!pool) {
    pool = createPool();
  }
  return pool;
}

export function setPool(customPool: Pool): void {
  pool = customPool;
}

export async function closePool(): Promise<void> {
  if (pool) {
    await pool.end();
    pool = null;
  }
}

/**
 * Run a callback inside an InnoDB transaction with READ COMMITTED isolation.
 * READ COMMITTED matches PostgreSQL's default isolation level and avoids
 * InnoDB gap-lock deadlocks and stale snapshot reads during idempotency rechecks.
 */
export async function withTransaction<T>(
  fn: (conn: PoolConnection) => Promise<T>,
  targetPool: Pool = getPool()
): Promise<T> {
  const conn = await targetPool.getConnection();
  try {
    await conn.query("SET TRANSACTION ISOLATION LEVEL READ COMMITTED");
    await conn.beginTransaction();
    const result = await fn(conn);
    await conn.commit();
    return result;
  } catch (err) {
    try {
      await conn.rollback();
    } catch {
      // Ignore rollback errors if connection already closed
    }
    throw err;
  } finally {
    conn.release();
  }
}

/**
 * Run a nested unit of work inside a MySQL SAVEPOINT so duplicate-key errors
 * can be isolated and recovered cleanly.
 */
export async function withSavepoint<T>(
  conn: PoolConnection,
  name: string,
  fn: () => Promise<T>
): Promise<T> {
  const safeName = name.replace(/[^a-zA-Z0-9_]/g, "_");
  await conn.query(`SAVEPOINT \`${safeName}\``);
  try {
    const result = await fn();
    await conn.query(`RELEASE SAVEPOINT \`${safeName}\``);
    return result;
  } catch (err) {
    await conn.query(`ROLLBACK TO SAVEPOINT \`${safeName}\``);
    throw err;
  }
}

export function isDuplicateEntryError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    ((err as { code?: string }).code === "ER_DUP_ENTRY" ||
      (err as { errno?: number }).errno === 1062)
  );
}
