import { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { runMigrations } from "../src/db/migrate.js";
import { closePool, getPool } from "../src/db/pool.js";
import { generateAuthToken, hashPassword } from "../src/utils/password.js";

async function seed() {
  await runMigrations();
  const pool = getPool();

  const username = process.env.SEED_USERNAME ?? "admin";
  const password = process.env.SEED_PASSWORD ?? "admin12345!";
  const email = process.env.SEED_EMAIL ?? "admin@example.com";

  const [existingUser] = await pool.query<RowDataPacket[]>(
    `SELECT id FROM auth_user WHERE username = ? LIMIT 1`,
    [username]
  );

  let userId: number;
  if (existingUser.length > 0) {
    userId = Number(existingUser[0].id);
  } else {
    const hash = await hashPassword(password);
    const [res] = await pool.query<ResultSetHeader>(
      `INSERT INTO auth_user (username, email, password, is_staff, is_superuser) VALUES (?, ?, ?, 1, 1)`,
      [username, email, hash]
    );
    userId = Number(res.insertId);
  }

  const [existingToken] = await pool.query<RowDataPacket[]>(
    `SELECT \`key\` FROM authtoken_token WHERE user_id = ? LIMIT 1`,
    [userId]
  );
  const token = existingToken.length > 0 ? String(existingToken[0].key) : generateAuthToken();
  if (existingToken.length === 0) {
    await pool.query(`INSERT INTO authtoken_token (\`key\`, user_id) VALUES (?, ?)`, [
      token,
      userId,
    ]);
  }

  const [existingOrg] = await pool.query<RowDataPacket[]>(
    `SELECT id FROM operations_organization WHERE slug = 'default-org' LIMIT 1`
  );
  let orgId: number;
  if (existingOrg.length > 0) {
    orgId = Number(existingOrg[0].id);
  } else {
    const [res] = await pool.query<ResultSetHeader>(
      `INSERT INTO operations_organization (name, slug) VALUES ('Default Organization', 'default-org')`
    );
    orgId = Number(res.insertId);
  }

  const [existingLoc] = await pool.query<RowDataPacket[]>(
    `SELECT id FROM operations_location WHERE organization_id = ? AND code = 'MAIN' LIMIT 1`,
    [orgId]
  );
  if (existingLoc.length === 0) {
    await pool.query(
      `INSERT INTO operations_location (organization_id, name, code, address) VALUES (?, 'Main Branch', 'MAIN', '')`,
      [orgId]
    );
  }

  const [existingMem] = await pool.query<RowDataPacket[]>(
    `SELECT id FROM operations_membership WHERE organization_id = ? AND user_id = ? LIMIT 1`,
    [orgId, userId]
  );
  if (existingMem.length === 0) {
    await pool.query(
      `INSERT INTO operations_membership (organization_id, user_id, role) VALUES (?, ?, 'OWNER')`,
      [orgId, userId]
    );
  }

  console.log("Seed complete:", { username, organizationId: orgId, authToken: token });
  await closePool();
}

seed().catch((err) => {
  console.error("Seed failed:", err);
  process.exit(1);
});
