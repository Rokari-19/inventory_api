import { Decimal } from "decimal.js";
import { Pool, PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import {
  getPool,
  isDuplicateEntryError,
  withSavepoint,
  withTransaction,
} from "../../db/pool.js";
import {
  accessibleLocations,
  MANAGER_ROLES,
  membershipFor,
  SALE_ROLES,
  STOCK_ROLES,
} from "../../middleware/orgScope.js";
import { formatDecimal2, formatDecimal3, parseDecimal } from "../../utils/decimal.js";
import { NotFound, PermissionDenied, ValidationError } from "../../utils/errors.js";
import { toIsoTimestamp } from "../../utils/serialize.js";
import {
  ADJUSTMENT_STATUS,
  MOVEMENT_TYPE,
  PO_STATUS,
  SALE_STATUS,
  TRANSFER_STATUS,
} from "./constants.js";

export interface StockMovementRecord {
  id: number;
  product_id: number;
  location_id: number;
  movement_type: string;
  quantity_delta: string;
  balance_after: string;
  reference: string;
  idempotency_key: string;
  reason: string;
  created_by_id: number;
  created_at: Date | string;
}

async function requireMembership(
  conn: PoolConnection,
  userId: number,
  organizationId: number,
  roles?: Set<string>
) {
  const membership = await membershipFor(userId, organizationId, conn);
  if (!membership) {
    throw new PermissionDenied("Active organization membership is required.");
  }
  if (roles && !roles.has(membership.role)) {
    throw new PermissionDenied("Your role cannot perform this operation.");
  }
  return membership;
}

async function requireLocationAccess(
  conn: PoolConnection,
  userId: number,
  organizationId: number,
  locationId: number,
  roles?: Set<string>
) {
  const membership = await requireMembership(conn, userId, organizationId, roles);
  const [locRows] = await conn.query<RowDataPacket[]>(
    `SELECT id, organization_id FROM operations_location WHERE id = ? LIMIT 1`,
    [locationId]
  );
  if (locRows.length === 0 || Number(locRows[0].organization_id) !== organizationId) {
    throw new ValidationError("Location does not belong to this organization.");
  }
  const allowed = await accessibleLocations(userId, organizationId, conn);
  if (!allowed.some((loc) => loc.id === locationId)) {
    throw new PermissionDenied("You do not have access to this branch.");
  }
  return membership;
}

export async function recordAuditEvent(
  conn: PoolConnection,
  params: {
    organizationId: number;
    actorId: number;
    action: string;
    objectType: string;
    objectId: string | number;
    metadata?: Record<string, unknown>;
  }
): Promise<void> {
  await conn.query(
    `INSERT INTO operations_auditevent (organization_id, actor_id, action, object_type, object_id, metadata)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [
      params.organizationId,
      params.actorId,
      params.action,
      params.objectType,
      String(params.objectId),
      JSON.stringify(params.metadata ?? {}),
    ]
  );
}

function sameMovement(
  existing: RowDataPacket,
  params: {
    productId: number;
    locationId: number;
    quantityDelta: Decimal;
    movementType: string;
    reference: string;
    reason: string;
  }
): boolean {
  return (
    Number(existing.product_id) === params.productId &&
    Number(existing.location_id) === params.locationId &&
    new Decimal(existing.quantity_delta).equals(params.quantityDelta) &&
    String(existing.movement_type) === params.movementType &&
    String(existing.reference ?? "") === params.reference &&
    String(existing.reason ?? "") === params.reason
  );
}

function mapMovementRow(r: RowDataPacket): StockMovementRecord {
  return {
    id: Number(r.id),
    product_id: Number(r.product_id),
    location_id: Number(r.location_id),
    movement_type: String(r.movement_type),
    quantity_delta: formatDecimal3(r.quantity_delta),
    balance_after: formatDecimal3(r.balance_after),
    reference: String(r.reference ?? ""),
    idempotency_key: String(r.idempotency_key),
    reason: String(r.reason ?? ""),
    created_by_id: Number(r.created_by_id),
    created_at: r.created_at,
  };
}

/**
 * Lock one balance row, then append the immutable ledger entry.
 * Can run inside an existing transaction or start its own transaction.
 */
export async function postStockMovementInTx(
  conn: PoolConnection,
  params: {
    productId: number;
    locationId: number;
    quantityDelta: Decimal | string | number;
    movementType: string;
    userId: number;
    idempotencyKey: string;
    reference?: string;
    reason?: string;
  }
): Promise<StockMovementRecord> {
  const reference = params.reference ?? "";
  const reason = params.reason ?? "";

  const [scopeRows] = await conn.query<RowDataPacket[]>(
    `SELECT p.organization_id AS prod_org, l.organization_id AS loc_org
     FROM operations_product p
     CROSS JOIN operations_location l
     WHERE p.id = ? AND l.id = ?
     LIMIT 1`,
    [params.productId, params.locationId]
  );
  if (scopeRows.length === 0) {
    throw new NotFound("Product or location not found.");
  }
  if (Number(scopeRows[0].prod_org) !== Number(scopeRows[0].loc_org)) {
    throw new ValidationError("Product and location must belong to the same organization.");
  }

  const quantityDelta = parseDecimal(params.quantityDelta);
  if (quantityDelta.isZero()) {
    throw new ValidationError("A stock movement cannot have a zero quantity.");
  }
  if (!params.idempotencyKey) {
    throw new ValidationError("An idempotency key is required.");
  }

  const matchSpec = {
    productId: params.productId,
    locationId: params.locationId,
    quantityDelta,
    movementType: params.movementType,
    reference,
    reason,
  };

  const [preRows] = await conn.query<RowDataPacket[]>(
    `SELECT * FROM operations_stockmovement WHERE idempotency_key = ? LIMIT 1`,
    [params.idempotencyKey]
  );
  if (preRows.length > 0) {
    if (!sameMovement(preRows[0], matchSpec)) {
      throw new ValidationError("Idempotency key was already used for a different operation.");
    }
    return mapMovementRow(preRows[0]);
  }

  // Ensure balance row exists (first-writer race handled via unique constraint)
  await conn.query(
    `INSERT IGNORE INTO operations_stockbalance (product_id, location_id, quantity)
     VALUES (?, ?, '0.000')`,
    [params.productId, params.locationId]
  );

  const [balRows] = await conn.query<RowDataPacket[]>(
    `SELECT id, quantity FROM operations_stockbalance
     WHERE product_id = ? AND location_id = ? FOR UPDATE`,
    [params.productId, params.locationId]
  );
  if (balRows.length === 0) {
    throw new Error("StockBalance row missing after INSERT IGNORE.");
  }
  const balanceRow = balRows[0];

  // Recheck after acquiring the balance lock so concurrent retries see committed rows.
  const [postLockRows] = await conn.query<RowDataPacket[]>(
    `SELECT * FROM operations_stockmovement WHERE idempotency_key = ? LIMIT 1`,
    [params.idempotencyKey]
  );
  if (postLockRows.length > 0) {
    if (!sameMovement(postLockRows[0], matchSpec)) {
      throw new ValidationError("Idempotency key was already used for a different operation.");
    }
    return mapMovementRow(postLockRows[0]);
  }

  const currentQty = new Decimal(balanceRow.quantity);
  const newQty = currentQty.plus(quantityDelta);
  if (newQty.lt(0)) {
    throw new ValidationError("Insufficient stock for this operation.");
  }

  let movementId: number;
  try {
    movementId = await withSavepoint(conn, "sp_stock_movement", async () => {
      const [res] = await conn.query<ResultSetHeader>(
        `INSERT INTO operations_stockmovement
           (product_id, location_id, movement_type, quantity_delta, balance_after, reference, idempotency_key, reason, created_by_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          params.productId,
          params.locationId,
          params.movementType,
          quantityDelta.toFixed(3),
          newQty.toFixed(3),
          reference,
          params.idempotencyKey,
          reason,
          params.userId,
        ]
      );
      return Number(res.insertId);
    });
  } catch (err) {
    if (isDuplicateEntryError(err)) {
      const [raceRows] = await conn.query<RowDataPacket[]>(
        `SELECT * FROM operations_stockmovement WHERE idempotency_key = ? LIMIT 1`,
        [params.idempotencyKey]
      );
      if (raceRows.length > 0 && sameMovement(raceRows[0], matchSpec)) {
        return mapMovementRow(raceRows[0]);
      }
      throw new ValidationError("Idempotency key was concurrently used by another operation.");
    }
    throw err;
  }

  await conn.query(
    `UPDATE operations_stockbalance SET quantity = ?, updated_at = CURRENT_TIMESTAMP(6) WHERE id = ?`,
    [newQty.toFixed(3), Number(balanceRow.id)]
  );

  const [createdRows] = await conn.query<RowDataPacket[]>(
    `SELECT * FROM operations_stockmovement WHERE id = ? LIMIT 1`,
    [movementId]
  );
  return mapMovementRow(createdRows[0]);
}

