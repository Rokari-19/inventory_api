import { parse as parseCsv } from "csv-parse/sync";
import { Decimal } from "decimal.js";
import { Request, Router } from "express";
import multer from "multer";
import { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { z } from "zod";
import { getPool, isDuplicateEntryError, withTransaction } from "../../db/pool.js";
import { requireAuth } from "../../middleware/auth.js";
import {
  accessibleLocations,
  mapLocationRow,
  membershipFor,
  resolveOrgAndMembership,
  ROLE,
} from "../../middleware/orgScope.js";
import {
  formatDecimal2,
  formatDecimal3,
  validateDecimalBounds,
} from "../../utils/decimal.js";
import {
  MethodNotAllowed,
  NotFound,
  PermissionDenied,
  ValidationError,
} from "../../utils/errors.js";
import { DEFAULT_PAGE_SIZE, getPageNumber, paginate } from "../../utils/pagination.js";
import { toIsoTimestamp } from "../../utils/serialize.js";
import {
  ADJUSTMENT_STATUS,
  PO_STATUS,
  SALE_STATUS,
  TRANSFER_STATUS,
} from "./constants.js";
import {
  fetchAdjustmentById,
  fetchPurchaseOrderById,
  fetchPurchaseReceiptById,
  fetchSaleById,
  fetchTransferById,
  serializeAdjustments,
  serializeCategory,
  serializeLocation,
  serializeOpeningImports,
  serializeProduct,
  serializePurchaseOrders,
  serializePurchaseReceipts,
  serializeSales,
  serializeStockBalance,
  serializeStockMovement,
  serializeSupplier,
  serializeTransfers,
  serializeUnit,
} from "./serializers.js";
import {
  approvePurchaseOrder,
  approveTransfer,
  cancelPurchaseOrder,
  cancelTransfer,
  completeSale,
  dispatchTransfer,
  importOpeningStock,
  receivePurchaseOrder,
  receiveTransfer,
  recordAuditEvent,
  rejectTransfer,
  reviewStockAdjustment,
} from "./services.js";

export const operationsRouter = Router();
operationsRouter.use(requireAuth);

const csvUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
});

function parseIdParam(raw: string | string[]): number {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value || !/^\d+$/.test(value)) throw new NotFound();
  return Number.parseInt(value, 10);
}

function parsePositiveInt(val: unknown, field: string): number {
  if (typeof val === "boolean" || val === null || val === undefined || val === "") {
    throw new ValidationError({ [field]: ["Incorrect type. Expected pk value."] });
  }
  const n = Number(val);
  if (!Number.isInteger(n) || n < 1) {
    throw new ValidationError({ [field]: ["Invalid pk - object does not exist."] });
  }
  return n;
}

const CREATE_SALE_ROLES = new Set<string>([ROLE.OWNER, ROLE.ADMIN, ROLE.MANAGER, ROLE.SALES]);
const CREATE_OPS_ROLES = new Set<string>([ROLE.OWNER, ROLE.ADMIN, ROLE.MANAGER, ROLE.STOREKEEPER]);

// ==================== Organizations & Locations ====================

// GET /api/v2/operations/organizations/
operationsRouter.get("/organizations", async (req, res, next) => {
  try {
    const page = getPageNumber(req);
    const offset = (page - 1) * DEFAULT_PAGE_SIZE;
    const pool = getPool();

    const [countRows] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS cnt
       FROM operations_membership m
       INNER JOIN operations_organization o ON o.id = m.organization_id
       WHERE m.user_id = ? AND m.is_active = 1 AND o.is_active = 1`,
      [req.user!.id]
    );
    const count = Number(countRows[0].cnt);

    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT m.id AS membership_id, m.role, o.id AS org_id, o.name AS org_name, o.slug AS org_slug
       FROM operations_membership m
       INNER JOIN operations_organization o ON o.id = m.organization_id
       WHERE m.user_id = ? AND m.is_active = 1 AND o.is_active = 1
       ORDER BY o.name ASC
       LIMIT ? OFFSET ?`,
      [req.user!.id, DEFAULT_PAGE_SIZE, offset]
    );

    const results = [];
    for (const r of rows) {
      const orgId = Number(r.org_id);
      const role = String(r.role);
      let locs;
      if (role === ROLE.OWNER || role === ROLE.ADMIN) {
        const [locRows] = await pool.query<RowDataPacket[]>(
          `SELECT * FROM operations_location WHERE organization_id = ? AND is_active = 1 ORDER BY name ASC`,
          [orgId]
        );
        locs = locRows.map(mapLocationRow);
      } else {
        const [locRows] = await pool.query<RowDataPacket[]>(
          `SELECT l.* FROM operations_location l
           INNER JOIN operations_membership_locations ml ON ml.location_id = l.id
           WHERE ml.membership_id = ? AND l.is_active = 1
           ORDER BY l.name ASC`,
          [Number(r.membership_id)]
        );
        locs = locRows.map(mapLocationRow);
      }
      results.push({
        organization_id: orgId,
        organization_name: String(r.org_name),
        organization_slug: String(r.org_slug),
        role,
        locations: locs.map((l) => ({
          id: l.id,
          name: l.name,
          code: l.code,
          address: l.address,
          is_active: l.is_active,
        })),
      });
    }

    res.json(paginate(req, count, page, results));
  } catch (err) {
    next(err);
  }
});

// GET /api/v2/operations/locations/
operationsRouter.get("/locations", async (req, res, next) => {
  try {
    const { organization } = await resolveOrgAndMembership(req);
    const page = getPageNumber(req);
    const locs = await accessibleLocations(req.user!.id, organization.id);
    const start = (page - 1) * DEFAULT_PAGE_SIZE;
    const slice = locs.slice(start, start + DEFAULT_PAGE_SIZE).map((l) => ({
      id: l.id,
      name: l.name,
      code: l.code,
      address: l.address,
      is_active: l.is_active,
    }));
    res.json(paginate(req, locs.length, page, slice));
  } catch (err) {
    next(err);
  }
});

// ==================== Categories ====================

const categorySchema = z.object({
  name: z.string({ required_error: "This field is required." }).trim().min(1).max(100),
  is_active: z.boolean().optional(),
});

operationsRouter.get("/categories", async (req, res, next) => {
  try {
    const { organization } = await resolveOrgAndMembership(req, {
      missingHeaderMessage: "X-Organization-ID is required.",
    });
    const page = getPageNumber(req);
    const offset = (page - 1) * DEFAULT_PAGE_SIZE;
    const pool = getPool();
    const [countRows] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS cnt FROM operations_category WHERE organization_id = ?`,
      [organization.id]
    );
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT * FROM operations_category WHERE organization_id = ? ORDER BY name ASC LIMIT ? OFFSET ?`,
      [organization.id, DEFAULT_PAGE_SIZE, offset]
    );
    res.json(paginate(req, Number(countRows[0].cnt), page, rows.map(serializeCategory)));
  } catch (err) {
    next(err);
  }
});

operationsRouter.post("/categories", async (req, res, next) => {
  try {
    const { organization } = await resolveOrgAndMembership(req, {
      missingHeaderMessage: "X-Organization-ID is required.",
    });
    const parsed = categorySchema.parse(req.body);
    try {
      const [resInsert] = await getPool().query<ResultSetHeader>(
        `INSERT INTO operations_category (organization_id, name, is_active) VALUES (?, ?, ?)`,
        [organization.id, parsed.name, parsed.is_active === false ? 0 : 1]
      );
      const [rows] = await getPool().query<RowDataPacket[]>(
        `SELECT * FROM operations_category WHERE id = ?`,
        [resInsert.insertId]
      );
      res.status(201).json(serializeCategory(rows[0]));
    } catch (err) {
      if (isDuplicateEntryError(err)) {
        throw new ValidationError({ name: ["Category with this name already exists."] });
      }
      throw err;
    }
  } catch (err) {
    next(err);
  }
});

operationsRouter.get("/categories/:id", async (req, res, next) => {
  try {
    const { organization } = await resolveOrgAndMembership(req, {
      missingHeaderMessage: "X-Organization-ID is required.",
    });
    const id = parseIdParam(req.params.id);
    const [rows] = await getPool().query<RowDataPacket[]>(
      `SELECT * FROM operations_category WHERE id = ? AND organization_id = ? LIMIT 1`,
      [id, organization.id]
    );
    if (rows.length === 0) throw new NotFound();
    res.json(serializeCategory(rows[0]));
  } catch (err) {
    next(err);
  }
});

async function updateCategory(req: Request, partial: boolean) {
  const { organization } = await resolveOrgAndMembership(req, {
    missingHeaderMessage: "X-Organization-ID is required.",
  });
  const id = parseIdParam(req.params.id);
  const [existingRows] = await getPool().query<RowDataPacket[]>(
    `SELECT * FROM operations_category WHERE id = ? AND organization_id = ? LIMIT 1`,
    [id, organization.id]
  );
  if (existingRows.length === 0) throw new NotFound();
  const schema = partial ? categorySchema.partial() : categorySchema;
  const parsed = schema.parse(req.body);
  const name = parsed.name ?? String(existingRows[0].name);
  const isActive =
    parsed.is_active !== undefined ? (parsed.is_active ? 1 : 0) : Number(existingRows[0].is_active);
  try {
    await getPool().query(
      `UPDATE operations_category SET name = ?, is_active = ?, updated_at = CURRENT_TIMESTAMP(6) WHERE id = ?`,
      [name, isActive, id]
    );
  } catch (err) {
    if (isDuplicateEntryError(err)) {
      throw new ValidationError({ name: ["Category with this name already exists."] });
    }
    throw err;
  }
  const [rows] = await getPool().query<RowDataPacket[]>(
    `SELECT * FROM operations_category WHERE id = ? LIMIT 1`,
    [id]
  );
  return serializeCategory(rows[0]);
}

