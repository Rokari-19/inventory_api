import { Pool } from "mysql2/promise";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import {
  createUserWithToken,
  resetTestDatabase,
  setupTestDatabase,
  teardownTestDatabase,
} from "./helpers.js";

describe("Legacy Core endpoints (/api/v1/)", () => {
  let pool: Pool;
  let token: string;
  const app = createApp();

  beforeAll(async () => {
    pool = await setupTestDatabase();
  });

  beforeEach(async () => {
    await resetTestDatabase(pool);
    const user = await createUserWithToken(pool, "coreuser");
    token = user.token;
  });

  afterAll(async () => {
    await teardownTestDatabase();
  });

  it("supports supplier & item lifecycle preserving exact fields and 202 on PUT", async () => {
    const supCreate = await request(app)
      .post("/api/v1/add-supplier/")
      .set("Authorization", `Token ${token}`)
      .send({
        supplier_name: "Dangote Cement",
        supplier_email: "sales@dangote.example",
        supplier_phone: 801234567,
        items: [],
      });
    expect(supCreate.status).toBe(201);
    expect(supCreate.body).toEqual({
      id: expect.any(Number),
      supplier_name: "Dangote Cement",
      supplier_email: "sales@dangote.example",
      supplier_phone: 801234567,
      get_absolute_url: "/dangote-cement/",
      items: [],
      supplier_slug: "dangote-cement",
    });

    const itemCreate = await request(app)
      .post("/api/v1/add-to-inventory/")
      .set("Authorization", `Token ${token}`)
      .send({
        name: "Portland Cement",
        desc: "50kg bag",
        price: "4500.50",
        quantity: 100,
        supplier: ["Dangote Cement"],
      });
    expect(itemCreate.status).toBe(201);
    expect(itemCreate.body).toEqual({
      id: expect.any(Number),
      name: "Portland Cement",
      desc: "50kg bag",
      price: "4500.50",
      quantity: 100,
      supplier: ["Dangote Cement"],
      date_added: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      get_absolute_url: "/portland-cement/",
    });

    const allItems = await request(app)
      .get("/api/v1/all-items/")
      .set("Authorization", `Token ${token}`);
    expect(allItems.status).toBe(200);
    expect(Array.isArray(allItems.body)).toBe(true); // unpaginated
    expect(allItems.body).toHaveLength(1);

    const allSuppliers = await request(app)
      .get("/api/v1/all-suppliers/")
      .set("Authorization", `Token ${token}`);
    expect(allSuppliers.status).toBe(200);
    expect(Array.isArray(allSuppliers.body)).toBe(true);
    expect(allSuppliers.body[0].items).toEqual(["Portland Cement"]);

    const itemPut = await request(app)
      .put("/api/v1/items/portland-cement/")
      .set("Authorization", `Token ${token}`)
      .send({
        name: "Portland Cement",
        desc: "Updated 50kg bag",
        price: "4600.00",
        quantity: 95,
        supplier: ["Dangote Cement"],
      });
    expect(itemPut.status).toBe(202);
    expect(itemPut.body.price).toBe("4600.00");

    const supPut = await request(app)
      .put("/api/v1/supply/dangote-cement/")
      .set("Authorization", `Token ${token}`)
      .send({
        supplier_name: "Dangote Cement",
        supplier_email: "orders@dangote.example",
        supplier_phone: 801234568,
        items: ["Portland Cement"],
      });
    expect(supPut.status).toBe(202);
    expect(supPut.body.supplier_email).toBe("orders@dangote.example");

    const itemDel = await request(app)
      .delete("/api/v1/items/portland-cement/")
      .set("Authorization", `Token ${token}`);
    expect(itemDel.status).toBe(204);

    const itemAfterDel = await request(app)
      .get("/api/v1/items/portland-cement/")
      .set("Authorization", `Token ${token}`);
    expect(itemAfterDel.status).toBe(404);
  });
});
