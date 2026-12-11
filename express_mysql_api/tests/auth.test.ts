import { Pool } from "mysql2/promise";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { resetTestDatabase, setupTestDatabase, teardownTestDatabase } from "./helpers.js";

describe("Auth endpoints (/api/v1/users/ and /api/v1/token/)", () => {
  let pool: Pool;
  const app = createApp();

  beforeAll(async () => {
    pool = await setupTestDatabase();
  });

  beforeEach(async () => {
    await resetTestDatabase(pool);
  });

  afterAll(async () => {
    await teardownTestDatabase();
  });

  it("registers user, logs in for token, reads /users/me/, changes password, and logs out", async () => {
    const regRes = await request(app)
      .post("/api/v1/users/")
      .send({ username: "alice", email: "alice@example.com", password: "StrongPassword123!" });
    expect(regRes.status).toBe(201);
    expect(regRes.body).toEqual({
      email: "alice@example.com",
      id: expect.any(Number),
      username: "alice",
    });

    const loginRes = await request(app)
      .post("/api/v1/token/login/")
      .send({ username: "alice", password: "StrongPassword123!" });
    expect(loginRes.status).toBe(200);
    expect(loginRes.body.auth_token).toMatch(/^[a-f0-9]{40}$/);

    const token = loginRes.body.auth_token;

    const meRes = await request(app)
      .get("/api/v1/users/me/")
      .set("Authorization", `Token ${token}`);
    expect(meRes.status).toBe(200);
    expect(meRes.body).toEqual({
      id: regRes.body.id,
      username: "alice",
      email: "alice@example.com",
    });

    const listRes = await request(app)
      .get("/api/v1/users/")
      .set("Authorization", `Token ${token}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body).toHaveProperty("count", 1);
    expect(listRes.body.results).toHaveLength(1);

    const pwdRes = await request(app)
      .post("/api/v1/users/set_password/")
      .set("Authorization", `Token ${token}`)
      .send({ current_password: "StrongPassword123!", new_password: "AnotherStrongPassword99!" });
    expect(pwdRes.status).toBe(204);

    const logoutRes = await request(app)
      .post("/api/v1/token/logout/")
      .set("Authorization", `Token ${token}`);
    expect(logoutRes.status).toBe(204);

    const afterLogout = await request(app)
      .get("/api/v1/users/me/")
      .set("Authorization", `Token ${token}`);
    expect(afterLogout.status).toBe(401);
  });

  it("rejects unauthenticated requests and invalid tokens with 401", async () => {
    const noAuth = await request(app).get("/api/v1/all-items/");
    expect(noAuth.status).toBe(401);
    expect(noAuth.body).toEqual({ detail: "Authentication credentials were not provided." });

    const badToken = await request(app)
      .get("/api/v1/all-items/")
      .set("Authorization", "Token invalidtoken123");
    expect(badToken.status).toBe(401);
    expect(badToken.body).toEqual({ detail: "Invalid token." });
  });
});