operationsRouter.put("/categories/:id", async (req, res, next) => {
  try {
    res.json(await updateCategory(req, false));
  } catch (err) {
    next(err);
  }
});

operationsRouter.patch("/categories/:id", async (req, res, next) => {
  try {
    res.json(await updateCategory(req, true));
  } catch (err) {
    next(err);
  }
});

operationsRouter.delete("/categories/:id", async (req, res, next) => {
  try {
    const { organization } = await resolveOrgAndMembership(req, {
      missingHeaderMessage: "X-Organization-ID is required.",
    });
    const id = parseIdParam(req.params.id);
    const [result] = await getPool().query<ResultSetHeader>(
      `DELETE FROM operations_category WHERE id = ? AND organization_id = ?`,
      [id, organization.id]
    );
    if (result.affectedRows === 0) throw new NotFound();
    res.status(204).send();
  } catch (err) {
    next(err);
  }
});

// ==================== Units of Measure ====================

const unitSchema = z.object({
  name: z.string({ required_error: "This field is required." }).trim().min(1).max(60),
  symbol: z.string({ required_error: "This field is required." }).trim().min(1).max(12),
});

operationsRouter.get("/units", async (req, res, next) => {
  try {
    const { organization } = await resolveOrgAndMembership(req, {
      missingHeaderMessage: "X-Organization-ID is required.",
    });
    const page = getPageNumber(req);
    const offset = (page - 1) * DEFAULT_PAGE_SIZE;
    const pool = getPool();
    const [countRows] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS cnt FROM operations_unitofmeasure WHERE organization_id = ?`,
      [organization.id]
    );
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT * FROM operations_unitofmeasure WHERE organization_id = ? ORDER BY id ASC LIMIT ? OFFSET ?`,
      [organization.id, DEFAULT_PAGE_SIZE, offset]
    );
    res.json(paginate(req, Number(countRows[0].cnt), page, rows.map(serializeUnit)));
  } catch (err) {
    next(err);
  }
});

operationsRouter.post("/units", async (req, res, next) => {
  try {
    const { organization } = await resolveOrgAndMembership(req, {
      missingHeaderMessage: "X-Organization-ID is required.",
    });
    const parsed = unitSchema.parse(req.body);
    try {
      const [result] = await getPool().query<ResultSetHeader>(
        `INSERT INTO operations_unitofmeasure (organization_id, name, symbol) VALUES (?, ?, ?)`,
        [organization.id, parsed.name, parsed.symbol]
      );
      const [rows] = await getPool().query<RowDataPacket[]>(
        `SELECT * FROM operations_unitofmeasure WHERE id = ?`,
        [result.insertId]
      );
      res.status(201).json(serializeUnit(rows[0]));
    } catch (err) {
      if (isDuplicateEntryError(err)) {
        throw new ValidationError({ symbol: ["Unit symbol already exists in this organization."] });
      }
      throw err;
    }
  } catch (err) {
    next(err);
  }
});

operationsRouter.get("/units/:id", async (req, res, next) => {
  try {
    const { organization } = await resolveOrgAndMembership(req, {
      missingHeaderMessage: "X-Organization-ID is required.",
    });
    const id = parseIdParam(req.params.id);
    const [rows] = await getPool().query<RowDataPacket[]>(
      `SELECT * FROM operations_unitofmeasure WHERE id = ? AND organization_id = ? LIMIT 1`,
      [id, organization.id]
    );
    if (rows.length === 0) throw new NotFound();
    res.json(serializeUnit(rows[0]));
  } catch (err) {
    next(err);
  }
});

async function updateUnit(req: Request, partial: boolean) {
  const { organization } = await resolveOrgAndMembership(req, {
    missingHeaderMessage: "X-Organization-ID is required.",
  });
  const id = parseIdParam(req.params.id);
  const [existingRows] = await getPool().query<RowDataPacket[]>(
    `SELECT * FROM operations_unitofmeasure WHERE id = ? AND organization_id = ? LIMIT 1`,
    [id, organization.id]
  );
  if (existingRows.length === 0) throw new NotFound();
  const parsed = (partial ? unitSchema.partial() : unitSchema).parse(req.body);
  const name = parsed.name ?? String(existingRows[0].name);
  const symbol = parsed.symbol ?? String(existingRows[0].symbol);
  try {
    await getPool().query(
      `UPDATE operations_unitofmeasure SET name = ?, symbol = ?, updated_at = CURRENT_TIMESTAMP(6) WHERE id = ?`,
      [name, symbol, id]
    );
  } catch (err) {
    if (isDuplicateEntryError(err)) {
      throw new ValidationError({ symbol: ["Unit symbol already exists in this organization."] });
    }
    throw err;
  }
  const [rows] = await getPool().query<RowDataPacket[]>(
    `SELECT * FROM operations_unitofmeasure WHERE id = ? LIMIT 1`,
    [id]
  );
  return serializeUnit(rows[0]);
}

operationsRouter.put("/units/:id", async (req, res, next) => {
  try {
    res.json(await updateUnit(req, false));
  } catch (err) {
    next(err);
  }
});

operationsRouter.patch("/units/:id", async (req, res, next) => {
  try {
    res.json(await updateUnit(req, true));
  } catch (err) {
    next(err);
  }
});

operationsRouter.delete("/units/:id", async (req, res, next) => {
  try {
    const { organization } = await resolveOrgAndMembership(req, {
      missingHeaderMessage: "X-Organization-ID is required.",
    });
    const id = parseIdParam(req.params.id);
    const [result] = await getPool().query<ResultSetHeader>(
      `DELETE FROM operations_unitofmeasure WHERE id = ? AND organization_id = ?`,
      [id, organization.id]
    );
    if (result.affectedRows === 0) throw new NotFound();
    res.status(204).send();
  } catch (err) {
    next(err);
  }
});

// ==================== Products ====================

const productSchema = z.object({
  sku: z.string({ required_error: "This field is required." }).trim().min(1).max(64),
  name: z.string({ required_error: "This field is required." }).trim().min(1).max(180),
  description: z.string().optional(),
  category: z.unknown(),
  unit: z.unknown(),
  reorder_level: z.unknown().optional(),
  is_active: z.boolean().optional(),
});

async function validateProductRefs(
  organizationId: number,
  categoryId: number,
  unitId: number,
  sku: string,
  excludeProductId?: number
) {
  const pool = getPool();
  const [skuRows] = await pool.query<RowDataPacket[]>(
    excludeProductId
      ? `SELECT id FROM operations_product WHERE organization_id = ? AND sku = ? AND id <> ? LIMIT 1`
      : `SELECT id FROM operations_product WHERE organization_id = ? AND sku = ? LIMIT 1`,
    excludeProductId ? [organizationId, sku, excludeProductId] : [organizationId, sku]
  );
  if (skuRows.length > 0) {
    throw new ValidationError({ sku: ["SKU already exists in this organization."] });
  }

  const [catRows] = await pool.query<RowDataPacket[]>(
    `SELECT id, organization_id FROM operations_category WHERE id = ? LIMIT 1`,
    [categoryId]
  );
  if (catRows.length === 0) {
    throw new ValidationError({ category: [`Invalid pk "${categoryId}" - object does not exist.`] });
  }
  if (Number(catRows[0].organization_id) !== organizationId) {
    throw new ValidationError({ category: ["Must belong to the active organization."] });
  }

  const [unitRows] = await pool.query<RowDataPacket[]>(
    `SELECT id, organization_id FROM operations_unitofmeasure WHERE id = ? LIMIT 1`,
    [unitId]
  );
  if (unitRows.length === 0) {
    throw new ValidationError({ unit: [`Invalid pk "${unitId}" - object does not exist.`] });
  }
  if (Number(unitRows[0].organization_id) !== organizationId) {
    throw new ValidationError({ unit: ["Must belong to the active organization."] });
  }
}

operationsRouter.get("/products", async (req, res, next) => {
  try {
    const { organization } = await resolveOrgAndMembership(req, {
      missingHeaderMessage: "X-Organization-ID is required.",
    });
    const page = getPageNumber(req);
    const offset = (page - 1) * DEFAULT_PAGE_SIZE;
    const pool = getPool();
    const [countRows] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS cnt FROM operations_product WHERE organization_id = ?`,
      [organization.id]
    );
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT * FROM operations_product WHERE organization_id = ? ORDER BY name ASC LIMIT ? OFFSET ?`,
      [organization.id, DEFAULT_PAGE_SIZE, offset]
    );
    res.json(paginate(req, Number(countRows[0].cnt), page, rows.map(serializeProduct)));
  } catch (err) {
    next(err);
  }
});