export async function postStockMovement(
  params: {
    productId: number;
    locationId: number;
    quantityDelta: Decimal | string | number;
    movementType: string;
    userId: number;
    idempotencyKey: string;
    reference?: string;
    reason?: string;
  },
  targetPool: Pool = getPool()
): Promise<StockMovementRecord> {
  return withTransaction((conn) => postStockMovementInTx(conn, params), targetPool);
}

// ---------- Sales ----------

export async function completeSale(params: {
  saleId: number;
  organizationId: number;
  userId: number;
}): Promise<number> {
  return withTransaction(async (conn) => {
    const [saleRows] = await conn.query<RowDataPacket[]>(
      `SELECT * FROM operations_sale WHERE id = ? AND organization_id = ? LIMIT 1 FOR UPDATE`,
      [params.saleId, params.organizationId]
    );
    if (saleRows.length === 0) throw new NotFound();
    const sale = saleRows[0];

    if (String(sale.status) !== SALE_STATUS.DRAFT) {
      throw new ValidationError("Only draft sales can be completed.");
    }
    const [lines] = await conn.query<RowDataPacket[]>(
      `SELECT * FROM operations_saleline WHERE sale_id = ? ORDER BY product_id ASC`,
      [params.saleId]
    );
    if (lines.length === 0) {
      throw new ValidationError("A sale must contain at least one line.");
    }

    await requireLocationAccess(
      conn,
      params.userId,
      Number(sale.organization_id),
      Number(sale.location_id),
      SALE_ROLES
    );

    for (const line of lines) {
      await postStockMovementInTx(conn, {
        productId: Number(line.product_id),
        locationId: Number(sale.location_id),
        quantityDelta: new Decimal(line.quantity).neg(),
        movementType: MOVEMENT_TYPE.SALE,
        userId: params.userId,
        idempotencyKey: `sale:${params.saleId}:line:${Number(line.id)}`,
        reference: String(sale.reference),
      });
    }

    await conn.query(
      `UPDATE operations_sale
       SET status = ?, completed_at = CURRENT_TIMESTAMP(6), updated_at = CURRENT_TIMESTAMP(6)
       WHERE id = ?`,
      [SALE_STATUS.COMPLETED, params.saleId]
    );

    await recordAuditEvent(conn, {
      organizationId: Number(sale.organization_id),
      actorId: params.userId,
      action: "sale.completed",
      objectType: "Sale",
      objectId: params.saleId,
      metadata: { reference: String(sale.reference) },
    });

    return params.saleId;
  });
}

