import { Decimal } from "decimal.js";
import { PoolConnection, RowDataPacket } from "mysql2/promise";
import { QueryExecutor } from "../../middleware/orgScope.js";
import { formatDecimal2, formatDecimal3 } from "../../utils/decimal.js";
import { toBool, toIsoTimestamp } from "../../utils/serialize.js";

export function serializeLocation(r: RowDataPacket) {
  return {
    id: Number(r.id),
    name: String(r.name),
    code: String(r.code),
    address: String(r.address ?? ""),
    is_active: toBool(r.is_active),
  };
}

export function serializeCategory(r: RowDataPacket) {
  return {
    id: Number(r.id),
    name: String(r.name),
    is_active: toBool(r.is_active),
  };
}

export function serializeUnit(r: RowDataPacket) {
  return {
    id: Number(r.id),
    name: String(r.name),
    symbol: String(r.symbol),
  };
}

export function serializeProduct(r: RowDataPacket) {
  return {
    id: Number(r.id),
    sku: String(r.sku),
    name: String(r.name),
    description: String(r.description ?? ""),
    category: Number(r.category_id),
    unit: Number(r.unit_id),
    reorder_level: formatDecimal3(r.reorder_level),
    is_active: toBool(r.is_active),
    created_at: toIsoTimestamp(r.created_at),
  };
}

export function serializeSupplier(r: RowDataPacket) {
  return {
    id: Number(r.id),
    name: String(r.name),
    email: String(r.email ?? ""),
    phone: String(r.phone ?? ""),
    address: String(r.address ?? ""),
    is_active: toBool(r.is_active),
  };
}

export function serializeStockBalance(r: RowDataPacket) {
  return {
    id: Number(r.id),
    product: Number(r.product_id),
    product_name: String(r.product_name),
    sku: String(r.sku),
    location: Number(r.location_id),
    location_name: String(r.location_name),
    quantity: formatDecimal3(r.quantity),
    updated_at: toIsoTimestamp(r.updated_at),
  };
}

export function serializeStockMovement(r: RowDataPacket) {
  return {
    id: Number(r.id),
    product: Number(r.product_id),
    location: Number(r.location_id),
    movement_type: String(r.movement_type),
    quantity_delta: formatDecimal3(r.quantity_delta),
    balance_after: formatDecimal3(r.balance_after),
    reference: String(r.reference ?? ""),
    reason: String(r.reason ?? ""),
    created_by: Number(r.created_by_id),
    created_at: toIsoTimestamp(r.created_at),
  };
}

export async function serializeSales(db: QueryExecutor, rows: RowDataPacket[]) {
  if (rows.length === 0) return [];
  const saleIds = rows.map((r) => Number(r.id));
  const [lineRows] = await db.query<RowDataPacket[]>(
    `SELECT sl.id, sl.sale_id, sl.product_id, p.name AS product_name, p.sku, sl.quantity, sl.unit_price
     FROM operations_saleline sl
     INNER JOIN operations_product p ON p.id = sl.product_id
     WHERE sl.sale_id IN (?)
     ORDER BY sl.id ASC`,
    [saleIds]
  );
  const linesBySale = new Map<number, Array<Record<string, unknown>>>();
  for (const l of lineRows) {
    const sid = Number(l.sale_id);
    if (!linesBySale.has(sid)) linesBySale.set(sid, []);
    linesBySale.get(sid)!.push({
      id: Number(l.id),
      product: Number(l.product_id),
      product_name: String(l.product_name),
      sku: String(l.sku),
      quantity: formatDecimal3(l.quantity),
      unit_price: formatDecimal2(l.unit_price),
    });
  }

  return rows.map((r) => ({
    id: Number(r.id),
    location: Number(r.location_id),
    reference: String(r.reference),
    status: String(r.status),
    created_by: Number(r.created_by_id),
    completed_at: toIsoTimestamp(r.completed_at),
    created_at: toIsoTimestamp(r.created_at),
    lines: linesBySale.get(Number(r.id)) ?? [],
  }));
}

