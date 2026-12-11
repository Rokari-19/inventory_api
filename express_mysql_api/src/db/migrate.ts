import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import mysql, { Connection } from "mysql2/promise";
import { env } from "../config/env.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.resolve(__dirname, "migrations");

export async function runMigrations(databaseName: string = env.db.database): Promise<void> {
  // First ensure database exists using a server-level connection
  const adminConn = await mysql.createConnection({
    host: env.db.host,
    port: env.db.port,
    user: env.db.user,
    password: env.db.password,
    multipleStatements: true,
    timezone: "Z",
    allowPublicKeyRetrieval: true
  });

  try {
    await adminConn.query(
      `CREATE DATABASE IF NOT EXISTS \`${databaseName.replace(/`/g, "``")}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
    );
  } finally {
    await adminConn.end();
  }

  const conn = await mysql.createConnection({
    host: env.db.host,
    port: env.db.port,
    user: env.db.user,
    password: env.db.password,
    database: databaseName,
    multipleStatements: true,
    timezone: "Z",
  });

  try {
    await applyMigrationsOnConnection(conn);
  } finally {
    await conn.end();
  }
}

export async function applyMigrationsOnConnection(conn: Connection): Promise<void> {
  await conn.query(`
    CREATE TABLE IF NOT EXISTS _schema_migrations (
      name VARCHAR(255) PRIMARY KEY,
      applied_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  const [appliedRows] = await conn.query<mysql.RowDataPacket[]>(
    "SELECT name FROM _schema_migrations"
  );
  const applied = new Set(appliedRows.map((r) => String(r.name)));

  const files = (await fs.readdir(MIGRATIONS_DIR))
    .filter((f) => f.endsWith(".sql"))
    .sort();

  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = await fs.readFile(path.join(MIGRATIONS_DIR, file), "utf8");
    await conn.query(sql);
    await conn.query("INSERT INTO _schema_migrations (name) VALUES (?)", [file]);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runMigrations()
    .then(() => {
      console.log(`Migrations applied cleanly to MySQL database "${env.db.database}".`);
      process.exit(0);
    })
    .catch((err) => {
      console.error("Migration failed:", err);
      process.exit(1);
    });
}