// ---------- Purchase Orders ----------

export async function approvePurchaseOrder(params: {
  purchaseOrderId: number;
  organizationId: number;
  userId: number;
}): Promise<number> {
  return withTransaction(async (conn) => {
    const [orderRows] = await conn.query<RowDataPacket[]>(
      `SELECT * FROM operations_purchaseorder WHERE id = ? AND organization_id = ? LIMIT 1 FOR UPDATE`,
      [params.purchaseOrderId, params.organizationId]
    );
    if (orderRows.length === 0) throw new NotFound();
    const order = orderRows[0];

    await requireLocationAccess(
      conn,
      params.userId,
      Number(order.organization_id),
      Number(order.destination_id),
      MANAGER_ROLES
    );

    if (String(order.status) !== PO_STATUS.DRAFT) {
      throw new ValidationError("Only draft purchase orders can be approved.");
    }
    if (Number(order.created_by_id) === params.userId) {
      throw new ValidationError("A purchase order cannot be approved by its creator.");
    }
    const [lines] = await conn.query<RowDataPacket[]>(
      `SELECT id FROM operations_purchaseorderline WHERE purchase_order_id = ? LIMIT 1`,
      [params.purchaseOrderId]
    );
    if (lines.length === 0) {
      throw new ValidationError("A purchase order must contain at least one line.");
    }

    await conn.query(
      `UPDATE operations_purchaseorder
       SET status = ?, approved_by_id = ?, updated_at = CURRENT_TIMESTAMP(6)
       WHERE id = ?`,
      [PO_STATUS.APPROVED, params.userId, params.purchaseOrderId]
    );

    await recordAuditEvent(conn, {
      organizationId: Number(order.organization_id),
      actorId: params.userId,
      action: "purchase_order.approved",
      objectType: "PurchaseOrder",
      objectId: params.purchaseOrderId,
    });

    return params.purchaseOrderId;
  });
}

export async function receivePurchaseOrder(params: {
  purchaseOrderId: number;
  organizationId: number;
  receivedLines: Map<number, Decimal>;
  userId: number;
  idempotencyKey: string;
}): Promise<number> {
  return withTransaction(async (conn) => {
    const [orderRows] = await conn.query<RowDataPacket[]>(
      `SELECT * FROM operations_purchaseorder WHERE id = ? AND organization_id = ? LIMIT 1 FOR UPDATE`,
      [params.purchaseOrderId, params.organizationId]
    );
    if (orderRows.length === 0) throw new NotFound();
    const order = orderRows[0];

    await requireLocationAccess(
      conn,
      params.userId,
      Number(order.organization_id),
      Number(order.destination_id),
      STOCK_ROLES
    );

    const [existingReceipts] = await conn.query<RowDataPacket[]>(
      `SELECT id FROM operations_purchasereceipt
       WHERE purchase_order_id = ? AND idempotency_key = ? LIMIT 1`,
      [params.purchaseOrderId, params.idempotencyKey]
    );
    if (existingReceipts.length > 0) {
      const existingId = Number(existingReceipts[0].id);
      const [storedLines] = await conn.query<RowDataPacket[]>(
        `SELECT purchase_order_line_id, quantity FROM operations_purchasereceiptline WHERE receipt_id = ?`,
        [existingId]
      );
      const storedMap = new Map<number, Decimal>(
        storedLines.map((r) => [Number(r.purchase_order_line_id), new Decimal(r.quantity)])
      );
      let matches = storedMap.size === params.receivedLines.size;
      if (matches) {
        for (const [lineId, qty] of params.receivedLines.entries()) {
          const storedQty = storedMap.get(lineId);
          if (!storedQty || !storedQty.equals(qty)) {
            matches = false;
            break;
          }
        }
      }
      if (!matches) {
        throw new ValidationError("Receipt idempotency key was reused with a different payload.");
      }
      return existingId;
    }

    if (
      String(order.status) !== PO_STATUS.APPROVED &&
      String(order.status) !== PO_STATUS.PART_RECEIVED
    ) {
      throw new ValidationError("Only approved or partially received orders can be received.");
    }
    if (params.receivedLines.size === 0) {
      throw new ValidationError("At least one received line is required.");
    }

    const [poLines] = await conn.query<RowDataPacket[]>(
      `SELECT * FROM operations_purchaseorderline
       WHERE purchase_order_id = ?
       ORDER BY product_id ASC FOR UPDATE`,
      [params.purchaseOrderId]
    );
    const lineById = new Map<number, RowDataPacket>(poLines.map((l) => [Number(l.id), l]));

    const normalized: Array<{ line: RowDataPacket; quantity: Decimal }> = [];
    for (const [lineId, quantity] of params.receivedLines.entries()) {
      const line = lineById.get(lineId);
      if (!line) {
        throw new ValidationError(`Purchase-order line ${lineId} does not belong to this order.`);
      }
      const receivedSoFar = new Decimal(line.received_quantity);
      const ordered = new Decimal(line.ordered_quantity);
      if (quantity.lte(0) || receivedSoFar.plus(quantity).gt(ordered)) {
        throw new ValidationError(
          "Received quantity must be positive and cannot exceed the outstanding quantity."
        );
      }
      normalized.push({ line, quantity });
    }

    const [receiptRes] = await conn.query<ResultSetHeader>(
      `INSERT INTO operations_purchasereceipt (purchase_order_id, idempotency_key, received_by_id)
       VALUES (?, ?, ?)`,
      [params.purchaseOrderId, params.idempotencyKey, params.userId]
    );
    const receiptId = Number(receiptRes.insertId);

    const sortedNormalized = [...normalized].sort(
      (a, b) => Number(a.line.product_id) - Number(b.line.product_id)
    );

    for (const { line, quantity } of sortedNormalized) {
      const lineId = Number(line.id);
      const [rlRes] = await conn.query<ResultSetHeader>(
        `INSERT INTO operations_purchasereceiptline (receipt_id, purchase_order_line_id, quantity, unit_cost)
         VALUES (?, ?, ?, ?)`,
        [receiptId, lineId, quantity.toFixed(3), formatDecimal2(line.unit_cost)]
      );
      const receiptLineId = Number(rlRes.insertId);

      await postStockMovementInTx(conn, {
        productId: Number(line.product_id),
        locationId: Number(order.destination_id),
        quantityDelta: quantity,
        movementType: MOVEMENT_TYPE.RECEIPT,
        userId: params.userId,
        idempotencyKey: `po-receipt:${receiptId}:line:${receiptLineId}`,
        reference: String(order.reference),
        reason: `Receipt ${receiptId}`,
      });

      const updatedReceived = new Decimal(line.received_quantity).plus(quantity);
      await conn.query(
        `UPDATE operations_purchaseorderline SET received_quantity = ? WHERE id = ?`,
        [updatedReceived.toFixed(3), lineId]
      );
    }

    const [remainingRows] = await conn.query<RowDataPacket[]>(
      `SELECT id FROM operations_purchaseorderline
       WHERE purchase_order_id = ? AND received_quantity < ordered_quantity
       LIMIT 1`,
      [params.purchaseOrderId]
    );
    const newStatus =
      remainingRows.length > 0 ? PO_STATUS.PART_RECEIVED : PO_STATUS.RECEIVED;

    await conn.query(
      `UPDATE operations_purchaseorder SET status = ?, updated_at = CURRENT_TIMESTAMP(6) WHERE id = ?`,
      [newStatus, params.purchaseOrderId]
    );

    await recordAuditEvent(conn, {
      organizationId: Number(order.organization_id),
      actorId: params.userId,
      action: "purchase_order.received",
      objectType: "PurchaseReceipt",
      objectId: receiptId,
      metadata: {
        purchase_order_id: params.purchaseOrderId,
        receipt_id: receiptId,
        lines: normalized.map(({ line, quantity }) => ({
          line_id: Number(line.id),
          quantity: formatDecimal3(quantity),
        })),
      },
    });

    return receiptId;
  });
}