export async function serializePurchaseOrders(db: QueryExecutor, rows: RowDataPacket[]) {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => Number(r.id));
  const [lineRows] = await db.query<RowDataPacket[]>(
    `SELECT pol.id, pol.purchase_order_id, pol.product_id, p.name AS product_name, p.sku,
            pol.ordered_quantity, pol.received_quantity, pol.unit_cost
     FROM operations_purchaseorderline pol
     INNER JOIN operations_product p ON p.id = pol.product_id
     WHERE pol.purchase_order_id IN (?)
     ORDER BY pol.id ASC`,
    [ids]
  );
  const linesByOrder = new Map<number, Array<Record<string, unknown>>>();
  for (const l of lineRows) {
    const oid = Number(l.purchase_order_id);
    if (!linesByOrder.has(oid)) linesByOrder.set(oid, []);
    const ordered = new Decimal(l.ordered_quantity);
    const received = new Decimal(l.received_quantity);
    linesByOrder.get(oid)!.push({
      id: Number(l.id),
      product: Number(l.product_id),
      product_name: String(l.product_name),
      sku: String(l.sku),
      ordered_quantity: formatDecimal3(ordered),
      received_quantity: formatDecimal3(received),
      outstanding_quantity: formatDecimal3(ordered.minus(received)),
      unit_cost: formatDecimal2(l.unit_cost),
    });
  }

  return rows.map((r) => ({
    id: Number(r.id),
    reference: String(r.reference),
    supplier: Number(r.supplier_id),
    supplier_name: String(r.supplier_name),
    destination: Number(r.destination_id),
    destination_name: String(r.destination_name),
    status: String(r.status),
    created_by: Number(r.created_by_id),
    approved_by: r.approved_by_id === null ? null : Number(r.approved_by_id),
    created_at: toIsoTimestamp(r.created_at),
    updated_at: toIsoTimestamp(r.updated_at),
    lines: linesByOrder.get(Number(r.id)) ?? [],
  }));
}

export async function serializePurchaseReceipts(db: QueryExecutor, rows: RowDataPacket[]) {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => Number(r.id));
  const [lineRows] = await db.query<RowDataPacket[]>(
    `SELECT prl.id, prl.receipt_id, prl.purchase_order_line_id,
            pol.product_id, p.name AS product_name,
            prl.quantity, prl.unit_cost
     FROM operations_purchasereceiptline prl
     INNER JOIN operations_purchaseorderline pol ON pol.id = prl.purchase_order_line_id
     INNER JOIN operations_product p ON p.id = pol.product_id
     WHERE prl.receipt_id IN (?)
     ORDER BY prl.id ASC`,
    [ids]
  );
  const linesByReceipt = new Map<number, Array<Record<string, unknown>>>();
  for (const l of lineRows) {
    const rid = Number(l.receipt_id);
    if (!linesByReceipt.has(rid)) linesByReceipt.set(rid, []);
    linesByReceipt.get(rid)!.push({
      id: Number(l.id),
      purchase_order_line: Number(l.purchase_order_line_id),
      product: Number(l.product_id),
      product_name: String(l.product_name),
      quantity: formatDecimal3(l.quantity),
      unit_cost: formatDecimal2(l.unit_cost),
    });
  }

  return rows.map((r) => ({
    id: Number(r.id),
    purchase_order: Number(r.purchase_order_id),
    idempotency_key: String(r.idempotency_key),
    received_by: Number(r.received_by_id),
    received_at: toIsoTimestamp(r.received_at),
    lines: linesByReceipt.get(Number(r.id)) ?? [],
  }));
}

export async function serializeTransfers(db: QueryExecutor, rows: RowDataPacket[]) {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => Number(r.id));
  const [lineRows] = await db.query<RowDataPacket[]>(
    `SELECT tl.id, tl.transfer_id, tl.product_id, p.name AS product_name, p.sku,
            tl.quantity, tl.received_quantity, tl.discrepancy_reason
     FROM operations_stocktransferline tl
     INNER JOIN operations_product p ON p.id = tl.product_id
     WHERE tl.transfer_id IN (?)
     ORDER BY tl.id ASC`,
    [ids]
  );
  const linesByTransfer = new Map<number, Array<Record<string, unknown>>>();
  for (const l of lineRows) {
    const tid = Number(l.transfer_id);
    if (!linesByTransfer.has(tid)) linesByTransfer.set(tid, []);
    linesByTransfer.get(tid)!.push({
      id: Number(l.id),
      product: Number(l.product_id),
      product_name: String(l.product_name),
      sku: String(l.sku),
      quantity: formatDecimal3(l.quantity),
      received_quantity:
        l.received_quantity === null ? null : formatDecimal3(l.received_quantity),
      discrepancy_reason: String(l.discrepancy_reason ?? ""),
    });
  }

  return rows.map((r) => ({
    id: Number(r.id),
    reference: String(r.reference),
    source: Number(r.source_id),
    source_name: String(r.source_name),
    destination: Number(r.destination_id),
    destination_name: String(r.destination_name),
    status: String(r.status),
    requested_by: Number(r.requested_by_id),
    approved_by: r.approved_by_id === null ? null : Number(r.approved_by_id),
    dispatched_at: toIsoTimestamp(r.dispatched_at),
    received_at: toIsoTimestamp(r.received_at),
    created_at: toIsoTimestamp(r.created_at),
    lines: linesByTransfer.get(Number(r.id)) ?? [],
  }));
}

