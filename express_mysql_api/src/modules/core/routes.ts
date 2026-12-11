import { Router } from "express";
import { PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { z } from "zod";
import { getPool, isDuplicateEntryError, withTransaction } from "../../db/pool.js";
import { requireAuth } from "../../middleware/auth.js";
import { formatDecimal2, validateDecimalBounds } from "../../utils/decimal.js";
import { NotFound, ValidationError } from "../../utils/errors.js";
import { toIsoDate } from "../../utils/serialize.js";
import { slugify } from "../../utils/slugify.js";

export const coreRouter = Router();

coreRouter.use(requireAuth);

const itemBodySchema = z.object({
  name: z
    .string({ required_error: "This field is required." })
    .trim()
    .min(1, "This field may not be blank.")
    .max(65, "Ensure this field has no more than 65 characters."),
  desc: z
    .string()
    .max(255, "Ensure this field has no more than 255 characters.")
    .nullable()
    .optional(),
  price: z.unknown(),
  quantity: z.unknown(),
  supplier: z.array(z.string(), { required_error: "This field is required." }),
});

const supplierBodySchema = z.object({
  supplier_name: z
    .string({ required_error: "This field is required." })
    .trim()
    .min(1, "This field may not be blank.")
    .max(65, "Ensure this field has no more than 65 characters."),
  supplier_email: z
    .string({ required_error: "This field is required." })
    .email("Enter a valid email address.")
    .max(100, "Ensure this field has no more than 100 characters."),
  supplier_phone: z.unknown(),
  items: z.array(z.string(), { required_error: "This field is required." }),
});

function parseIntField(value: unknown, field: string): number {
  if (typeof value === "boolean" || value === null || value === undefined || value === "") {
    throw new ValidationError({ [field]: ["A valid integer is required."] });
  }
  const num = Number(value);
  if (!Number.isInteger(num) || num < -2147483648 || num > 2147483647) {
    throw new ValidationError({ [field]: ["A valid integer is required."] });
  }
  return num;
}

async function resolveSupplierIdsByName(
  conn: Pick<PoolConnection, "query">,
  names: string[]
): Promise<number[]> {
  if (names.length === 0) return [];
  const uniqueNames = [...new Set(names)];
  const [rows] = await conn.query<RowDataPacket[]>(
    `SELECT id, supplier_name FROM core_supplier WHERE supplier_name IN (?)`,
    [uniqueNames]
  );
  const byName = new Map(rows.map((r) => [String(r.supplier_name), Number(r.id)]));
  for (const name of names) {
    if (!byName.has(name)) {
      throw new ValidationError({
        supplier: [`Object with supplier_name=${name} does not exist.`],
      });
    }
  }
  return [...new Set(names.map((n) => byName.get(n)!))];
}

async function resolveItemIdsByName(
  conn: Pick<PoolConnection, "query">,
  names: string[]
): Promise<number[]> {
  if (names.length === 0) return [];
  const uniqueNames = [...new Set(names)];
  const [rows] = await conn.query<RowDataPacket[]>(
    `SELECT id, name FROM core_item WHERE name IN (?)`,
    [uniqueNames]
  );
  const byName = new Map(rows.map((r) => [String(r.name), Number(r.id)]));
  for (const name of names) {
    if (!byName.has(name)) {
      throw new ValidationError({
        items: [`Object with name=${name} does not exist.`],
      });
    }
  }
  return [...new Set(names.map((n) => byName.get(n)!))];
}

async function serializeItems(
  conn: Pick<PoolConnection, "query">,
  itemRows: RowDataPacket[]
) {
  if (itemRows.length === 0) return [];
  const ids = itemRows.map((r) => Number(r.id));
  const [relRows] = await conn.query<RowDataPacket[]>(
    `SELECT cis.item_id, s.supplier_name
     FROM core_item_supplier cis
     INNER JOIN core_supplier s ON s.id = cis.supplier_id
     WHERE cis.item_id IN (?)
     ORDER BY cis.id ASC`,
    [ids]
  );
  const supMap = new Map<number, string[]>();
  for (const r of relRows) {
    const itemId = Number(r.item_id);
    if (!supMap.has(itemId)) supMap.set(itemId, []);
    supMap.get(itemId)!.push(String(r.supplier_name));
  }

  return itemRows.map((row) => {
    const slug = row.item_slug ? String(row.item_slug) : slugify(String(row.name));
    return {
      id: Number(row.id),
      name: String(row.name),
      desc: row.desc === null || row.desc === undefined ? null : String(row.desc),
      price: formatDecimal2(row.price),
      quantity: Number(row.quantity),
      supplier: supMap.get(Number(row.id)) ?? [],
      date_added: toIsoDate(row.date_added),
      get_absolute_url: `/${slug}/`,
    };
  });
}

async function serializeSuppliers(
  conn: Pick<PoolConnection, "query">,
  supplierRows: RowDataPacket[]
) {
  if (supplierRows.length === 0) return [];
  const ids = supplierRows.map((r) => Number(r.id));
  const [relRows] = await conn.query<RowDataPacket[]>(
    `SELECT cis.supplier_id, i.name
     FROM core_item_supplier cis
     INNER JOIN core_item i ON i.id = cis.item_id
     WHERE cis.supplier_id IN (?)
     ORDER BY cis.id ASC`,
    [ids]
  );
  const itemMap = new Map<number, string[]>();
  for (const r of relRows) {
    const supplierId = Number(r.supplier_id);
    if (!itemMap.has(supplierId)) itemMap.set(supplierId, []);
    itemMap.get(supplierId)!.push(String(r.name));
  }

  return supplierRows.map((row) => {
    const slug = row.supplier_slug
      ? String(row.supplier_slug)
      : slugify(String(row.supplier_name));
    return {
      id: Number(row.id),
      supplier_name: String(row.supplier_name),
      supplier_email: String(row.supplier_email),
      supplier_phone: Number(row.supplier_phone),
      get_absolute_url: `/${slug}/`,
      items: itemMap.get(Number(row.id)) ?? [],
      supplier_slug: row.supplier_slug ? String(row.supplier_slug) : null,
    };
  });
}

// GET /api/v1/all-items/ (unpaginated list matching AllItems GenericAPIView)
coreRouter.get("/all-items", async (_req, res, next) => {
  try {
    const pool = getPool();
    const [rows] = await pool.query<RowDataPacket[]>(`SELECT * FROM core_item ORDER BY id ASC`);
    res.status(200).json(await serializeItems(pool, rows));
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/all-suppliers/ (unpaginated list matching AllSuppliers GenericAPIView)
coreRouter.get("/all-suppliers", async (_req, res, next) => {
  try {
    const pool = getPool();
    const [rows] = await pool.query<RowDataPacket[]>(`SELECT * FROM core_supplier ORDER BY id ASC`);
    res.status(200).json(await serializeSuppliers(pool, rows));
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/add-to-inventory/
coreRouter.post("/add-to-inventory", async (req, res, next) => {
  try {
    const parsed = itemBodySchema.parse(req.body);
    const price = validateDecimalBounds(parsed.price, {
      maxDigits: 8,
      decimalPlaces: 2,
      fieldName: "price",
    });
    const quantity = parseIntField(parsed.quantity, "quantity");
    const itemSlug = slugify(parsed.name).slice(0, 50);

    const created = await withTransaction(async (conn) => {
      const supplierIds = await resolveSupplierIdsByName(conn, parsed.supplier);
      const today = new Date().toISOString().slice(0, 10);

      let insertId: number;
      try {
        const [result] = await conn.query<ResultSetHeader>(
          `INSERT INTO core_item (name, \`desc\`, price, date_added, quantity, item_slug)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [parsed.name, parsed.desc ?? null, price.toFixed(2), today, quantity, itemSlug || null]
        );
        insertId = Number(result.insertId);
      } catch (err) {
        if (isDuplicateEntryError(err)) {
          throw new ValidationError({ name: ["Item with this slug already exists."] });
        }
        throw err;
      }

      for (const sid of supplierIds) {
        await conn.query(
          `INSERT INTO core_item_supplier (item_id, supplier_id) VALUES (?, ?)`,
          [insertId, sid]
        );
      }
      const [rows] = await conn.query<RowDataPacket[]>(
        `SELECT * FROM core_item WHERE id = ? LIMIT 1`,
        [insertId]
      );
      const serialized = await serializeItems(conn, rows);
      return serialized[0];
    });

    res.status(201).json(created);
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/add-supplier/
coreRouter.post("/add-supplier", async (req, res, next) => {
  try {
    const parsed = supplierBodySchema.parse(req.body);
    const phone = parseIntField(parsed.supplier_phone, "supplier_phone");
    const supplierSlug = slugify(parsed.supplier_name).slice(0, 50);

    const created = await withTransaction(async (conn) => {
      const itemIds = await resolveItemIdsByName(conn, parsed.items);
      let insertId: number;
      try {
        const [result] = await conn.query<ResultSetHeader>(
          `INSERT INTO core_supplier (supplier_name, supplier_email, supplier_phone, supplier_slug)
           VALUES (?, ?, ?, ?)`,
          [parsed.supplier_name, parsed.supplier_email, phone, supplierSlug || null]
        );
        insertId = Number(result.insertId);
      } catch (err) {
        if (isDuplicateEntryError(err)) {
          throw new ValidationError({
            supplier_name: ["Supplier with this slug already exists."],
          });
        }
        throw err;
      }

      for (const itemId of itemIds) {
        await conn.query(
          `INSERT INTO core_item_supplier (item_id, supplier_id) VALUES (?, ?)`,
          [itemId, insertId]
        );
      }
      const [rows] = await conn.query<RowDataPacket[]>(
        `SELECT * FROM core_supplier WHERE id = ? LIMIT 1`,
        [insertId]
      );
      const serialized = await serializeSuppliers(conn, rows);
      return serialized[0];
    });

    res.status(201).json(created);
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/items/:item_slug/
coreRouter.get("/items/:item_slug", async (req, res, next) => {
  try {
    const pool = getPool();
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT * FROM core_item WHERE item_slug = ? LIMIT 1`,
      [req.params.item_slug]
    );
    if (rows.length === 0) throw new NotFound();
    const serialized = await serializeItems(pool, rows);
    res.status(200).json(serialized[0]);
  } catch (err) {
    next(err);
  }
});

// PUT /api/v1/items/:item_slug/ -> returns 202 Accepted
coreRouter.put("/items/:item_slug", async (req, res, next) => {
  try {
    const parsed = itemBodySchema.parse(req.body);
    const price = validateDecimalBounds(parsed.price, {
      maxDigits: 8,
      decimalPlaces: 2,
      fieldName: "price",
    });
    const quantity = parseIntField(parsed.quantity, "quantity");

    const updated = await withTransaction(async (conn) => {
      const [existing] = await conn.query<RowDataPacket[]>(
        `SELECT * FROM core_item WHERE item_slug = ? LIMIT 1 FOR UPDATE`,
        [req.params.item_slug]
      );
      if (existing.length === 0) throw new NotFound();
      const itemId = Number(existing[0].id);

      const supplierIds = await resolveSupplierIdsByName(conn, parsed.supplier);
      await conn.query(
        `UPDATE core_item SET name = ?, \`desc\` = ?, price = ?, quantity = ? WHERE id = ?`,
        [parsed.name, parsed.desc ?? null, price.toFixed(2), quantity, itemId]
      );
      await conn.query(`DELETE FROM core_item_supplier WHERE item_id = ?`, [itemId]);
      for (const sid of supplierIds) {
        await conn.query(
          `INSERT INTO core_item_supplier (item_id, supplier_id) VALUES (?, ?)`,
          [itemId, sid]
        );
      }

      const [rows] = await conn.query<RowDataPacket[]>(
        `SELECT * FROM core_item WHERE id = ? LIMIT 1`,
        [itemId]
      );
      const serialized = await serializeItems(conn, rows);
      return serialized[0];
    });

    res.status(202).json(updated);
  } catch (err) {
    next(err);
  }
});

// DELETE /api/v1/items/:item_slug/ -> returns 204 No Content
coreRouter.delete("/items/:item_slug", async (req, res, next) => {
  try {
    const [result] = await getPool().query<ResultSetHeader>(
      `DELETE FROM core_item WHERE item_slug = ?`,
      [req.params.item_slug]
    );
    if (result.affectedRows === 0) throw new NotFound();
    res.status(204).send();
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/supply/:supplier_slug/
coreRouter.get("/supply/:supplier_slug", async (req, res, next) => {
  try {
    const pool = getPool();
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT * FROM core_supplier WHERE supplier_slug = ? LIMIT 1`,
      [req.params.supplier_slug]
    );
    if (rows.length === 0) throw new NotFound();
    const serialized = await serializeSuppliers(pool, rows);
    res.status(200).json(serialized[0]);
  } catch (err) {
    next(err);
  }
});

// PUT /api/v1/supply/:supplier_slug/ -> returns 202 Accepted
coreRouter.put("/supply/:supplier_slug", async (req, res, next) => {
  try {
    const parsed = supplierBodySchema.parse(req.body);
    const phone = parseIntField(parsed.supplier_phone, "supplier_phone");

    const updated = await withTransaction(async (conn) => {
      const [existing] = await conn.query<RowDataPacket[]>(
        `SELECT * FROM core_supplier WHERE supplier_slug = ? LIMIT 1 FOR UPDATE`,
        [req.params.supplier_slug]
      );
      if (existing.length === 0) throw new NotFound();
      const supplierId = Number(existing[0].id);

      const itemIds = await resolveItemIdsByName(conn, parsed.items);
      await conn.query(
        `UPDATE core_supplier
         SET supplier_name = ?, supplier_email = ?, supplier_phone = ?
         WHERE id = ?`,
        [parsed.supplier_name, parsed.supplier_email, phone, supplierId]
      );
      await conn.query(`DELETE FROM core_item_supplier WHERE supplier_id = ?`, [supplierId]);
      for (const itemId of itemIds) {
        await conn.query(
          `INSERT INTO core_item_supplier (item_id, supplier_id) VALUES (?, ?)`,
          [itemId, supplierId]
        );
      }

      const [rows] = await conn.query<RowDataPacket[]>(
        `SELECT * FROM core_supplier WHERE id = ? LIMIT 1`,
        [supplierId]
      );
      const serialized = await serializeSuppliers(conn, rows);
      return serialized[0];
    });

    res.status(202).json(updated);
  } catch (err) {
    next(err);
  }
});