export async function cancelPurchaseOrder(params: {
  purchaseOrderId: number;
  organizationId: number;
  userId: number;
}): Promise<number> {
  return withTransaction(async (conn) => {
    const [orderRows] = await conn.query<RowDataPacket[]>(
      `SELECT * FROM operations_purchaseorder WHERE id = ? AND organization_id = ? LIMIT 1 FOR UPDATE`,
      [params.purchaseOrderId, params.organizationId]
    );
    if (orderRows.length === 0) throw new NotFound();
    const order = orderRows[0];

    await requireLocationAccess(
      conn,
      params.userId,
      Number(order.organization_id),
      Number(order.destination_id),
      MANAGER_ROLES
    );

    if (String(order.status) !== PO_STATUS.DRAFT && String(order.status) !== PO_STATUS.APPROVED) {
      throw new ValidationError("Only unreceived draft or approved orders can be cancelled.");
    }
    const [recRows] = await conn.query<RowDataPacket[]>(
      `SELECT id FROM operations_purchaseorderline
       WHERE purchase_order_id = ? AND received_quantity > 0 LIMIT 1`,
      [params.purchaseOrderId]
    );
    if (recRows.length > 0) {
      throw new ValidationError("A purchase order with received quantities cannot be cancelled.");
    }

    await conn.query(
      `UPDATE operations_purchaseorder SET status = ?, updated_at = CURRENT_TIMESTAMP(6) WHERE id = ?`,
      [PO_STATUS.CANCELLED, params.purchaseOrderId]
    );

    await recordAuditEvent(conn, {
      organizationId: Number(order.organization_id),
      actorId: params.userId,
      action: "purchase_order.cancelled",
      objectType: "PurchaseOrder",
      objectId: params.purchaseOrderId,
    });

    return params.purchaseOrderId;
  });
}

// ---------- Transfers ----------

export async function approveTransfer(params: {
  transferId: number;
  organizationId: number;
  userId: number;
}): Promise<number> {
  return withTransaction(async (conn) => {
    const [rows] = await conn.query<RowDataPacket[]>(
      `SELECT * FROM operations_stocktransfer WHERE id = ? AND organization_id = ? LIMIT 1 FOR UPDATE`,
      [params.transferId, params.organizationId]
    );
    if (rows.length === 0) throw new NotFound();
    const transfer = rows[0];

    await requireLocationAccess(
      conn,
      params.userId,
      Number(transfer.organization_id),
      Number(transfer.source_id),
      MANAGER_ROLES
    );
    await requireLocationAccess(
      conn,
      params.userId,
      Number(transfer.organization_id),
      Number(transfer.destination_id),
      MANAGER_ROLES
    );

    if (String(transfer.status) !== TRANSFER_STATUS.PENDING) {
      throw new ValidationError("Only pending transfers can be approved.");
    }
    if (Number(transfer.requested_by_id) === params.userId) {
      throw new ValidationError("The requester cannot approve their own transfer.");
    }
    const [lineCheck] = await conn.query<RowDataPacket[]>(
      `SELECT id FROM operations_stocktransferline WHERE transfer_id = ? LIMIT 1`,
      [params.transferId]
    );
    if (lineCheck.length === 0) {
      throw new ValidationError("A transfer must contain at least one line.");
    }

    await conn.query(
      `UPDATE operations_stocktransfer
       SET status = ?, approved_by_id = ?, updated_at = CURRENT_TIMESTAMP(6)
       WHERE id = ?`,
      [TRANSFER_STATUS.APPROVED, params.userId, params.transferId]
    );

    await recordAuditEvent(conn, {
      organizationId: Number(transfer.organization_id),
      actorId: params.userId,
      action: "transfer.approved",
      objectType: "StockTransfer",
      objectId: params.transferId,
    });

    return params.transferId;
  });
}

