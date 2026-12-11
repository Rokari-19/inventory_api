import { Pool } from "mysql2/promise";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { MOVEMENT_TYPE } from "../src/modules/operations/constants.js";
import { postStockMovement } from "../src/modules/operations/services.js";
import {
  createOrgFixture,
  resetTestDatabase,
  setupTestDatabase,
  teardownTestDatabase,
} from "./helpers.js";

describe("Operations HTTP workflows (/api/v2/operations/)", () => {
  let pool: Pool;
  const app = createApp();
  let fx: Awaited<ReturnType<typeof createOrgFixture>>;

  beforeAll(async () => {
    pool = await setupTestDatabase();
  });

  beforeEach(async () => {
    await resetTestDatabase(pool);
    fx = await createOrgFixture(pool);
  });

  afterAll(async () => {
    await teardownTestDatabase();
  });

  it("handles purchase order creation, approval separation, partial/full idempotent receipts, and cancel rules", async () => {
    // Missing X-Organization-ID returns 403
    const missingOrg = await request(app)
      .get("/api/v2/operations/purchase-orders/")
      .set("Authorization", `Token ${fx.requester.token}`);
    expect(missingOrg.status).toBe(403);

    const poCreate = await request(app)
      .post("/api/v2/operations/purchase-orders/")
      .set("Authorization", `Token ${fx.requester.token}`)
      .set("X-Organization-ID", String(fx.orgId))
      .send({
        reference: "PO-100",
        supplier: fx.supplierId,
        destination: fx.destinationId,
        lines: [{ product: fx.productId, ordered_quantity: "12.000", unit_cost: "4500.00" }],
      });
    expect(poCreate.status).toBe(201);
    expect(poCreate.body.status).toBe("DRAFT");
    const poId = poCreate.body.id;

    // Requester is STOREKEEPER -> cannot approve
    const storekeeperApprove = await request(app)
      .post(`/api/v2/operations/purchase-orders/${poId}/approve/`)
      .set("Authorization", `Token ${fx.requester.token}`)
      .set("X-Organization-ID", String(fx.orgId));
    expect(storekeeperApprove.status).toBe(403);

    // Manager approves
    const mgrApprove = await request(app)
      .post(`/api/v2/operations/purchase-orders/${poId}/approve/`)
      .set("Authorization", `Token ${fx.manager.token}`)
      .set("X-Organization-ID", String(fx.orgId));
    expect(mgrApprove.status).toBe(200);
    expect(mgrApprove.body.status).toBe("APPROVED");
    const poLineId = mgrApprove.body.lines[0].id;

    // Partial receipt
    const rec1 = await request(app)
      .post(`/api/v2/operations/purchase-orders/${poId}/receive/`)
      .set("Authorization", `Token ${fx.requester.token}`)
      .set("X-Organization-ID", String(fx.orgId))
      .send({
        idempotency_key: "delivery-1",
        lines: [{ purchase_order_line: poLineId, quantity: "5.000" }],
      });
    expect(rec1.status).toBe(201);
    expect(rec1.body.lines[0].quantity).toBe("5.000");

    // Idempotent retry returns same receipt
    const rec1Retry = await request(app)
      .post(`/api/v2/operations/purchase-orders/${poId}/receive/`)
      .set("Authorization", `Token ${fx.requester.token}`)
      .set("X-Organization-ID", String(fx.orgId))
      .send({
        idempotency_key: "delivery-1",
        lines: [{ purchase_order_line: poLineId, quantity: "5.000" }],
      });
    expect(rec1Retry.status).toBe(201);
    expect(rec1Retry.body.id).toBe(rec1.body.id);

    // Reusing key with different payload fails with 400
    const rec1Diff = await request(app)
      .post(`/api/v2/operations/purchase-orders/${poId}/receive/`)
      .set("Authorization", `Token ${fx.requester.token}`)
      .set("X-Organization-ID", String(fx.orgId))
      .send({
        idempotency_key: "delivery-1",
        lines: [{ purchase_order_line: poLineId, quantity: "4.000" }],
      });
    expect(rec1Diff.status).toBe(400);

    // Cannot cancel partially received order
    const cancelPart = await request(app)
      .post(`/api/v2/operations/purchase-orders/${poId}/cancel/`)
      .set("Authorization", `Token ${fx.manager.token}`)
      .set("X-Organization-ID", String(fx.orgId));
    expect(cancelPart.status).toBe(400);

    // Complete remaining 7
    const rec2 = await request(app)
      .post(`/api/v2/operations/purchase-orders/${poId}/receive/`)
      .set("Authorization", `Token ${fx.requester.token}`)
      .set("X-Organization-ID", String(fx.orgId))
      .send({
        idempotency_key: "delivery-2",
        lines: [{ purchase_order_line: poLineId, quantity: "7.000" }],
      });
    expect(rec2.status).toBe(201);

    const poRead = await request(app)
      .get(`/api/v2/operations/purchase-orders/${poId}/`)
      .set("Authorization", `Token ${fx.manager.token}`)
      .set("X-Organization-ID", String(fx.orgId));
    expect(poRead.status).toBe(200);
    expect(poRead.body.status).toBe("RECEIVED");
    expect(poRead.body.lines[0].outstanding_quantity).toBe("0.000");

    const stockRes = await request(app)
      .get("/api/v2/operations/stock/")
      .set("Authorization", `Token ${fx.manager.token}`)
      .set("X-Organization-ID", String(fx.orgId));
    expect(stockRes.status).toBe(200);
    expect(stockRes.body.results[0].quantity).toBe("12.000");
  });

  it("handles inter-branch transfer approval, dispatch, and short delivery discrepancy", async () => {
    await postStockMovement(
      {
        productId: fx.productId,
        locationId: fx.sourceId,
        quantityDelta: "20",
        movementType: MOVEMENT_TYPE.OPENING,
        userId: fx.manager.id,
        idempotencyKey: "seed-tr",
      },
      pool
    );

    const trCreate = await request(app)
      .post("/api/v2/operations/transfers/")
      .set("Authorization", `Token ${fx.requester.token}`)
      .set("X-Organization-ID", String(fx.orgId))
      .send({
        reference: "TR-100",
        source: fx.sourceId,
        destination: fx.destinationId,
        lines: [{ product: fx.productId, quantity: "8.000" }],
      });
    expect(trCreate.status).toBe(201);
    const trId = trCreate.body.id;

    const trApprove = await request(app)
      .post(`/api/v2/operations/transfers/${trId}/approve/`)
      .set("Authorization", `Token ${fx.manager.token}`)
      .set("X-Organization-ID", String(fx.orgId));
    expect(trApprove.status).toBe(200);
    expect(trApprove.body.status).toBe("APPROVED");
    const trLineId = trApprove.body.lines[0].id;

    const trDispatch = await request(app)
      .post(`/api/v2/operations/transfers/${trId}/dispatch/`)
      .set("Authorization", `Token ${fx.requester.token}`)
      .set("X-Organization-ID", String(fx.orgId));
    expect(trDispatch.status).toBe(200);
    expect(trDispatch.body.status).toBe("DISPATCHED");

    // Short delivery without reason must fail atomically
    const badReceive = await request(app)
      .post(`/api/v2/operations/transfers/${trId}/receive/`)
      .set("Authorization", `Token ${fx.requester.token}`)
      .set("X-Organization-ID", String(fx.orgId))
      .send({
        lines: [{ transfer_line: trLineId, received_quantity: "6.000" }],
      });
    expect(badReceive.status).toBe(400);

    // Short delivery with reason succeeds
    const goodReceive = await request(app)
      .post(`/api/v2/operations/transfers/${trId}/receive/`)
      .set("Authorization", `Token ${fx.requester.token}`)
      .set("X-Organization-ID", String(fx.orgId))
      .send({
        lines: [
          {
            transfer_line: trLineId,
            received_quantity: "6.000",
            discrepancy_reason: "Two bags damaged in transit",
          },
        ],
      });
    expect(goodReceive.status).toBe(200);
    expect(goodReceive.body.status).toBe("RECEIVED_WITH_DISCREPANCY");
    expect(goodReceive.body.lines[0].received_quantity).toBe("6.000");
    expect(goodReceive.body.lines[0].discrepancy_reason).toBe("Two bags damaged in transit");
  });

  it("handles controlled stock adjustments and opening-stock CSV + JSON imports", async () => {
    // Opening stock CSV upload (with UTF-8 BOM)
    const csvContent = "\uFEFFsku,quantity\nCEM-001,25\n";
    const csvRes = await request(app)
      .post("/api/v2/operations/opening-stock-imports/")
      .set("Authorization", `Token ${fx.manager.token}`)
      .set("X-Organization-ID", String(fx.orgId))
      .field("location", String(fx.sourceId))
      .field("reference", "OPEN-CSV-1")
      .field("idempotency_key", "open-csv-key-1")
      .attach("file", Buffer.from(csvContent, "utf8"), "opening.csv");
    expect(csvRes.status).toBe(201);
    expect(csvRes.body.lines[0]).toEqual({
      product: fx.productId,
      sku: "CEM-001",
      name: "Cement",
      quantity: "25.000",
    });

    // Idempotent JSON retry with same key & payload returns same import
    const retryRes = await request(app)
      .post("/api/v2/operations/opening-stock-imports/")
      .set("Authorization", `Token ${fx.manager.token}`)
      .set("X-Organization-ID", String(fx.orgId))
      .send({
        location: fx.sourceId,
        reference: "OPEN-CSV-1",
        idempotency_key: "open-csv-key-1",
        rows: [{ product: fx.productId, quantity: "25.000" }],
      });
    expect(retryRes.status).toBe(201);
    expect(retryRes.body.id).toBe(csvRes.body.id);

    // Second opening import for same product/branch fails
    const secondOpen = await request(app)
      .post("/api/v2/operations/opening-stock-imports/")
      .set("Authorization", `Token ${fx.manager.token}`)
      .set("X-Organization-ID", String(fx.orgId))
      .send({
        location: fx.sourceId,
        reference: "OPEN-2",
        idempotency_key: "open-key-2",
        rows: [{ product: fx.productId, quantity: "10.000" }],
      });
    expect(secondOpen.status).toBe(400);

    // Stock adjustment request + independent approval
    const adjCreate = await request(app)
      .post("/api/v2/operations/adjustments/")
      .set("Authorization", `Token ${fx.requester.token}`)
      .set("X-Organization-ID", String(fx.orgId))
      .send({
        reference: "ADJ-100",
        location: fx.sourceId,
        reason: "Physical count variance",
        lines: [{ product: fx.productId, quantity_delta: "-2.000" }],
      });
    expect(adjCreate.status).toBe(201);
    const adjId = adjCreate.body.id;

    const adjApprove = await request(app)
      .post(`/api/v2/operations/adjustments/${adjId}/approve/`)
      .set("Authorization", `Token ${fx.manager.token}`)
      .set("X-Organization-ID", String(fx.orgId))
      .send({ review_note: "Count verified" });
    expect(adjApprove.status).toBe(200);
    expect(adjApprove.body.status).toBe("APPROVED");

    // Sale create + complete + 405 on PUT
    const saleCreate = await request(app)
      .post("/api/v2/operations/sales/")
      .set("Authorization", `Token ${fx.manager.token}`)
      .set("X-Organization-ID", String(fx.orgId))
      .send({
        location: fx.sourceId,
        reference: "SALE-100",
        lines: [{ product: fx.productId, quantity: "3.000", unit_price: "5000.00" }],
      });
    expect(saleCreate.status).toBe(201);
    const saleId = saleCreate.body.id;

    const putSale = await request(app)
      .put(`/api/v2/operations/sales/${saleId}/`)
      .set("Authorization", `Token ${fx.manager.token}`)
      .set("X-Organization-ID", String(fx.orgId))
      .send({});
    expect(putSale.status).toBe(405);

    const completeRes = await request(app)
      .post(`/api/v2/operations/sales/${saleId}/complete/`)
      .set("Authorization", `Token ${fx.manager.token}`)
      .set("X-Organization-ID", String(fx.orgId));
    expect(completeRes.status).toBe(200);
    expect(completeRes.body.status).toBe("COMPLETED");

    // Balance should be 25 - 2 - 3 = 20.000
    const stockRes = await request(app)
      .get("/api/v2/operations/stock/")
      .set("Authorization", `Token ${fx.manager.token}`)
      .set("X-Organization-ID", String(fx.orgId));
    expect(stockRes.body.results[0].quantity).toBe("20.000");
  });
});
