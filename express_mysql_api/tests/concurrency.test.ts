import { Decimal } from "decimal.js";
import { Pool, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { MOVEMENT_TYPE } from "../src/modules/operations/constants.js";
import { postStockMovement } from "../src/modules/operations/services.js";
import { ValidationError } from "../src/utils/errors.js";
import {
  createUserWithToken,
  resetTestDatabase,
  setupTestDatabase,
  teardownTestDatabase,
} from "./helpers.js";

describe("MySQL InnoDB Concurrent Stock Tests", () => {
  let pool: Pool;
  let userId: number;
  let productId: number;
  let locationId: number;

  beforeAll(async () => {
    pool = await setupTestDatabase();
  });

  beforeEach(async () => {
    await resetTestDatabase(pool);
    const user = await createUserWithToken(pool, "concurrent");
    userId = user.id;

    const [orgRes] = await pool.query<ResultSetHeader>(
      `INSERT INTO operations_organization (name, slug) VALUES ('Concurrency Org', 'concurrency-org')`
    );
    const orgId = Number(orgRes.insertId);

    const [locRes] = await pool.query<ResultSetHeader>(
      `INSERT INTO operations_location (organization_id, name, code, address) VALUES (?, 'Main', 'MAIN', '')`,
      [orgId]
    );
    locationId = Number(locRes.insertId);

    const [memRes] = await pool.query<ResultSetHeader>(
      `INSERT INTO operations_membership (organization_id, user_id, role) VALUES (?, ?, 'MANAGER')`,
      [orgId, userId]
    );
    await pool.query(
      `INSERT INTO operations_membership_locations (membership_id, location_id) VALUES (?, ?)`,
      [memRes.insertId, locationId]
    );

    const [catRes] = await pool.query<ResultSetHeader>(
      `INSERT INTO operations_category (organization_id, name) VALUES (?, 'Aggregate')`,
      [orgId]
    );
    const [unitRes] = await pool.query<ResultSetHeader>(
      `INSERT INTO operations_unitofmeasure (organization_id, name, symbol) VALUES (?, 'Tonne', 't')`,
      [orgId]
    );
    const [prodRes] = await pool.query<ResultSetHeader>(
      `INSERT INTO operations_product (organization_id, category_id, unit_id, sku, name, description, reorder_level)
       VALUES (?, ?, ?, 'AGG-1', 'Aggregate', '', '0.000')`,
      [orgId, catRes.insertId, unitRes.insertId]
    );
    productId = Number(prodRes.insertId);

    await postStockMovement(
      {
        productId,
        locationId,
        quantityDelta: "10",
        movementType: MOVEMENT_TYPE.OPENING,
        userId,
        idempotencyKey: "concurrency-seed",
      },
      pool
    );
  });

  afterAll(async () => {
    await teardownTestDatabase();
  });

  it("prevents two concurrent sales from overselling a balance", async () => {
    const sell = async (key: string) => {
      try {
        await postStockMovement(
          {
            productId,
            locationId,
            quantityDelta: "-7",
            movementType: MOVEMENT_TYPE.SALE,
            userId,
            idempotencyKey: key,
          },
          pool
        );
        return "posted";
      } catch (err) {
        if (err instanceof ValidationError) {
          return "rejected";
        }
        throw err;
      }
    };

    const outcomes = await Promise.all([sell("concurrent-sale-a"), sell("concurrent-sale-b")]);
    expect(outcomes.sort()).toEqual(["posted", "rejected"]);

    const [balRows] = await pool.query<RowDataPacket[]>(
      `SELECT quantity FROM operations_stockbalance WHERE product_id = ? AND location_id = ?`,
      [productId, locationId]
    );
    expect(balRows[0].quantity).toBe("3.000");

    const [sumRows] = await pool.query<RowDataPacket[]>(
      `SELECT SUM(quantity_delta) AS total FROM operations_stockmovement WHERE product_id = ? AND location_id = ?`,
      [productId, locationId]
    );
    expect(new Decimal(sumRows[0].total).equals(3)).toBe(true);
  });

  it("creates only one movement for concurrent retries with the same idempotency key", async () => {
    const post = async () => {
      const movement = await postStockMovement(
        {
          productId,
          locationId,
          quantityDelta: "2",
          movementType: MOVEMENT_TYPE.ADJUSTMENT_IN,
          userId,
          idempotencyKey: "same-concurrent-idempotency-key",
        },
        pool
      );
      return movement.id;
    };

    const ids = await Promise.all([post(), post()]);
    expect(ids[0]).toBe(ids[1]);

    const [cntRows] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS cnt FROM operations_stockmovement WHERE idempotency_key = ?`,
      ["same-concurrent-idempotency-key"]
    );
    expect(Number(cntRows[0].cnt)).toBe(1);

    const [balRows] = await pool.query<RowDataPacket[]>(
      `SELECT quantity FROM operations_stockbalance WHERE product_id = ? AND location_id = ?`,
      [productId, locationId]
    );
    expect(balRows[0].quantity).toBe("12.000");
  });
});