export async function serializeAdjustments(db: QueryExecutor, rows: RowDataPacket[]) {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => Number(r.id));
  const [lineRows] = await db.query<RowDataPacket[]>(
    `SELECT al.id, al.adjustment_id, al.product_id, p.name AS product_name, p.sku, al.quantity_delta
     FROM operations_stockadjustmentline al
     INNER JOIN operations_product p ON p.id = al.product_id
     WHERE al.adjustment_id IN (?)
     ORDER BY al.id ASC`,
    [ids]
  );
  const linesByAdj = new Map<number, Array<Record<string, unknown>>>();
  for (const l of lineRows) {
    const aid = Number(l.adjustment_id);
    if (!linesByAdj.has(aid)) linesByAdj.set(aid, []);
    linesByAdj.get(aid)!.push({
      id: Number(l.id),
      product: Number(l.product_id),
      product_name: String(l.product_name),
      sku: String(l.sku),
      quantity_delta: formatDecimal3(l.quantity_delta),
    });
  }

  return rows.map((r) => ({
    id: Number(r.id),
    reference: String(r.reference),
    location: Number(r.location_id),
    reason: String(r.reason),
    status: String(r.status),
    requested_by: Number(r.requested_by_id),
    reviewed_by: r.reviewed_by_id === null ? null : Number(r.reviewed_by_id),
    reviewed_at: toIsoTimestamp(r.reviewed_at),
    review_note: String(r.review_note ?? ""),
    created_at: toIsoTimestamp(r.created_at),
    lines: linesByAdj.get(Number(r.id)) ?? [],
  }));
}

export async function serializeOpeningImports(db: QueryExecutor, rows: RowDataPacket[]) {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => Number(r.id));
  const [lineRows] = await db.query<RowDataPacket[]>(
    `SELECT il.stock_import_id, il.product_id, p.sku, p.name, il.quantity
     FROM operations_openingstockimportline il
     INNER JOIN operations_product p ON p.id = il.product_id
     WHERE il.stock_import_id IN (?)
     ORDER BY il.id ASC`,
    [ids]
  );
  const linesByImport = new Map<number, Array<Record<string, unknown>>>();
  for (const l of lineRows) {
    const iid = Number(l.stock_import_id);
    if (!linesByImport.has(iid)) linesByImport.set(iid, []);
    linesByImport.get(iid)!.push({
      product: Number(l.product_id),
      sku: String(l.sku),
      name: String(l.name),
      quantity: formatDecimal3(l.quantity),
    });
  }

  return rows.map((r) => ({
    id: Number(r.id),
    location: Number(r.location_id),
    reference: String(r.reference),
    idempotency_key: String(r.idempotency_key),
    imported_by: Number(r.imported_by_id),
    created_at: toIsoTimestamp(r.created_at),
    lines: linesByImport.get(Number(r.id)) ?? [],
  }));
}

export async function fetchPurchaseOrderById(db: QueryExecutor, id: number, organizationId: number) {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT po.*, s.name AS supplier_name, l.name AS destination_name
     FROM operations_purchaseorder po
     INNER JOIN operations_supplier s ON s.id = po.supplier_id
     INNER JOIN operations_location l ON l.id = po.destination_id
     WHERE po.id = ? AND po.organization_id = ? LIMIT 1`,
    [id, organizationId]
  );
  if (rows.length === 0) return null;
  const serialized = await serializePurchaseOrders(db, rows);
  return serialized[0];
}

export async function fetchTransferById(db: QueryExecutor, id: number, organizationId: number) {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT t.*, src.name AS source_name, dst.name AS destination_name
     FROM operations_stocktransfer t
     INNER JOIN operations_location src ON src.id = t.source_id
     INNER JOIN operations_location dst ON dst.id = t.destination_id
     WHERE t.id = ? AND t.organization_id = ? LIMIT 1`,
    [id, organizationId]
  );
  if (rows.length === 0) return null;
  const serialized = await serializeTransfers(db, rows);
  return serialized[0];
}

export async function fetchAdjustmentById(db: QueryExecutor, id: number, organizationId: number) {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT * FROM operations_stockadjustment WHERE id = ? AND organization_id = ? LIMIT 1`,
    [id, organizationId]
  );
  if (rows.length === 0) return null;
  const serialized = await serializeAdjustments(db, rows);
  return serialized[0];
}

export async function fetchSaleById(db: QueryExecutor, id: number, organizationId: number) {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT * FROM operations_sale WHERE id = ? AND organization_id = ? LIMIT 1`,
    [id, organizationId]
  );
  if (rows.length === 0) return null;
  const serialized = await serializeSales(db, rows);
  return serialized[0];
}

export async function fetchPurchaseReceiptById(db: QueryExecutor, id: number) {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT * FROM operations_purchasereceipt WHERE id = ? LIMIT 1`,
    [id]
  );
  if (rows.length === 0) return null;
  const serialized = await serializePurchaseReceipts(db, rows);
  return serialized[0];
}

export type DbConnOrPool = PoolConnection | QueryExecutor;