operationsRouter.post("/products", async (req, res, next) => {
  try {
    const { organization } = await resolveOrgAndMembership(req, {
      missingHeaderMessage: "X-Organization-ID is required.",
    });
    const parsed = productSchema.parse(req.body);
    const categoryId = parsePositiveInt(parsed.category, "category");
    const unitId = parsePositiveInt(parsed.unit, "unit");
    const reorderLevel =
      parsed.reorder_level !== undefined
        ? validateDecimalBounds(parsed.reorder_level, {
            maxDigits: 16,
            decimalPlaces: 3,
            minValue: 0,
            fieldName: "reorder_level",
          })
        : new Decimal(0);

    await validateProductRefs(organization.id, categoryId, unitId, parsed.sku);

    const [result] = await getPool().query<ResultSetHeader>(
      `INSERT INTO operations_product
         (organization_id, category_id, unit_id, sku, name, description, reorder_level, is_active)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        organization.id,
        categoryId,
        unitId,
        parsed.sku,
        parsed.name,
        parsed.description ?? "",
        reorderLevel.toFixed(3),
        parsed.is_active === false ? 0 : 1,
      ]
    );
    const [rows] = await getPool().query<RowDataPacket[]>(
      `SELECT * FROM operations_product WHERE id = ?`,
      [result.insertId]
    );
    res.status(201).json(serializeProduct(rows[0]));
  } catch (err) {
    next(err);
  }
});

operationsRouter.get("/products/:id", async (req, res, next) => {
  try {
    const { organization } = await resolveOrgAndMembership(req, {
      missingHeaderMessage: "X-Organization-ID is required.",
    });
    const id = parseIdParam(req.params.id);
    const [rows] = await getPool().query<RowDataPacket[]>(
      `SELECT * FROM operations_product WHERE id = ? AND organization_id = ? LIMIT 1`,
      [id, organization.id]
    );
    if (rows.length === 0) throw new NotFound();
    res.json(serializeProduct(rows[0]));
  } catch (err) {
    next(err);
  }
});

async function updateProduct(req: Request, partial: boolean) {
  const { organization } = await resolveOrgAndMembership(req, {
    missingHeaderMessage: "X-Organization-ID is required.",
  });
  const id = parseIdParam(req.params.id);
  const [existingRows] = await getPool().query<RowDataPacket[]>(
    `SELECT * FROM operations_product WHERE id = ? AND organization_id = ? LIMIT 1`,
    [id, organization.id]
  );
  if (existingRows.length === 0) throw new NotFound();
  const existing = existingRows[0];

  const parsed = (partial ? productSchema.partial() : productSchema).parse(req.body);
  const sku = parsed.sku ?? String(existing.sku);
  const name = parsed.name ?? String(existing.name);
  const description =
    parsed.description !== undefined ? parsed.description : String(existing.description ?? "");
  const categoryId =
    parsed.category !== undefined
      ? parsePositiveInt(parsed.category, "category")
      : Number(existing.category_id);
  const unitId =
    parsed.unit !== undefined
      ? parsePositiveInt(parsed.unit, "unit")
      : Number(existing.unit_id);
  const reorderLevel =
    parsed.reorder_level !== undefined
      ? validateDecimalBounds(parsed.reorder_level, {
          maxDigits: 16,
          decimalPlaces: 3,
          minValue: 0,
          fieldName: "reorder_level",
        })
      : new Decimal(existing.reorder_level);
  const isActive =
    parsed.is_active !== undefined ? (parsed.is_active ? 1 : 0) : Number(existing.is_active);

  await validateProductRefs(organization.id, categoryId, unitId, sku, id);

  await getPool().query(
    `UPDATE operations_product
     SET sku = ?, name = ?, description = ?, category_id = ?, unit_id = ?, reorder_level = ?, is_active = ?, updated_at = CURRENT_TIMESTAMP(6)
     WHERE id = ?`,
    [sku, name, description, categoryId, unitId, reorderLevel.toFixed(3), isActive, id]
  );
  const [rows] = await getPool().query<RowDataPacket[]>(
    `SELECT * FROM operations_product WHERE id = ? LIMIT 1`,
    [id]
  );
  return serializeProduct(rows[0]);
}

operationsRouter.put("/products/:id", async (req, res, next) => {
  try {
    res.json(await updateProduct(req, false));
  } catch (err) {
    next(err);
  }
});

operationsRouter.patch("/products/:id", async (req, res, next) => {
  try {
    res.json(await updateProduct(req, true));
  } catch (err) {
    next(err);
  }
});

operationsRouter.delete("/products/:id", async (req, res, next) => {
  try {
    const { organization } = await resolveOrgAndMembership(req, {
      missingHeaderMessage: "X-Organization-ID is required.",
    });
    const id = parseIdParam(req.params.id);
    const [result] = await getPool().query<ResultSetHeader>(
      `DELETE FROM operations_product WHERE id = ? AND organization_id = ?`,
      [id, organization.id]
    );
    if (result.affectedRows === 0) throw new NotFound();
    res.status(204).send();
  } catch (err) {
    next(err);
  }
});

// ==================== Suppliers ====================

const supplierSchema = z.object({
  name: z.string({ required_error: "This field is required." }).trim().min(1).max(180),
  email: z.string().email("Enter a valid email address.").max(254).optional().or(z.literal("")),
  phone: z.string().max(32).optional(),
  address: z.string().optional(),
  is_active: z.boolean().optional(),
});

operationsRouter.get("/suppliers", async (req, res, next) => {
  try {
    const { organization } = await resolveOrgAndMembership(req, {
      missingHeaderMessage: "X-Organization-ID is required.",
    });
    const page = getPageNumber(req);
    const offset = (page - 1) * DEFAULT_PAGE_SIZE;
    const pool = getPool();
    const [countRows] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS cnt FROM operations_supplier WHERE organization_id = ?`,
      [organization.id]
    );
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT * FROM operations_supplier WHERE organization_id = ? ORDER BY id ASC LIMIT ? OFFSET ?`,
      [organization.id, DEFAULT_PAGE_SIZE, offset]
    );
    res.json(paginate(req, Number(countRows[0].cnt), page, rows.map(serializeSupplier)));
  } catch (err) {
    next(err);
  }
});

operationsRouter.post("/suppliers", async (req, res, next) => {
  try {
    const { organization } = await resolveOrgAndMembership(req, {
      missingHeaderMessage: "X-Organization-ID is required.",
    });
    const parsed = supplierSchema.parse(req.body);
    try {
      const [result] = await getPool().query<ResultSetHeader>(
        `INSERT INTO operations_supplier (organization_id, name, email, phone, address, is_active)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [
          organization.id,
          parsed.name,
          parsed.email ?? "",
          parsed.phone ?? "",
          parsed.address ?? "",
          parsed.is_active === false ? 0 : 1,
        ]
      );
      const [rows] = await getPool().query<RowDataPacket[]>(
        `SELECT * FROM operations_supplier WHERE id = ?`,
        [result.insertId]
      );
      res.status(201).json(serializeSupplier(rows[0]));
    } catch (err) {
      if (isDuplicateEntryError(err)) {
        throw new ValidationError({ name: ["Supplier with this name already exists."] });
      }
      throw err;
    }
  } catch (err) {
    next(err);
  }
});

operationsRouter.get("/suppliers/:id", async (req, res, next) => {
  try {
    const { organization } = await resolveOrgAndMembership(req, {
      missingHeaderMessage: "X-Organization-ID is required.",
    });
    const id = parseIdParam(req.params.id);
    const [rows] = await getPool().query<RowDataPacket[]>(
      `SELECT * FROM operations_supplier WHERE id = ? AND organization_id = ? LIMIT 1`,
      [id, organization.id]
    );
    if (rows.length === 0) throw new NotFound();
    res.json(serializeSupplier(rows[0]));
  } catch (err) {
    next(err);
  }
});

async function updateSupplier(req: Request, partial: boolean) {
  const { organization } = await resolveOrgAndMembership(req, {
    missingHeaderMessage: "X-Organization-ID is required.",
  });
  const id = parseIdParam(req.params.id);
  const [existingRows] = await getPool().query<RowDataPacket[]>(
    `SELECT * FROM operations_supplier WHERE id = ? AND organization_id = ? LIMIT 1`,
    [id, organization.id]
  );
  if (existingRows.length === 0) throw new NotFound();
  const existing = existingRows[0];
  const parsed = (partial ? supplierSchema.partial() : supplierSchema).parse(req.body);

  const name = parsed.name ?? String(existing.name);
  const email = parsed.email !== undefined ? parsed.email : String(existing.email ?? "");
  const phone = parsed.phone !== undefined ? parsed.phone : String(existing.phone ?? "");
  const address = parsed.address !== undefined ? parsed.address : String(existing.address ?? "");
  const isActive =
    parsed.is_active !== undefined ? (parsed.is_active ? 1 : 0) : Number(existing.is_active);

  try {
    await getPool().query(
      `UPDATE operations_supplier
       SET name = ?, email = ?, phone = ?, address = ?, is_active = ?, updated_at = CURRENT_TIMESTAMP(6)
       WHERE id = ?`,
      [name, email, phone, address, isActive, id]
    );
  } catch (err) {
    if (isDuplicateEntryError(err)) {
      throw new ValidationError({ name: ["Supplier with this name already exists."] });
    }
    throw err;
  }
  const [rows] = await getPool().query<RowDataPacket[]>(
    `SELECT * FROM operations_supplier WHERE id = ? LIMIT 1`,
    [id]
  );
  return serializeSupplier(rows[0]);
}

operationsRouter.put("/suppliers/:id", async (req, res, next) => {
  try {
    res.json(await updateSupplier(req, false));
  } catch (err) {
    next(err);
  }
});

operationsRouter.patch("/suppliers/:id", async (req, res, next) => {
  try {
    res.json(await updateSupplier(req, true));
  } catch (err) {
    next(err);
  }
});

operationsRouter.delete("/suppliers/:id", async (req, res, next) => {
  try {
    const { organization } = await resolveOrgAndMembership(req, {
      missingHeaderMessage: "X-Organization-ID is required.",
    });
    const id = parseIdParam(req.params.id);
    const [result] = await getPool().query<ResultSetHeader>(
      `DELETE FROM operations_supplier WHERE id = ? AND organization_id = ?`,
      [id, organization.id]
    );
    if (result.affectedRows === 0) throw new NotFound();
    res.status(204).send();
  } catch (err) {
    next(err);
  }
});

// ==================== Stock Balances & Movements (Read-Only) ====================