export async function rejectTransfer(params: {
  transferId: number;
  organizationId: number;
  userId: number;
  reason: string;
}): Promise<number> {
  return withTransaction(async (conn) => {
    const [rows] = await conn.query<RowDataPacket[]>(
      `SELECT * FROM operations_stocktransfer WHERE id = ? AND organization_id = ? LIMIT 1 FOR UPDATE`,
      [params.transferId, params.organizationId]
    );
    if (rows.length === 0) throw new NotFound();
    const transfer = rows[0];

    await requireLocationAccess(
      conn,
      params.userId,
      Number(transfer.organization_id),
      Number(transfer.source_id),
      MANAGER_ROLES
    );

    if (String(transfer.status) !== TRANSFER_STATUS.PENDING) {
      throw new ValidationError("Only pending transfers can be rejected.");
    }
    if (!params.reason.trim()) {
      throw new ValidationError("A rejection reason is required.");
    }
    if (Number(transfer.requested_by_id) === params.userId) {
      throw new ValidationError("The requester cannot review their own transfer.");
    }

    await conn.query(
      `UPDATE operations_stocktransfer SET status = ?, updated_at = CURRENT_TIMESTAMP(6) WHERE id = ?`,
      [TRANSFER_STATUS.REJECTED, params.transferId]
    );

    await recordAuditEvent(conn, {
      organizationId: Number(transfer.organization_id),
      actorId: params.userId,
      action: "transfer.rejected",
      objectType: "StockTransfer",
      objectId: params.transferId,
      metadata: { reason: params.reason },
    });

    return params.transferId;
  });
}

export async function cancelTransfer(params: {
  transferId: number;
  organizationId: number;
  userId: number;
}): Promise<number> {
  return withTransaction(async (conn) => {
    const [rows] = await conn.query<RowDataPacket[]>(
      `SELECT * FROM operations_stocktransfer WHERE id = ? AND organization_id = ? LIMIT 1 FOR UPDATE`,
      [params.transferId, params.organizationId]
    );
    if (rows.length === 0) throw new NotFound();
    const transfer = rows[0];

    await requireLocationAccess(
      conn,
      params.userId,
      Number(transfer.organization_id),
      Number(transfer.source_id),
      MANAGER_ROLES
    );

    if (
      String(transfer.status) !== TRANSFER_STATUS.PENDING &&
      String(transfer.status) !== TRANSFER_STATUS.APPROVED
    ) {
      throw new ValidationError("Only pending or approved transfers can be cancelled.");
    }

    await conn.query(
      `UPDATE operations_stocktransfer SET status = ?, updated_at = CURRENT_TIMESTAMP(6) WHERE id = ?`,
      [TRANSFER_STATUS.CANCELLED, params.transferId]
    );

    await recordAuditEvent(conn, {
      organizationId: Number(transfer.organization_id),
      actorId: params.userId,
      action: "transfer.cancelled",
      objectType: "StockTransfer",
      objectId: params.transferId,
    });

    return params.transferId;
  });
}

export async function dispatchTransfer(params: {
  transferId: number;
  organizationId: number;
  userId: number;
}): Promise<number> {
  return withTransaction(async (conn) => {
    const [rows] = await conn.query<RowDataPacket[]>(
      `SELECT * FROM operations_stocktransfer WHERE id = ? AND organization_id = ? LIMIT 1 FOR UPDATE`,
      [params.transferId, params.organizationId]
    );
    if (rows.length === 0) throw new NotFound();
    const transfer = rows[0];

    await requireLocationAccess(
      conn,
      params.userId,
      Number(transfer.organization_id),
      Number(transfer.source_id),
      STOCK_ROLES
    );

    if (String(transfer.status) !== TRANSFER_STATUS.APPROVED) {
      throw new ValidationError("Only approved transfers can be dispatched.");
    }

    const [lines] = await conn.query<RowDataPacket[]>(
      `SELECT * FROM operations_stocktransferline WHERE transfer_id = ? ORDER BY product_id ASC`,
      [params.transferId]
    );

    for (const line of lines) {
      await postStockMovementInTx(conn, {
        productId: Number(line.product_id),
        locationId: Number(transfer.source_id),
        quantityDelta: new Decimal(line.quantity).neg(),
        movementType: MOVEMENT_TYPE.TRANSFER_OUT,
        userId: params.userId,
        idempotencyKey: `transfer:${params.transferId}:dispatch:${Number(line.id)}`,
        reference: String(transfer.reference),
        reason: `Dispatch to location ${Number(transfer.destination_id)}`,
      });
    }

    await conn.query(
      `UPDATE operations_stocktransfer
       SET status = ?, dispatched_at = CURRENT_TIMESTAMP(6), updated_at = CURRENT_TIMESTAMP(6)
       WHERE id = ?`,
      [TRANSFER_STATUS.DISPATCHED, params.transferId]
    );

    await recordAuditEvent(conn, {
      organizationId: Number(transfer.organization_id),
      actorId: params.userId,
      action: "transfer.dispatched",
      objectType: "StockTransfer",
      objectId: params.transferId,
    });

    return params.transferId;
  });
}

