import { createApp } from "./app.js";
import { env } from "./config/env.js";
import { closePool, getPool } from "./db/pool.js";

async function start() {
  // Verify DB connectivity on startup
  const pool = getPool();
  await pool.query("SELECT 1");

  const app = createApp();
  const server = app.listen(env.port, () => {
    console.log(`Inventory API (Express + TypeScript + MySQL) listening on port ${env.port}`);
  });

  const shutdown = async () => {
    server.close(async () => {
      await closePool();
      process.exit(0);
    });
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

start().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