operationsRouter.get("/stock", async (req, res, next) => {
  try {
    const { organization } = await resolveOrgAndMembership(req);
    const locs = await accessibleLocations(req.user!.id, organization.id);
    const page = getPageNumber(req);
    if (locs.length === 0) {
      res.json(paginate(req, 0, page, []));
      return;
    }
    const locIds = locs.map((l) => l.id);
    const offset = (page - 1) * DEFAULT_PAGE_SIZE;
    const pool = getPool();
    const [countRows] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS cnt
       FROM operations_stockbalance sb
       INNER JOIN operations_product p ON p.id = sb.product_id
       WHERE p.organization_id = ? AND sb.location_id IN (?)`,
      [organization.id, locIds]
    );
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT sb.*, p.name AS product_name, p.sku, l.name AS location_name
       FROM operations_stockbalance sb
       INNER JOIN operations_product p ON p.id = sb.product_id
       INNER JOIN operations_location l ON l.id = sb.location_id
       WHERE p.organization_id = ? AND sb.location_id IN (?)
       ORDER BY sb.id ASC
       LIMIT ? OFFSET ?`,
      [organization.id, locIds, DEFAULT_PAGE_SIZE, offset]
    );
    res.json(paginate(req, Number(countRows[0].cnt), page, rows.map(serializeStockBalance)));
  } catch (err) {
    next(err);
  }
});

operationsRouter.get("/stock/:id", async (req, res, next) => {
  try {
    const { organization } = await resolveOrgAndMembership(req);
    const id = parseIdParam(req.params.id);
    const locs = await accessibleLocations(req.user!.id, organization.id);
    if (locs.length === 0) throw new NotFound();
    const locIds = locs.map((l) => l.id);
    const [rows] = await getPool().query<RowDataPacket[]>(
      `SELECT sb.*, p.name AS product_name, p.sku, l.name AS location_name
       FROM operations_stockbalance sb
       INNER JOIN operations_product p ON p.id = sb.product_id
       INNER JOIN operations_location l ON l.id = sb.location_id
       WHERE sb.id = ? AND p.organization_id = ? AND sb.location_id IN (?)
       LIMIT 1`,
      [id, organization.id, locIds]
    );
    if (rows.length === 0) throw new NotFound();
    res.json(serializeStockBalance(rows[0]));
  } catch (err) {
    next(err);
  }
});

operationsRouter.get("/movements", async (req, res, next) => {
  try {
    const { organization } = await resolveOrgAndMembership(req);
    const locs = await accessibleLocations(req.user!.id, organization.id);
    const page = getPageNumber(req);
    if (locs.length === 0) {
      res.json(paginate(req, 0, page, []));
      return;
    }
    const locIds = locs.map((l) => l.id);
    const offset = (page - 1) * DEFAULT_PAGE_SIZE;
    const pool = getPool();
    const [countRows] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS cnt
       FROM operations_stockmovement sm
       INNER JOIN operations_product p ON p.id = sm.product_id
       WHERE p.organization_id = ? AND sm.location_id IN (?)`,
      [organization.id, locIds]
    );
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT sm.*
       FROM operations_stockmovement sm
       INNER JOIN operations_product p ON p.id = sm.product_id
       WHERE p.organization_id = ? AND sm.location_id IN (?)
       ORDER BY sm.created_at DESC, sm.id DESC
       LIMIT ? OFFSET ?`,
      [organization.id, locIds, DEFAULT_PAGE_SIZE, offset]
    );
    res.json(paginate(req, Number(countRows[0].cnt), page, rows.map(serializeStockMovement)));
  } catch (err) {
    next(err);
  }
});

operationsRouter.get("/movements/:id", async (req, res, next) => {
  try {
    const { organization } = await resolveOrgAndMembership(req);
    const id = parseIdParam(req.params.id);
    const locs = await accessibleLocations(req.user!.id, organization.id);
    if (locs.length === 0) throw new NotFound();
    const locIds = locs.map((l) => l.id);
    const [rows] = await getPool().query<RowDataPacket[]>(
      `SELECT sm.*
       FROM operations_stockmovement sm
       INNER JOIN operations_product p ON p.id = sm.product_id
       WHERE sm.id = ? AND p.organization_id = ? AND sm.location_id IN (?)
       LIMIT 1`,
      [id, organization.id, locIds]
    );
    if (rows.length === 0) throw new NotFound();
    res.json(serializeStockMovement(rows[0]));
  } catch (err) {
    next(err);
  }
});

// ==================== Sales ====================

const saleCreateSchema = z.object({
  location: z.unknown(),
  reference: z.string({ required_error: "This field is required." }).trim().min(1).max(64),
  lines: z
    .array(
      z.object({
        product: z.unknown(),
        quantity: z.unknown(),
        unit_price: z.unknown(),
      }),
      { required_error: "This field is required." }
    )
    .min(1, "This list may not be empty."),
});

operationsRouter.get("/sales", async (req, res, next) => {
  try {
    const { organization } = await resolveOrgAndMembership(req, {
      missingHeaderMessage: "X-Organization-ID is required.",
    });
    const locs = await accessibleLocations(req.user!.id, organization.id);
    const page = getPageNumber(req);
    if (locs.length === 0) {
      res.json(paginate(req, 0, page, []));
      return;
    }
    const locIds = locs.map((l) => l.id);
    const offset = (page - 1) * DEFAULT_PAGE_SIZE;
    const pool = getPool();
    const [countRows] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS cnt FROM operations_sale WHERE organization_id = ? AND location_id IN (?)`,
      [organization.id, locIds]
    );
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT * FROM operations_sale WHERE organization_id = ? AND location_id IN (?)
       ORDER BY id ASC LIMIT ? OFFSET ?`,
      [organization.id, locIds, DEFAULT_PAGE_SIZE, offset]
    );
    res.json(paginate(req, Number(countRows[0].cnt), page, await serializeSales(pool, rows)));
  } catch (err) {
    next(err);
  }
});

operationsRouter.post("/sales", async (req, res, next) => {
  try {
    const { organization, membership } = await resolveOrgAndMembership(req, {
      missingHeaderMessage: "X-Organization-ID is required.",
    });
    const parsed = saleCreateSchema.parse(req.body);
    const locationId = parsePositiveInt(parsed.location, "location");

    const parsedLines = parsed.lines.map((l) => ({
      productId: parsePositiveInt(l.product, "product"),
      quantity: validateDecimalBounds(l.quantity, {
        maxDigits: 16,
        decimalPlaces: 3,
        minValue: 0.001,
        fieldName: "quantity",
      }),
      unitPrice: validateDecimalBounds(l.unit_price, {
        maxDigits: 16,
        decimalPlaces: 2,
        minValue: 0,
        fieldName: "unit_price",
      }),
    }));

    const pool = getPool();
    const [locRows] = await pool.query<RowDataPacket[]>(
      `SELECT id, organization_id FROM operations_location WHERE id = ? LIMIT 1`,
      [locationId]
    );
    if (locRows.length === 0 || Number(locRows[0].organization_id) !== organization.id) {
      throw new ValidationError({ location: ["Must belong to the active organization."] });
    }

    const seen = new Set<number>();
    for (const line of parsedLines) {
      const [prodRows] = await pool.query<RowDataPacket[]>(
        `SELECT id, organization_id FROM operations_product WHERE id = ? LIMIT 1`,
        [line.productId]
      );
      if (
        prodRows.length === 0 ||
        Number(prodRows[0].organization_id) !== organization.id ||
        seen.has(line.productId)
      ) {
        throw new ValidationError("Sale lines must use unique products in the active organization.");
      }
      seen.add(line.productId);
    }

    if (!CREATE_SALE_ROLES.has(membership.role)) {
      throw new PermissionDenied("Your role cannot create sales.");
    }
    const locs = await accessibleLocations(req.user!.id, organization.id);
    if (!locs.some((l) => l.id === locationId)) {
      throw new PermissionDenied("You cannot create sales at this branch.");
    }

    const created = await withTransaction(async (conn) => {
      let saleId: number;
      try {
        const [saleRes] = await conn.query<ResultSetHeader>(
          `INSERT INTO operations_sale (organization_id, location_id, reference, status, created_by_id)
           VALUES (?, ?, ?, ?, ?)`,
          [organization.id, locationId, parsed.reference, SALE_STATUS.DRAFT, req.user!.id]
        );
        saleId = Number(saleRes.insertId);
      } catch (err) {
        if (isDuplicateEntryError(err)) {
          throw new ValidationError({ reference: ["Reference already exists."] });
        }
        throw err;
      }

      for (const line of parsedLines) {
        await conn.query(
          `INSERT INTO operations_saleline (sale_id, product_id, quantity, unit_price)
           VALUES (?, ?, ?, ?)`,
          [saleId, line.productId, line.quantity.toFixed(3), line.unitPrice.toFixed(2)]
        );
      }

      const [saleRows] = await conn.query<RowDataPacket[]>(
        `SELECT created_at, status FROM operations_sale WHERE id = ? LIMIT 1`,
        [saleId]
      );
      return {
        id: saleId,
        location: locationId,
        reference: parsed.reference,
        lines: parsedLines.map((l) => ({
          product: l.productId,
          quantity: formatDecimal3(l.quantity),
          unit_price: formatDecimal2(l.unitPrice),
        })),
        status: String(saleRows[0].status),
        created_at: toIsoTimestamp(saleRows[0].created_at),
      };
    });

    res.status(201).json(created);
  } catch (err) {
    next(err);
  }
});