export async function receiveTransfer(params: {
  transferId: number;
  organizationId: number;
  receivedQuantities: Map<number, Decimal>;
  discrepancyReasons: Map<number, string>;
  userId: number;
}): Promise<number> {
  return withTransaction(async (conn) => {
    const [rows] = await conn.query<RowDataPacket[]>(
      `SELECT * FROM operations_stocktransfer WHERE id = ? AND organization_id = ? LIMIT 1 FOR UPDATE`,
      [params.transferId, params.organizationId]
    );
    if (rows.length === 0) throw new NotFound();
    const transfer = rows[0];

    await requireLocationAccess(
      conn,
      params.userId,
      Number(transfer.organization_id),
      Number(transfer.destination_id),
      STOCK_ROLES
    );

    if (String(transfer.status) !== TRANSFER_STATUS.DISPATCHED) {
      throw new ValidationError("Only dispatched transfers can be received.");
    }

    const [lines] = await conn.query<RowDataPacket[]>(
      `SELECT * FROM operations_stocktransferline
       WHERE transfer_id = ? ORDER BY product_id ASC FOR UPDATE`,
      [params.transferId]
    );
    const lineIds = new Set(lines.map((l) => Number(l.id)));

    if (
      params.receivedQuantities.size !== lineIds.size ||
      ![...params.receivedQuantities.keys()].every((id) => lineIds.has(id))
    ) {
      throw new ValidationError("Provide a received quantity for every transfer line.");
    }

    const discrepancies: Array<Record<string, unknown>> = [];

    for (const line of lines) {
      const lineId = Number(line.id);
      const quantity = params.receivedQuantities.get(lineId)!;
      const dispatchedQty = new Decimal(line.quantity);
      if (!quantity.isFinite() || quantity.lt(0) || quantity.gt(dispatchedQty)) {
        throw new ValidationError(
          "Received quantity cannot be negative or exceed the dispatched quantity."
        );
      }
      const reason = (params.discrepancyReasons.get(lineId) ?? "").trim();
      if (!quantity.equals(dispatchedQty) && !reason) {
        throw new ValidationError(
          `A discrepancy reason is required for transfer line ${lineId}.`
        );
      }

      if (quantity.gt(0)) {
        await postStockMovementInTx(conn, {
          productId: Number(line.product_id),
          locationId: Number(transfer.destination_id),
          quantityDelta: quantity,
          movementType: MOVEMENT_TYPE.TRANSFER_IN,
          userId: params.userId,
          idempotencyKey: `transfer:${params.transferId}:receive:${lineId}`,
          reference: String(transfer.reference),
          reason: `Transfer receipt ${String(transfer.reference)}`,
        });
      }

      await conn.query(
        `UPDATE operations_stocktransferline
         SET received_quantity = ?, discrepancy_reason = ?
         WHERE id = ?`,
        [quantity.toFixed(3), reason, lineId]
      );

      if (!quantity.equals(dispatchedQty)) {
        discrepancies.push({
          line_id: lineId,
          dispatched: formatDecimal3(dispatchedQty),
          received: formatDecimal3(quantity),
          missing: formatDecimal3(dispatchedQty.minus(quantity)),
          reason,
        });
      }
    }

    const newStatus =
      discrepancies.length > 0
        ? TRANSFER_STATUS.RECEIVED_WITH_DISCREPANCY
        : TRANSFER_STATUS.RECEIVED;

    await conn.query(
      `UPDATE operations_stocktransfer
       SET status = ?, received_at = CURRENT_TIMESTAMP(6), updated_at = CURRENT_TIMESTAMP(6)
       WHERE id = ?`,
      [newStatus, params.transferId]
    );

    await recordAuditEvent(conn, {
      organizationId: Number(transfer.organization_id),
      actorId: params.userId,
      action: "transfer.received",
      objectType: "StockTransfer",
      objectId: params.transferId,
      metadata: { discrepancies },
    });

    return params.transferId;
  });
}

// ---------- Adjustments ----------

export async function requestStockAdjustment(params: {
  organizationId: number;
  locationId: number;
  reference: string;
  reason: string;
  lines: Array<{ productId: number; quantityDelta: Decimal | string | number }>;
  userId: number;
}): Promise<number> {
  return withTransaction(async (conn) => {
    await requireLocationAccess(
      conn,
      params.userId,
      params.organizationId,
      params.locationId,
      STOCK_ROLES
    );
    if (!params.reason.trim()) {
      throw new ValidationError("An adjustment reason is required.");
    }
    const [existingRef] = await conn.query<RowDataPacket[]>(
      `SELECT id FROM operations_stockadjustment WHERE organization_id = ? AND reference = ? LIMIT 1`,
      [params.organizationId, params.reference]
    );
    if (existingRef.length > 0) {
      throw new ValidationError("Adjustment reference already exists.");
    }
    if (params.lines.length === 0) {
      throw new ValidationError("At least one adjustment line is required.");
    }

    const [adjRes] = await conn.query<ResultSetHeader>(
      `INSERT INTO operations_stockadjustment (organization_id, location_id, reference, reason, status, requested_by_id, review_note)
       VALUES (?, ?, ?, ?, ?, ?, '')`,
      [
        params.organizationId,
        params.locationId,
        params.reference,
        params.reason,
        ADJUSTMENT_STATUS.PENDING,
        params.userId,
      ]
    );
    const adjustmentId = Number(adjRes.insertId);

    const seen = new Set<number>();
    for (const item of params.lines) {
      const [prodRows] = await conn.query<RowDataPacket[]>(
        `SELECT id, organization_id FROM operations_product WHERE id = ? LIMIT 1`,
        [item.productId]
      );
      const delta = parseDecimal(item.quantityDelta);
      if (
        prodRows.length === 0 ||
        Number(prodRows[0].organization_id) !== params.organizationId ||
        seen.has(item.productId) ||
        delta.isZero()
      ) {
        throw new ValidationError(
          "Adjustment lines must contain unique organization products and non-zero deltas."
        );
      }
      seen.add(item.productId);
      await conn.query(
        `INSERT INTO operations_stockadjustmentline (adjustment_id, product_id, quantity_delta)
         VALUES (?, ?, ?)`,
        [adjustmentId, item.productId, delta.toFixed(3)]
      );
    }

    await recordAuditEvent(conn, {
      organizationId: params.organizationId,
      actorId: params.userId,
      action: "stock_adjustment.requested",
      objectType: "StockAdjustment",
      objectId: adjustmentId,
      metadata: { reason: params.reason },
    });

    return adjustmentId;
  });
}

