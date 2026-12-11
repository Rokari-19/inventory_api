import cors from "cors";
import { RequestHandler } from "express";
import helmet from "helmet";
import { env } from "../config/env.js";

export function createSecurityMiddleware(): RequestHandler[] {
  const frameguardAction =
    env.security.xFrameOptions.toUpperCase() === "SAMEORIGIN" ? "sameorigin" : "deny";

  const helmetMw = helmet({
    frameguard: { action: frameguardAction },
    noSniff: env.security.contentTypeNosniff,
    hsts:
      env.security.hstsSeconds > 0
        ? {
            maxAge: env.security.hstsSeconds,
            includeSubDomains: env.security.hstsIncludeSubdomains,
            preload: env.security.hstsPreload,
          }
        : false,
    contentSecurityPolicy: false, // Allow Swagger UI inline scripts
  });

  const corsMw = cors({
    origin: env.corsAllowAllOrigins
      ? true
      : (origin, callback) => {
          if (!origin || env.corsAllowedOrigins.includes(origin)) {
            callback(null, true);
          } else {
            callback(null, false);
          }
        },
    credentials: true,
    allowedHeaders: [
      "accept",
      "authorization",
      "content-type",
      "user-agent",
      "x-csrftoken",
      "x-requested-with",
      "x-organization-id",
    ],
  });

  return [helmetMw, corsMw];
}
