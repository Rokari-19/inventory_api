import express from "express";
import { authenticateRequest } from "./middleware/auth.js";
import { errorHandler } from "./middleware/errorHandler.js";
import { createRateLimiter } from "./middleware/rateLimit.js";
import { createSecurityMiddleware } from "./middleware/security.js";
import { authRouter } from "./modules/auth/routes.js";
import { coreRouter } from "./modules/core/routes.js";
import { operationsRouter } from "./modules/operations/routes.js";
import { createDocsRouter } from "./docs/openapi.js";
import { NotFound } from "./utils/errors.js";

export function createApp() {
  const app = express();

  app.set("strict routing", false);
  app.use(...createSecurityMiddleware());
  app.use(express.json({ limit: "2mb" }));
  app.use(express.urlencoded({ extended: true }));

  // Docs (AllowAny)
  app.use("/api/v1", createDocsRouter());

  // Auth & throttling
  app.use(authenticateRequest);
  app.use(createRateLimiter());

  // API v1: Djoser auth + legacy core
  app.use("/api/v1", authRouter);
  app.use("/api/v1", coreRouter);

  // API v2: Multi-branch operations
  app.use("/api/v2/operations", operationsRouter);

  // 404 handler
  app.use((_req, _res, next) => {
    next(new NotFound("Not found."));
  });

  app.use(errorHandler);
  return app;
}