export async function reviewStockAdjustment(params: {
  adjustmentId: number;
  organizationId: number;
  userId: number;
  approve: boolean;
  reviewNote?: string;
}): Promise<number> {
  const reviewNote = params.reviewNote ?? "";

  return withTransaction(async (conn) => {
    const [rows] = await conn.query<RowDataPacket[]>(
      `SELECT * FROM operations_stockadjustment WHERE id = ? AND organization_id = ? LIMIT 1 FOR UPDATE`,
      [params.adjustmentId, params.organizationId]
    );
    if (rows.length === 0) throw new NotFound();
    const adjustment = rows[0];

    await requireLocationAccess(
      conn,
      params.userId,
      Number(adjustment.organization_id),
      Number(adjustment.location_id),
      MANAGER_ROLES
    );

    if (String(adjustment.status) !== ADJUSTMENT_STATUS.PENDING) {
      throw new ValidationError("Only pending adjustments can be reviewed.");
    }
    if (Number(adjustment.requested_by_id) === params.userId) {
      throw new ValidationError("The requester cannot approve their own adjustment.");
    }

    let action: string;
    let newStatus: string;

    if (params.approve) {
      const [lines] = await conn.query<RowDataPacket[]>(
        `SELECT * FROM operations_stockadjustmentline WHERE adjustment_id = ? ORDER BY product_id ASC`,
        [params.adjustmentId]
      );
      for (const line of lines) {
        const delta = new Decimal(line.quantity_delta);
        await postStockMovementInTx(conn, {
          productId: Number(line.product_id),
          locationId: Number(adjustment.location_id),
          quantityDelta: delta,
          movementType: delta.gt(0)
            ? MOVEMENT_TYPE.ADJUSTMENT_IN
            : MOVEMENT_TYPE.ADJUSTMENT_OUT,
          userId: params.userId,
          idempotencyKey: `adjustment:${params.adjustmentId}:line:${Number(line.id)}`,
          reference: String(adjustment.reference),
          reason: String(adjustment.reason),
        });
      }
      newStatus = ADJUSTMENT_STATUS.APPROVED;
      action = "stock_adjustment.approved";
    } else {
      if (!reviewNote.trim()) {
        throw new ValidationError("A rejection note is required.");
      }
      newStatus = ADJUSTMENT_STATUS.REJECTED;
      action = "stock_adjustment.rejected";
    }

    await conn.query(
      `UPDATE operations_stockadjustment
       SET status = ?, reviewed_by_id = ?, reviewed_at = CURRENT_TIMESTAMP(6), review_note = ?, updated_at = CURRENT_TIMESTAMP(6)
       WHERE id = ?`,
      [newStatus, params.userId, reviewNote, params.adjustmentId]
    );

    await recordAuditEvent(conn, {
      organizationId: Number(adjustment.organization_id),
      actorId: params.userId,
      action,
      objectType: "StockAdjustment",
      objectId: params.adjustmentId,
      metadata: { review_note: reviewNote },
    });

    return params.adjustmentId;
  });
}

// ---------- Opening Stock Import ----------

async function matchesExistingImport(
  conn: PoolConnection,
  existingRow: RowDataPacket,
  locationId: number,
  reference: string,
  submittedMap: Map<number, Decimal>
): Promise<boolean> {
  if (
    Number(existingRow.location_id) !== locationId ||
    String(existingRow.reference) !== reference
  ) {
    return false;
  }
  const [storedLines] = await conn.query<RowDataPacket[]>(
    `SELECT product_id, quantity FROM operations_openingstockimportline WHERE stock_import_id = ?`,
    [Number(existingRow.id)]
  );
  if (storedLines.length !== submittedMap.size) return false;
  for (const r of storedLines) {
    const expected = submittedMap.get(Number(r.product_id));
    if (!expected || !expected.equals(new Decimal(r.quantity))) {
      return false;
    }
  }
  return true;
}