operationsRouter.get("/sales/:id", async (req, res, next) => {
  try {
    const { organization } = await resolveOrgAndMembership(req, {
      missingHeaderMessage: "X-Organization-ID is required.",
    });
    const id = parseIdParam(req.params.id);
    const locs = await accessibleLocations(req.user!.id, organization.id);
    const sale = await fetchSaleById(getPool(), id, organization.id);
    if (!sale || !locs.some((l) => l.id === sale.location)) throw new NotFound();
    res.json(sale);
  } catch (err) {
    next(err);
  }
});

operationsRouter.all("/sales/:id", (req, _res, next) => {
  next(new MethodNotAllowed(req.method));
});

operationsRouter.post("/sales/:id/complete", async (req, res, next) => {
  try {
    const { organization } = await resolveOrgAndMembership(req, {
      missingHeaderMessage: "X-Organization-ID is required.",
    });
    const id = parseIdParam(req.params.id);
    const locs = await accessibleLocations(req.user!.id, organization.id);
    const existing = await fetchSaleById(getPool(), id, organization.id);
    if (!existing || !locs.some((l) => l.id === existing.location)) throw new NotFound();

    await completeSale({ saleId: id, organizationId: organization.id, userId: req.user!.id });
    const updated = await fetchSaleById(getPool(), id, organization.id);
    res.status(200).json(updated);
  } catch (err) {
    next(err);
  }
});

// ==================== Purchase Orders ====================

const poCreateSchema = z.object({
  reference: z.string({ required_error: "This field is required." }).trim().min(1).max(64),
  supplier: z.unknown(),
  destination: z.unknown(),
  lines: z
    .array(
      z.object({
        product: z.unknown(),
        ordered_quantity: z.unknown(),
        unit_cost: z.unknown(),
      }),
      { required_error: "This field is required." }
    )
    .min(1, "This list may not be empty."),
});

const poReceiveSchema = z.object({
  idempotency_key: z.string({ required_error: "This field is required." }).min(1).max(100),
  lines: z.array(z.record(z.unknown()), { required_error: "This field is required." }).min(1),
});

operationsRouter.get("/purchase-orders", async (req, res, next) => {
  try {
    const { organization } = await resolveOrgAndMembership(req, {
      missingHeaderMessage: "X-Organization-ID is required.",
    });
    const locs = await accessibleLocations(req.user!.id, organization.id);
    const page = getPageNumber(req);
    if (locs.length === 0) {
      res.json(paginate(req, 0, page, []));
      return;
    }
    const locIds = locs.map((l) => l.id);
    const offset = (page - 1) * DEFAULT_PAGE_SIZE;
    const pool = getPool();
    const [countRows] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS cnt FROM operations_purchaseorder
       WHERE organization_id = ? AND destination_id IN (?)`,
      [organization.id, locIds]
    );
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT po.*, s.name AS supplier_name, l.name AS destination_name
       FROM operations_purchaseorder po
       INNER JOIN operations_supplier s ON s.id = po.supplier_id
       INNER JOIN operations_location l ON l.id = po.destination_id
       WHERE po.organization_id = ? AND po.destination_id IN (?)
       ORDER BY po.id ASC LIMIT ? OFFSET ?`,
      [organization.id, locIds, DEFAULT_PAGE_SIZE, offset]
    );
    res.json(
      paginate(req, Number(countRows[0].cnt), page, await serializePurchaseOrders(pool, rows))
    );
  } catch (err) {
    next(err);
  }
});

operationsRouter.post("/purchase-orders", async (req, res, next) => {
  try {
    const { organization, membership } = await resolveOrgAndMembership(req, {
      missingHeaderMessage: "X-Organization-ID is required.",
    });
    const parsed = poCreateSchema.parse(req.body);
    const supplierId = parsePositiveInt(parsed.supplier, "supplier");
    const destinationId = parsePositiveInt(parsed.destination, "destination");

    const parsedLines = parsed.lines.map((l) => ({
      productId: parsePositiveInt(l.product, "product"),
      orderedQuantity: validateDecimalBounds(l.ordered_quantity, {
        maxDigits: 16,
        decimalPlaces: 3,
        minValue: 0.001,
        fieldName: "ordered_quantity",
      }),
      unitCost: validateDecimalBounds(l.unit_cost, {
        maxDigits: 16,
        decimalPlaces: 2,
        minValue: 0,
        fieldName: "unit_cost",
      }),
    }));

    const pool = getPool();
    const [supRows] = await pool.query<RowDataPacket[]>(
      `SELECT id, organization_id FROM operations_supplier WHERE id = ? LIMIT 1`,
      [supplierId]
    );
    const [locRows] = await pool.query<RowDataPacket[]>(
      `SELECT id, organization_id FROM operations_location WHERE id = ? LIMIT 1`,
      [destinationId]
    );
    if (
      supRows.length === 0 ||
      locRows.length === 0 ||
      Number(supRows[0].organization_id) !== organization.id ||
      Number(locRows[0].organization_id) !== organization.id
    ) {
      throw new ValidationError("Supplier and destination must belong to the active organization.");
    }

    const [dupRef] = await pool.query<RowDataPacket[]>(
      `SELECT id FROM operations_purchaseorder WHERE organization_id = ? AND reference = ? LIMIT 1`,
      [organization.id, parsed.reference]
    );
    if (dupRef.length > 0) {
      throw new ValidationError({ reference: ["Reference already exists."] });
    }

    const seen = new Set<number>();
    for (const line of parsedLines) {
      const [prodRows] = await pool.query<RowDataPacket[]>(
        `SELECT id, organization_id FROM operations_product WHERE id = ? LIMIT 1`,
        [line.productId]
      );
      if (
        prodRows.length === 0 ||
        Number(prodRows[0].organization_id) !== organization.id ||
        seen.has(line.productId)
      ) {
        throw new ValidationError(
          "Purchase-order lines must use unique products in this organization."
        );
      }
      seen.add(line.productId);
    }

    if (!CREATE_OPS_ROLES.has(membership.role)) {
      throw new PermissionDenied("Your role cannot create purchase orders.");
    }
    const locs = await accessibleLocations(req.user!.id, organization.id);
    if (!locs.some((l) => l.id === destinationId)) {
      throw new PermissionDenied("You cannot create purchase orders for this branch.");
    }

    const created = await withTransaction(async (conn) => {
      const [poRes] = await conn.query<ResultSetHeader>(
        `INSERT INTO operations_purchaseorder
           (organization_id, supplier_id, destination_id, reference, status, created_by_id)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [organization.id, supplierId, destinationId, parsed.reference, PO_STATUS.DRAFT, req.user!.id]
      );
      const poId = Number(poRes.insertId);
      for (const line of parsedLines) {
        await conn.query(
          `INSERT INTO operations_purchaseorderline
             (purchase_order_id, product_id, ordered_quantity, received_quantity, unit_cost)
           VALUES (?, ?, ?, '0.000', ?)`,
          [poId, line.productId, line.orderedQuantity.toFixed(3), line.unitCost.toFixed(2)]
        );
      }
      await recordAuditEvent(conn, {
        organizationId: organization.id,
        actorId: req.user!.id,
        action: "purchase_order.created",
        objectType: "PurchaseOrder",
        objectId: poId,
        metadata: { reference: parsed.reference },
      });
      const [poRows] = await conn.query<RowDataPacket[]>(
        `SELECT status, created_at FROM operations_purchaseorder WHERE id = ? LIMIT 1`,
        [poId]
      );
      return {
        id: poId,
        reference: parsed.reference,
        supplier: supplierId,
        destination: destinationId,
        lines: parsedLines.map((l) => ({
          product: l.productId,
          ordered_quantity: formatDecimal3(l.orderedQuantity),
          unit_cost: formatDecimal2(l.unitCost),
        })),
        status: String(poRows[0].status),
        created_at: toIsoTimestamp(poRows[0].created_at),
      };
    });

    res.status(201).json(created);
  } catch (err) {
    next(err);
  }
});

operationsRouter.get("/purchase-orders/:id", async (req, res, next) => {
  try {
    const { organization } = await resolveOrgAndMembership(req, {
      missingHeaderMessage: "X-Organization-ID is required.",
    });
    const id = parseIdParam(req.params.id);
    const locs = await accessibleLocations(req.user!.id, organization.id);
    const order = await fetchPurchaseOrderById(getPool(), id, organization.id);
    if (!order || !locs.some((l) => l.id === order.destination)) throw new NotFound();
    res.json(order);
  } catch (err) {
    next(err);
  }
});

operationsRouter.post("/purchase-orders/:id/approve", async (req, res, next) => {
  try {
    const { organization } = await resolveOrgAndMembership(req, {
      missingHeaderMessage: "X-Organization-ID is required.",
    });
    const id = parseIdParam(req.params.id);
    const locs = await accessibleLocations(req.user!.id, organization.id);
    const existing = await fetchPurchaseOrderById(getPool(), id, organization.id);
    if (!existing || !locs.some((l) => l.id === existing.destination)) throw new NotFound();

    await approvePurchaseOrder({
      purchaseOrderId: id,
      organizationId: organization.id,
      userId: req.user!.id,
    });
    res.json(await fetchPurchaseOrderById(getPool(), id, organization.id));
  } catch (err) {
    next(err);
  }
});

operationsRouter.post("/purchase-orders/:id/receive", async (req, res, next) => {
  try {
    const { organization } = await resolveOrgAndMembership(req, {
      missingHeaderMessage: "X-Organization-ID is required.",
    });
    const id = parseIdParam(req.params.id);
    const locs = await accessibleLocations(req.user!.id, organization.id);
    const existing = await fetchPurchaseOrderById(getPool(), id, organization.id);
    if (!existing || !locs.some((l) => l.id === existing.destination)) throw new NotFound();

    const parsed = poReceiveSchema.parse(req.body);
    const receivedLines = new Map<number, Decimal>();
    for (const item of parsed.lines) {
      const keys = Object.keys(item).sort();
      if (keys.length !== 2 || keys[0] !== "purchase_order_line" || keys[1] !== "quantity") {
        throw new ValidationError({
          lines: ["Each line requires purchase_order_line and quantity."],
        });
      }
      const lineId = parsePositiveInt(item.purchase_order_line, "purchase_order_line");
      if (receivedLines.has(lineId)) {
        throw new ValidationError({
          lines: ["A purchase-order line may only appear once per receipt."],
        });
      }
      const qty = validateDecimalBounds(item.quantity, {
        maxDigits: 16,
        decimalPlaces: 3,
        minValue: 0.001,
        fieldName: String(lineId),
      });
      receivedLines.set(lineId, qty);
    }

    const receiptId = await receivePurchaseOrder({
      purchaseOrderId: id,
      organizationId: organization.id,
      receivedLines,
      userId: req.user!.id,
      idempotencyKey: parsed.idempotency_key,
    });
    res.status(201).json(await fetchPurchaseReceiptById(getPool(), receiptId));
  } catch (err) {
    next(err);
  }
});

operationsRouter.post("/purchase-orders/:id/cancel", async (req, res, next) => {
  try {
    const { organization } = await resolveOrgAndMembership(req, {
      missingHeaderMessage: "X-Organization-ID is required.",
    });
    const id = parseIdParam(req.params.id);
    const locs = await accessibleLocations(req.user!.id, organization.id);
    const existing = await fetchPurchaseOrderById(getPool(), id, organization.id);
    if (!existing || !locs.some((l) => l.id === existing.destination)) throw new NotFound();

    await cancelPurchaseOrder({
      purchaseOrderId: id,
      organizationId: organization.id,
      userId: req.user!.id,
    });
    res.json(await fetchPurchaseOrderById(getPool(), id, organization.id));
  } catch (err) {
    next(err);
  }
});

// ==================== Purchase Receipts (Read-Only) ====================

operationsRouter.get("/purchase-receipts", async (req, res, next) => {
  try {
    const { organization } = await resolveOrgAndMembership(req);
    const locs = await accessibleLocations(req.user!.id, organization.id);
    const page = getPageNumber(req);
    if (locs.length === 0) {
      res.json(paginate(req, 0, page, []));
      return;
    }
    const locIds = locs.map((l) => l.id);
    const offset = (page - 1) * DEFAULT_PAGE_SIZE;
    const pool = getPool();
    const [countRows] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS cnt
       FROM operations_purchasereceipt pr
       INNER JOIN operations_purchaseorder po ON po.id = pr.purchase_order_id
       WHERE po.organization_id = ? AND po.destination_id IN (?)`,
      [organization.id, locIds]
    );
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT pr.*
       FROM operations_purchasereceipt pr
       INNER JOIN operations_purchaseorder po ON po.id = pr.purchase_order_id
       WHERE po.organization_id = ? AND po.destination_id IN (?)
       ORDER BY pr.received_at DESC, pr.id DESC
       LIMIT ? OFFSET ?`,
      [organization.id, locIds, DEFAULT_PAGE_SIZE, offset]
    );
    res.json(
      paginate(req, Number(countRows[0].cnt), page, await serializePurchaseReceipts(pool, rows))
    );
  } catch (err) {
    next(err);
  }
});

operationsRouter.get("/purchase-receipts/:id", async (req, res, next) => {
  try {
    const { organization } = await resolveOrgAndMembership(req);
    const id = parseIdParam(req.params.id);
    const locs = await accessibleLocations(req.user!.id, organization.id);
    if (locs.length === 0) throw new NotFound();
    const locIds = locs.map((l) => l.id);
    const pool = getPool();
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT pr.*
       FROM operations_purchasereceipt pr
       INNER JOIN operations_purchaseorder po ON po.id = pr.purchase_order_id
       WHERE pr.id = ? AND po.organization_id = ? AND po.destination_id IN (?)
       LIMIT 1`,
      [id, organization.id, locIds]
    );
    if (rows.length === 0) throw new NotFound();
    const serialized = await serializePurchaseReceipts(pool, rows);
    res.json(serialized[0]);
  } catch (err) {
    next(err);
  }
});

// ==================== Transfers ====================

const transferCreateSchema = z.object({
  reference: z.string({ required_error: "This field is required." }).trim().min(1).max(64),
  source: z.unknown(),
  destination: z.unknown(),
  lines: z
    .array(
      z.object({
        product: z.unknown(),
        quantity: z.unknown(),
      }),
      { required_error: "This field is required." }
    )
    .min(1, "This list may not be empty."),
});

const transferReceiveSchema = z.object({
  lines: z.array(z.record(z.unknown()), { required_error: "This field is required." }).min(1),
});

operationsRouter.get("/transfers", async (req, res, next) => {
  try {
    const { organization } = await resolveOrgAndMembership(req, {
      missingHeaderMessage: "X-Organization-ID is required.",
    });
    const locs = await accessibleLocations(req.user!.id, organization.id);
    const page = getPageNumber(req);
    if (locs.length === 0) {
      res.json(paginate(req, 0, page, []));
      return;
    }
    const locIds = locs.map((l) => l.id);
    const offset = (page - 1) * DEFAULT_PAGE_SIZE;
    const pool = getPool();
    const [countRows] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS cnt FROM operations_stocktransfer
       WHERE organization_id = ? AND (source_id IN (?) OR destination_id IN (?))`,
      [organization.id, locIds, locIds]
    );
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT t.*, src.name AS source_name, dst.name AS destination_name
       FROM operations_stocktransfer t
       INNER JOIN operations_location src ON src.id = t.source_id
       INNER JOIN operations_location dst ON dst.id = t.destination_id
       WHERE t.organization_id = ? AND (t.source_id IN (?) OR t.destination_id IN (?))
       ORDER BY t.id ASC LIMIT ? OFFSET ?`,
      [organization.id, locIds, locIds, DEFAULT_PAGE_SIZE, offset]
    );
    res.json(paginate(req, Number(countRows[0].cnt), page, await serializeTransfers(pool, rows)));
  } catch (err) {
    next(err);
  }
});

