import mysql, { Pool, ResultSetHeader } from "mysql2/promise";
import { env } from "../src/config/env.js";
import { applyMigrationsOnConnection } from "../src/db/migrate.js";
import { closePool, createPool, setPool } from "../src/db/pool.js";
import { generateAuthToken, hashPassword } from "../src/utils/password.js";

let testPool: Pool | null = null;

export async function setupTestDatabase(): Promise<Pool> {
  const dbName = env.db.testDatabase;
  const adminConn = await mysql.createConnection({
    host: env.db.host,
    port: env.db.port,
    user: env.db.user,
    password: env.db.password,
    multipleStatements: true,
    timezone: "Z",
  });
  try {
    await adminConn.query(
      `CREATE DATABASE IF NOT EXISTS \`${dbName.replace(/`/g, "``")}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
    );
  } finally {
    await adminConn.end();
  }

  const migConn = await mysql.createConnection({
    host: env.db.host,
    port: env.db.port,
    user: env.db.user,
    password: env.db.password,
    database: dbName,
    multipleStatements: true,
    timezone: "Z",
  });
  try {
    await applyMigrationsOnConnection(migConn);
  } finally {
    await migConn.end();
  }

  testPool = createPool(dbName);
  setPool(testPool);
  return testPool;
}

export async function resetTestDatabase(pool: Pool): Promise<void> {
  const tables = [
    "operations_auditevent",
    "operations_openingstockimportline",
    "operations_openingstockimport",
    "operations_stockadjustmentline",
    "operations_stockadjustment",
    "operations_saleline",
    "operations_sale",
    "operations_stocktransferline",
    "operations_stocktransfer",
    "operations_purchasereceiptline",
    "operations_purchasereceipt",
    "operations_purchaseorderline",
    "operations_purchaseorder",
    "operations_stockmovement",
    "operations_stockbalance",
    "operations_supplierproduct",
    "operations_supplier",
    "operations_product",
    "operations_unitofmeasure",
    "operations_category",
    "operations_membership_locations",
    "operations_membership",
    "operations_location",
    "operations_organization",
    "core_item_supplier",
    "core_item",
    "core_supplier",
    "authtoken_token",
    "auth_user",
  ];

  const conn = await pool.getConnection();
  try {
    await conn.query("SET FOREIGN_KEY_CHECKS = 0");
    for (const table of tables) {
      await conn.query(`TRUNCATE TABLE \`${table}\``);
    }
    await conn.query("SET FOREIGN_KEY_CHECKS = 1");
  } finally {
    conn.release();
  }
}

export async function teardownTestDatabase(): Promise<void> {
  await closePool();
  testPool = null;
}

export async function createUserWithToken(
  pool: Pool,
  username: string,
  password = "test-password-123",
  email = ""
): Promise<{ id: number; username: string; token: string }> {
  const hash = await hashPassword(password);
  const [userRes] = await pool.query<ResultSetHeader>(
    `INSERT INTO auth_user (username, email, password) VALUES (?, ?, ?)`,
    [username, email, hash]
  );
  const id = Number(userRes.insertId);
  const token = generateAuthToken();
  await pool.query(`INSERT INTO authtoken_token (\`key\`, user_id) VALUES (?, ?)`, [token, id]);
  return { id, username, token };
}

export async function createOrgFixture(pool: Pool) {
  const requester = await createUserWithToken(pool, "requester");
  const manager = await createUserWithToken(pool, "manager");

  const [orgRes] = await pool.query<ResultSetHeader>(
    `INSERT INTO operations_organization (name, slug) VALUES ('Materials Group', 'materials')`
  );
  const orgId = Number(orgRes.insertId);

  const [srcRes] = await pool.query<ResultSetHeader>(
    `INSERT INTO operations_location (organization_id, name, code, address) VALUES (?, 'Kubwa', 'KUB', '')`,
    [orgId]
  );
  const sourceId = Number(srcRes.insertId);

  const [dstRes] = await pool.query<ResultSetHeader>(
    `INSERT INTO operations_location (organization_id, name, code, address) VALUES (?, 'Gwarinpa', 'GWA', '')`,
    [orgId]
  );
  const destinationId = Number(dstRes.insertId);

  const [reqMem] = await pool.query<ResultSetHeader>(
    `INSERT INTO operations_membership (organization_id, user_id, role) VALUES (?, ?, 'STOREKEEPER')`,
    [orgId, requester.id]
  );
  await pool.query(
    `INSERT INTO operations_membership_locations (membership_id, location_id) VALUES (?, ?), (?, ?)`,
    [reqMem.insertId, sourceId, reqMem.insertId, destinationId]
  );

  const [mgrMem] = await pool.query<ResultSetHeader>(
    `INSERT INTO operations_membership (organization_id, user_id, role) VALUES (?, ?, 'MANAGER')`,
    [orgId, manager.id]
  );
  await pool.query(
    `INSERT INTO operations_membership_locations (membership_id, location_id) VALUES (?, ?), (?, ?)`,
    [mgrMem.insertId, sourceId, mgrMem.insertId, destinationId]
  );

  const [catRes] = await pool.query<ResultSetHeader>(
    `INSERT INTO operations_category (organization_id, name) VALUES (?, 'Cement')`,
    [orgId]
  );
  const categoryId = Number(catRes.insertId);

  const [unitRes] = await pool.query<ResultSetHeader>(
    `INSERT INTO operations_unitofmeasure (organization_id, name, symbol) VALUES (?, 'Bag', 'bag')`,
    [orgId]
  );
  const unitId = Number(unitRes.insertId);

  const [prodRes] = await pool.query<ResultSetHeader>(
    `INSERT INTO operations_product (organization_id, category_id, unit_id, sku, name, description, reorder_level)
     VALUES (?, ?, ?, 'CEM-001', 'Cement', '', '0.000')`,
    [orgId, categoryId, unitId]
  );
  const productId = Number(prodRes.insertId);

  const [supRes] = await pool.query<ResultSetHeader>(
    `INSERT INTO operations_supplier (organization_id, name, email, phone, address)
     VALUES (?, 'Supplier A', '', '', '')`,
    [orgId]
  );
  const supplierId = Number(supRes.insertId);

  return {
    requester,
    manager,
    orgId,
    sourceId,
    destinationId,
    categoryId,
    unitId,
    productId,
    supplierId,
  };
}