export async function importOpeningStock(params: {
  organizationId: number;
  locationId: number;
  reference: string;
  idempotencyKey: string;
  rows: Array<{ productId: number; quantity: Decimal | string | number }>;
  userId: number;
}): Promise<number> {
  return withTransaction(async (conn) => {
    await requireLocationAccess(
      conn,
      params.userId,
      params.organizationId,
      params.locationId,
      MANAGER_ROLES
    );
    if (params.rows.length === 0) {
      throw new ValidationError("At least one opening-stock row is required.");
    }

    const normalized: Array<{ productId: number; sku: string; quantity: Decimal }> = [];
    const seen = new Set<number>();
    const submittedMap = new Map<number, Decimal>();

    for (const row of params.rows) {
      const quantity = parseDecimal(row.quantity);
      const [prodRows] = await conn.query<RowDataPacket[]>(
        `SELECT id, organization_id, sku FROM operations_product WHERE id = ? LIMIT 1`,
        [row.productId]
      );
      if (
        prodRows.length === 0 ||
        Number(prodRows[0].organization_id) !== params.organizationId ||
        seen.has(row.productId) ||
        quantity.lte(0)
      ) {
        throw new ValidationError(
          "Import rows require unique products in this organization and positive quantities."
        );
      }
      seen.add(row.productId);
      submittedMap.set(row.productId, quantity);
      normalized.push({
        productId: row.productId,
        sku: String(prodRows[0].sku),
        quantity,
      });
    }

    const [preExisting] = await conn.query<RowDataPacket[]>(
      `SELECT * FROM operations_openingstockimport
       WHERE organization_id = ? AND idempotency_key = ? LIMIT 1`,
      [params.organizationId, params.idempotencyKey]
    );
    if (preExisting.length > 0) {
      const ok = await matchesExistingImport(
        conn,
        preExisting[0],
        params.locationId,
        params.reference,
        submittedMap
      );
      if (!ok) {
        throw new ValidationError(
          "Opening-stock idempotency key was reused with a different payload."
        );
      }
      return Number(preExisting[0].id);
    }

    // Lock every balance in a stable order before checking history.
    const sorted = [...normalized].sort((a, b) => a.productId - b.productId);
    const lockedBalances: Array<{ productId: number; sku: string; quantity: Decimal }> = [];
    for (const item of sorted) {
      await conn.query(
        `INSERT IGNORE INTO operations_stockbalance (product_id, location_id, quantity)
         VALUES (?, ?, '0.000')`,
        [item.productId, params.locationId]
      );
      const [balRows] = await conn.query<RowDataPacket[]>(
        `SELECT quantity FROM operations_stockbalance WHERE product_id = ? AND location_id = ? FOR UPDATE`,
        [item.productId, params.locationId]
      );
      lockedBalances.push({
        productId: item.productId,
        sku: item.sku,
        quantity: new Decimal(balRows[0].quantity),
      });
    }

    const [postLockExisting] = await conn.query<RowDataPacket[]>(
      `SELECT * FROM operations_openingstockimport
       WHERE organization_id = ? AND idempotency_key = ? LIMIT 1`,
      [params.organizationId, params.idempotencyKey]
    );
    if (postLockExisting.length > 0) {
      const ok = await matchesExistingImport(
        conn,
        postLockExisting[0],
        params.locationId,
        params.reference,
        submittedMap
      );
      if (!ok) {
        throw new ValidationError(
          "Opening-stock idempotency key was reused with a different payload."
        );
      }
      return Number(postLockExisting[0].id);
    }

    for (const bal of lockedBalances) {
      const [histRows] = await conn.query<RowDataPacket[]>(
        `SELECT id FROM operations_stockmovement WHERE product_id = ? AND location_id = ? LIMIT 1`,
        [bal.productId, params.locationId]
      );
      if (!bal.quantity.isZero() || histRows.length > 0) {
        throw new ValidationError(
          `${bal.sku} already has stock history; opening stock can only be imported once.`
        );
      }
    }

    let importId: number;
    try {
      importId = await withSavepoint(conn, "sp_opening_import", async () => {
        const [res] = await conn.query<ResultSetHeader>(
          `INSERT INTO operations_openingstockimport
             (organization_id, location_id, reference, idempotency_key, imported_by_id)
           VALUES (?, ?, ?, ?, ?)`,
          [
            params.organizationId,
            params.locationId,
            params.reference,
            params.idempotencyKey,
            params.userId,
          ]
        );
        return Number(res.insertId);
      });
    } catch (err) {
      if (isDuplicateEntryError(err)) {
        const [raceRows] = await conn.query<RowDataPacket[]>(
          `SELECT * FROM operations_openingstockimport
           WHERE organization_id = ? AND idempotency_key = ? LIMIT 1`,
          [params.organizationId, params.idempotencyKey]
        );
        if (raceRows.length > 0) {
          const ok = await matchesExistingImport(
            conn,
            raceRows[0],
            params.locationId,
            params.reference,
            submittedMap
          );
          if (ok) return Number(raceRows[0].id);
          throw new ValidationError(
            "Opening-stock idempotency key was concurrently reused with a different payload."
          );
        }
        throw new ValidationError("An opening-stock import with this reference already exists.");
      }
      throw err;
    }

    for (const item of normalized) {
      const movement = await postStockMovementInTx(conn, {
        productId: item.productId,
        locationId: params.locationId,
        quantityDelta: item.quantity,
        movementType: MOVEMENT_TYPE.OPENING,
        userId: params.userId,
        idempotencyKey: `opening-import:${importId}:product:${item.productId}`,
        reference: params.reference,
        reason: "Initial branch stock import",
      });
      await conn.query(
        `INSERT INTO operations_openingstockimportline (stock_import_id, product_id, quantity, movement_id)
         VALUES (?, ?, ?, ?)`,
        [importId, item.productId, item.quantity.toFixed(3), movement.id]
      );
    }

    await recordAuditEvent(conn, {
      organizationId: params.organizationId,
      actorId: params.userId,
      action: "opening_stock.imported",
      objectType: "OpeningStockImport",
      objectId: importId,
      metadata: {
        location_id: params.locationId,
        product_count: normalized.length,
        reference: params.reference,
      },
    });

    return importId;
  });
}

// Helper for timestamp formatting if needed by callers
export { toIsoTimestamp };