operationsRouter.post("/transfers", async (req, res, next) => {
  try {
    const { organization, membership } = await resolveOrgAndMembership(req, {
      missingHeaderMessage: "X-Organization-ID is required.",
    });
    const parsed = transferCreateSchema.parse(req.body);
    const sourceId = parsePositiveInt(parsed.source, "source");
    const destinationId = parsePositiveInt(parsed.destination, "destination");

    const parsedLines = parsed.lines.map((l) => ({
      productId: parsePositiveInt(l.product, "product"),
      quantity: validateDecimalBounds(l.quantity, {
        maxDigits: 16,
        decimalPlaces: 3,
        minValue: 0.001,
        fieldName: "quantity",
      }),
    }));

    const pool = getPool();
    const [srcRows] = await pool.query<RowDataPacket[]>(
      `SELECT id, organization_id FROM operations_location WHERE id = ? LIMIT 1`,
      [sourceId]
    );
    const [dstRows] = await pool.query<RowDataPacket[]>(
      `SELECT id, organization_id FROM operations_location WHERE id = ? LIMIT 1`,
      [destinationId]
    );
    if (
      srcRows.length === 0 ||
      dstRows.length === 0 ||
      Number(srcRows[0].organization_id) !== organization.id ||
      Number(dstRows[0].organization_id) !== organization.id
    ) {
      throw new ValidationError("Both branches must belong to the active organization.");
    }
    if (sourceId === destinationId) {
      throw new ValidationError("Source and destination branches must differ.");
    }

    const [dupRef] = await pool.query<RowDataPacket[]>(
      `SELECT id FROM operations_stocktransfer WHERE organization_id = ? AND reference = ? LIMIT 1`,
      [organization.id, parsed.reference]
    );
    if (dupRef.length > 0) {
      throw new ValidationError({ reference: ["Reference already exists."] });
    }

    const seen = new Set<number>();
    for (const line of parsedLines) {
      const [prodRows] = await pool.query<RowDataPacket[]>(
        `SELECT id, organization_id FROM operations_product WHERE id = ? LIMIT 1`,
        [line.productId]
      );
      if (
        prodRows.length === 0 ||
        Number(prodRows[0].organization_id) !== organization.id ||
        seen.has(line.productId)
      ) {
        throw new ValidationError("Transfer lines must use unique products in this organization.");
      }
      seen.add(line.productId);
    }

    if (!CREATE_OPS_ROLES.has(membership.role)) {
      throw new PermissionDenied("Your role cannot request transfers.");
    }
    const locs = await accessibleLocations(req.user!.id, organization.id);
    if (!locs.some((l) => l.id === sourceId)) {
      throw new PermissionDenied("You cannot request transfers from this branch.");
    }

    const created = await withTransaction(async (conn) => {
      const [trRes] = await conn.query<ResultSetHeader>(
        `INSERT INTO operations_stocktransfer
           (organization_id, reference, source_id, destination_id, status, requested_by_id)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [
          organization.id,
          parsed.reference,
          sourceId,
          destinationId,
          TRANSFER_STATUS.PENDING,
          req.user!.id,
        ]
      );
      const transferId = Number(trRes.insertId);
      for (const line of parsedLines) {
        await conn.query(
          `INSERT INTO operations_stocktransferline
             (transfer_id, product_id, quantity, discrepancy_reason)
           VALUES (?, ?, ?, '')`,
          [transferId, line.productId, line.quantity.toFixed(3)]
        );
      }
      await recordAuditEvent(conn, {
        organizationId: organization.id,
        actorId: req.user!.id,
        action: "transfer.requested",
        objectType: "StockTransfer",
        objectId: transferId,
        metadata: { reference: parsed.reference },
      });
      const [trRows] = await conn.query<RowDataPacket[]>(
        `SELECT status, created_at FROM operations_stocktransfer WHERE id = ? LIMIT 1`,
        [transferId]
      );
      return {
        id: transferId,
        reference: parsed.reference,
        source: sourceId,
        destination: destinationId,
        lines: parsedLines.map((l) => ({
          product: l.productId,
          quantity: formatDecimal3(l.quantity),
        })),
        status: String(trRows[0].status),
        created_at: toIsoTimestamp(trRows[0].created_at),
      };
    });

    res.status(201).json(created);
  } catch (err) {
    next(err);
  }
});

async function getAccessibleTransfer(req: Request, transferId: number, organizationId: number) {
  const locs = await accessibleLocations(req.user!.id, organizationId);
  const transfer = await fetchTransferById(getPool(), transferId, organizationId);
  if (
    !transfer ||
    (!locs.some((l) => l.id === transfer.source) &&
      !locs.some((l) => l.id === transfer.destination))
  ) {
    throw new NotFound();
  }
  return transfer;
}

operationsRouter.get("/transfers/:id", async (req, res, next) => {
  try {
    const { organization } = await resolveOrgAndMembership(req, {
      missingHeaderMessage: "X-Organization-ID is required.",
    });
    const id = parseIdParam(req.params.id);
    res.json(await getAccessibleTransfer(req, id, organization.id));
  } catch (err) {
    next(err);
  }
});

operationsRouter.post("/transfers/:id/approve", async (req, res, next) => {
  try {
    const { organization } = await resolveOrgAndMembership(req, {
      missingHeaderMessage: "X-Organization-ID is required.",
    });
    const id = parseIdParam(req.params.id);
    await getAccessibleTransfer(req, id, organization.id);
    await approveTransfer({ transferId: id, organizationId: organization.id, userId: req.user!.id });
    res.json(await fetchTransferById(getPool(), id, organization.id));
  } catch (err) {
    next(err);
  }
});

operationsRouter.post("/transfers/:id/reject", async (req, res, next) => {
  try {
    const { organization } = await resolveOrgAndMembership(req, {
      missingHeaderMessage: "X-Organization-ID is required.",
    });
    const id = parseIdParam(req.params.id);
    await getAccessibleTransfer(req, id, organization.id);
    const reason = String(req.body?.reason ?? "").trim();
    await rejectTransfer({
      transferId: id,
      organizationId: organization.id,
      userId: req.user!.id,
      reason,
    });
    res.json(await fetchTransferById(getPool(), id, organization.id));
  } catch (err) {
    next(err);
  }
});

operationsRouter.post("/transfers/:id/cancel", async (req, res, next) => {
  try {
    const { organization } = await resolveOrgAndMembership(req, {
      missingHeaderMessage: "X-Organization-ID is required.",
    });
    const id = parseIdParam(req.params.id);
    await getAccessibleTransfer(req, id, organization.id);
    await cancelTransfer({ transferId: id, organizationId: organization.id, userId: req.user!.id });
    res.json(await fetchTransferById(getPool(), id, organization.id));
  } catch (err) {
    next(err);
  }
});

operationsRouter.post("/transfers/:id/dispatch", async (req, res, next) => {
  try {
    const { organization } = await resolveOrgAndMembership(req, {
      missingHeaderMessage: "X-Organization-ID is required.",
    });
    const id = parseIdParam(req.params.id);
    await getAccessibleTransfer(req, id, organization.id);
    await dispatchTransfer({
      transferId: id,
      organizationId: organization.id,
      userId: req.user!.id,
    });
    res.json(await fetchTransferById(getPool(), id, organization.id));
  } catch (err) {
    next(err);
  }
});

operationsRouter.post("/transfers/:id/receive", async (req, res, next) => {
  try {
    const { organization } = await resolveOrgAndMembership(req, {
      missingHeaderMessage: "X-Organization-ID is required.",
    });
    const id = parseIdParam(req.params.id);
    await getAccessibleTransfer(req, id, organization.id);

    const parsed = transferReceiveSchema.parse(req.body);
    const receivedQuantities = new Map<number, Decimal>();
    const discrepancyReasons = new Map<number, string>();

    for (const item of parsed.lines) {
      const keys = Object.keys(item);
      const allowedKeys = new Set(["transfer_line", "received_quantity", "discrepancy_reason"]);
      if (
        !("transfer_line" in item) ||
        !("received_quantity" in item) ||
        keys.some((k) => !allowedKeys.has(k))
      ) {
        throw new ValidationError({
          lines: ["Each line requires transfer_line, received_quantity and optional discrepancy_reason."],
        });
      }
      const lineId = parsePositiveInt(item.transfer_line, "transfer_line");
      if (receivedQuantities.has(lineId)) {
        throw new ValidationError({ lines: ["A transfer line may only appear once."] });
      }
      const qty = validateDecimalBounds(item.received_quantity, {
        maxDigits: 16,
        decimalPlaces: 3,
        minValue: 0,
        fieldName: "received_quantity",
      });
      receivedQuantities.set(lineId, qty);
      discrepancyReasons.set(lineId, String(item.discrepancy_reason ?? ""));
    }

    await receiveTransfer({
      transferId: id,
      organizationId: organization.id,
      receivedQuantities,
      discrepancyReasons,
      userId: req.user!.id,
    });
    res.json(await fetchTransferById(getPool(), id, organization.id));
  } catch (err) {
    next(err);
  }
});

// ==================== Stock Adjustments ====================

const adjustmentCreateSchema = z.object({
  reference: z.string({ required_error: "This field is required." }).trim().min(1).max(64),
  location: z.unknown(),
  reason: z.string({ required_error: "This field is required." }).min(1),
  lines: z
    .array(
      z.object({
        product: z.unknown(),
        quantity_delta: z.unknown(),
      }),
      { required_error: "This field is required." }
    )
    .min(1, "This list may not be empty."),
});

operationsRouter.get("/adjustments", async (req, res, next) => {
  try {
    const { organization } = await resolveOrgAndMembership(req, {
      missingHeaderMessage: "X-Organization-ID is required.",
    });
    const locs = await accessibleLocations(req.user!.id, organization.id);
    const page = getPageNumber(req);
    if (locs.length === 0) {
      res.json(paginate(req, 0, page, []));
      return;
    }
    const locIds = locs.map((l) => l.id);
    const offset = (page - 1) * DEFAULT_PAGE_SIZE;
    const pool = getPool();
    const [countRows] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS cnt FROM operations_stockadjustment
       WHERE organization_id = ? AND location_id IN (?)`,
      [organization.id, locIds]
    );
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT * FROM operations_stockadjustment
       WHERE organization_id = ? AND location_id IN (?)
       ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
      [organization.id, locIds, DEFAULT_PAGE_SIZE, offset]
    );
    res.json(paginate(req, Number(countRows[0].cnt), page, await serializeAdjustments(pool, rows)));
  } catch (err) {
    next(err);
  }
});

operationsRouter.post("/adjustments", async (req, res, next) => {
  try {
    const { organization, membership } = await resolveOrgAndMembership(req, {
      missingHeaderMessage: "X-Organization-ID is required.",
    });
    const parsed = adjustmentCreateSchema.parse(req.body);
    const locationId = parsePositiveInt(parsed.location, "location");

    const parsedLines = parsed.lines.map((l) => ({
      productId: parsePositiveInt(l.product, "product"),
      quantityDelta: validateDecimalBounds(l.quantity_delta, {
        maxDigits: 16,
        decimalPlaces: 3,
        fieldName: "quantity_delta",
      }),
    }));

    const pool = getPool();
    const [locRows] = await pool.query<RowDataPacket[]>(
      `SELECT id, organization_id FROM operations_location WHERE id = ? LIMIT 1`,
      [locationId]
    );
    if (locRows.length === 0 || Number(locRows[0].organization_id) !== organization.id) {
      throw new ValidationError({ location: ["Must belong to the active organization."] });
    }
    const [dupRef] = await pool.query<RowDataPacket[]>(
      `SELECT id FROM operations_stockadjustment WHERE organization_id = ? AND reference = ? LIMIT 1`,
      [organization.id, parsed.reference]
    );
    if (dupRef.length > 0) {
      throw new ValidationError({ reference: ["Reference already exists."] });
    }

    const seen = new Set<number>();
    for (const line of parsedLines) {
      const [prodRows] = await pool.query<RowDataPacket[]>(
        `SELECT id, organization_id FROM operations_product WHERE id = ? LIMIT 1`,
        [line.productId]
      );
      if (
        prodRows.length === 0 ||
        Number(prodRows[0].organization_id) !== organization.id ||
        seen.has(line.productId) ||
        line.quantityDelta.isZero()
      ) {
        throw new ValidationError(
          "Adjustment lines need unique organization products and non-zero deltas."
        );
      }
      seen.add(line.productId);
    }

    if (!CREATE_OPS_ROLES.has(membership.role)) {
      throw new PermissionDenied("Your role cannot request stock adjustments.");
    }
    const locs = await accessibleLocations(req.user!.id, organization.id);
    if (!locs.some((l) => l.id === locationId)) {
      throw new PermissionDenied("You cannot request adjustments for this branch.");
    }

    const created = await withTransaction(async (conn) => {
      const [adjRes] = await conn.query<ResultSetHeader>(
        `INSERT INTO operations_stockadjustment
           (organization_id, location_id, reference, reason, status, requested_by_id, review_note)
         VALUES (?, ?, ?, ?, ?, ?, '')`,
        [
          organization.id,
          locationId,
          parsed.reference,
          parsed.reason,
          ADJUSTMENT_STATUS.PENDING,
          req.user!.id,
        ]
      );
      const adjId = Number(adjRes.insertId);
      for (const line of parsedLines) {
        await conn.query(
          `INSERT INTO operations_stockadjustmentline (adjustment_id, product_id, quantity_delta)
           VALUES (?, ?, ?)`,
          [adjId, line.productId, line.quantityDelta.toFixed(3)]
        );
      }
      await recordAuditEvent(conn, {
        organizationId: organization.id,
        actorId: req.user!.id,
        action: "stock_adjustment.requested",
        objectType: "StockAdjustment",
        objectId: adjId,
        metadata: { reference: parsed.reference },
      });
      const [adjRows] = await conn.query<RowDataPacket[]>(
        `SELECT status, created_at FROM operations_stockadjustment WHERE id = ? LIMIT 1`,
        [adjId]
      );
      return {
        id: adjId,
        reference: parsed.reference,
        location: locationId,
        reason: parsed.reason,
        lines: parsedLines.map((l) => ({
          product: l.productId,
          quantity_delta: formatDecimal3(l.quantityDelta),
        })),
        status: String(adjRows[0].status),
        created_at: toIsoTimestamp(adjRows[0].created_at),
      };
    });

    res.status(201).json(created);
  } catch (err) {
    next(err);
  }
});

operationsRouter.get("/adjustments/:id", async (req, res, next) => {
  try {
    const { organization } = await resolveOrgAndMembership(req, {
      missingHeaderMessage: "X-Organization-ID is required.",
    });
    const id = parseIdParam(req.params.id);
    const locs = await accessibleLocations(req.user!.id, organization.id);
    const adj = await fetchAdjustmentById(getPool(), id, organization.id);
    if (!adj || !locs.some((l) => l.id === adj.location)) throw new NotFound();
    res.json(adj);
  } catch (err) {
    next(err);
  }
});

operationsRouter.post("/adjustments/:id/approve", async (req, res, next) => {
  try {
    const { organization } = await resolveOrgAndMembership(req, {
      missingHeaderMessage: "X-Organization-ID is required.",
    });
    const id = parseIdParam(req.params.id);
    const locs = await accessibleLocations(req.user!.id, organization.id);
    const adj = await fetchAdjustmentById(getPool(), id, organization.id);
    if (!adj || !locs.some((l) => l.id === adj.location)) throw new NotFound();

    await reviewStockAdjustment({
      adjustmentId: id,
      organizationId: organization.id,
      userId: req.user!.id,
      approve: true,
      reviewNote: String(req.body?.review_note ?? ""),
    });
    res.json(await fetchAdjustmentById(getPool(), id, organization.id));
  } catch (err) {
    next(err);
  }
});

operationsRouter.post("/adjustments/:id/reject", async (req, res, next) => {
  try {
    const { organization } = await resolveOrgAndMembership(req, {
      missingHeaderMessage: "X-Organization-ID is required.",
    });
    const id = parseIdParam(req.params.id);
    const locs = await accessibleLocations(req.user!.id, organization.id);
    const adj = await fetchAdjustmentById(getPool(), id, organization.id);
    if (!adj || !locs.some((l) => l.id === adj.location)) throw new NotFound();

    await reviewStockAdjustment({
      adjustmentId: id,
      organizationId: organization.id,
      userId: req.user!.id,
      approve: false,
      reviewNote: String(req.body?.review_note ?? ""),
    });
    res.json(await fetchAdjustmentById(getPool(), id, organization.id));
  } catch (err) {
    next(err);
  }
});

// ==================== Opening Stock Imports ====================

const openingImportJsonSchema = z.object({
  location: z.unknown(),
  reference: z.string({ required_error: "This field is required." }).min(1).max(64),
  idempotency_key: z.string({ required_error: "This field is required." }).min(1).max(100),
  rows: z
    .array(
      z.object({
        product: z.unknown(),
        quantity: z.unknown(),
      }),
      { required_error: "This field is required." }
    )
    .min(1, "This list may not be empty."),
});

operationsRouter.get("/opening-stock-imports", async (req, res, next) => {
  try {
    const { organization } = await resolveOrgAndMembership(req);
    const locs = await accessibleLocations(req.user!.id, organization.id);
    const page = getPageNumber(req);
    if (locs.length === 0) {
      res.json(paginate(req, 0, page, []));
      return;
    }
    const locIds = locs.map((l) => l.id);
    const offset = (page - 1) * DEFAULT_PAGE_SIZE;
    const pool = getPool();
    const [countRows] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS cnt FROM operations_openingstockimport
       WHERE organization_id = ? AND location_id IN (?)`,
      [organization.id, locIds]
    );
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT * FROM operations_openingstockimport
       WHERE organization_id = ? AND location_id IN (?)
       ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
      [organization.id, locIds, DEFAULT_PAGE_SIZE, offset]
    );
    res.json(
      paginate(req, Number(countRows[0].cnt), page, await serializeOpeningImports(pool, rows))
    );
  } catch (err) {
    next(err);
  }
});

operationsRouter.post(
  "/opening-stock-imports",
  csvUpload.single("file"),
  async (req, res, next) => {
    try {
      const { organization } = await resolveOrgAndMembership(req);
      const pool = getPool();

      let locationId: number;
      let reference: string;
      let idempotencyKey: string;
      let rows: Array<{ productId: number; quantity: Decimal }>;

      if (req.file) {
        const rawLocation = req.body?.location;
        const parsedLocId = Number(rawLocation);
        if (!Number.isInteger(parsedLocId) || parsedLocId < 1) {
          throw new PermissionDenied("Select a valid branch in the active organization.");
        }
        const [locRows] = await pool.query<RowDataPacket[]>(
          `SELECT id FROM operations_location WHERE id = ? AND organization_id = ? LIMIT 1`,
          [parsedLocId, organization.id]
        );
        if (locRows.length === 0) {
          throw new PermissionDenied("Select a valid branch in the active organization.");
        }
        locationId = parsedLocId;

        reference = String(req.body?.reference ?? "").trim();
        idempotencyKey = String(req.body?.idempotency_key ?? "").trim();
        if (!reference || !idempotencyKey) {
          throw new ValidationError("reference and idempotency_key are required.");
        }

        try {
          const text = req.file.buffer.toString("utf8");
          const records = parseCsv(text, {
            bom: true,
            columns: true,
            skip_empty_lines: true,
          }) as Array<Record<string, string>>;

          if (records.length === 0) {
            // Check header line if empty rows
            const headerCheck = parseCsv(text, { bom: true, to_line: 1 }) as string[][];
            const cols = new Set((headerCheck[0] ?? []).map((c) => c.trim()));
            if (!cols.has("sku") || !cols.has("quantity")) {
              throw new Error("CSV must contain sku and quantity columns.");
            }
          } else {
            const cols = new Set(Object.keys(records[0]));
            if (!cols.has("sku") || !cols.has("quantity")) {
              throw new Error("CSV must contain sku and quantity columns.");
            }
          }

          rows = [];
          const seenSkus = new Set<string>();
          for (let i = 0; i < records.length; i++) {
            const lineNumber = i + 2;
            const item = records[i];
            const sku = (item.sku ?? "").trim();
            if (!sku || seenSkus.has(sku)) {
              throw new Error(`Line ${lineNumber}: missing or duplicate SKU.`);
            }
            seenSkus.add(sku);
            const [prodRows] = await pool.query<RowDataPacket[]>(
              `SELECT id FROM operations_product WHERE organization_id = ? AND sku = ? LIMIT 1`,
              [organization.id, sku]
            );
            if (prodRows.length === 0) {
              throw new Error(`Line ${lineNumber}: unknown SKU ${sku}.`);
            }
            let quantity: Decimal;
            try {
              const qStr = String(item.quantity ?? "").trim();
              if (!qStr) throw new Error("empty");
              quantity = new Decimal(qStr);
              if (!quantity.isFinite()) throw new Error("non-finite");
            } catch {
              throw new Error(`Line ${lineNumber}: invalid quantity for ${sku}.`);
            }
            rows.push({ productId: Number(prodRows[0].id), quantity });
          }
        } catch (err) {
          throw new ValidationError({
            file: [err instanceof Error ? err.message : "Invalid CSV file."],
          });
        }
      } else {
        const parsed = openingImportJsonSchema.parse(req.body);
        locationId = parsePositiveInt(parsed.location, "location");
        reference = parsed.reference;
        idempotencyKey = parsed.idempotency_key;
        const seenProd = new Set<number>();
        rows = parsed.rows.map((r) => {
          const productId = parsePositiveInt(r.product, "product");
          if (seenProd.has(productId)) {
            throw new ValidationError({
              rows: ["A product may appear only once in an opening-stock import."],
            });
          }
          seenProd.add(productId);
          const quantity = validateDecimalBounds(r.quantity, {
            maxDigits: 16,
            decimalPlaces: 3,
            minValue: 0.001,
            fieldName: "quantity",
          });
          return { productId, quantity };
        });
      }

      const importId = await importOpeningStock({
        organizationId: organization.id,
        locationId,
        reference,
        idempotencyKey,
        rows,
        userId: req.user!.id,
      });

      const [impRows] = await pool.query<RowDataPacket[]>(
        `SELECT * FROM operations_openingstockimport WHERE id = ? LIMIT 1`,
        [importId]
      );
      const serialized = await serializeOpeningImports(pool, impRows);
      res.status(201).json(serialized[0]);
    } catch (err) {
      next(err);
    }
  }
);

// Helper check to verify membership exists for endpoints expecting active membership
export { membershipFor };
