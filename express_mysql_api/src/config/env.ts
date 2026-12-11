import dotenv from "dotenv";
import path from "node:path";

dotenv.config({ path: path.resolve(process.cwd(), ".env"), override: false });

function parseBool(value: string | undefined, defaultValue: boolean): boolean {
  if (value === undefined || value.trim() === "") return defaultValue;
  const normalized = value.trim().toLowerCase();
  if (["true", "1", "yes", "on", "t"].includes(normalized)) return true;
  if (["false", "0", "no", "off", "f"].includes(normalized)) return false;
  throw new Error(`Invalid boolean env value: ${value}`);
}

function parseIntEnv(value: string | undefined, defaultValue: number): number {
  if (value === undefined || value.trim() === "") return defaultValue;
  const n = Number.parseInt(value, 10);
  if (Number.isNaN(n)) throw new Error(`Invalid integer env value: ${value}`);
  return n;
}

export const env = {
  nodeEnv: process.env.NODE_ENV ?? "development",
  port: parseIntEnv(process.env.PORT, 8000),
  appSecret: process.env.APP_SECRET ?? "unsafe-development-key-change-me",

  db: {
    host: process.env.DB_HOST ?? "127.0.0.1",
    port: parseIntEnv(process.env.DB_PORT, 3306),
    user: process.env.DB_USER ?? "root",
    password: process.env.DB_PASS ?? "",
    database: process.env.DB_NAME ?? "inventory_api_mysql",
    testDatabase: process.env.DB_TEST_NAME ?? "inventory_api_mysql_test",
    connectionLimit: parseIntEnv(process.env.DB_CONNECTION_LIMIT, 15),
  },

  corsAllowAllOrigins: parseBool(process.env.CORS_ALLOW_ALL_ORIGINS, false),
  corsAllowedOrigins: (process.env.CORS_ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),

  security: {
    xFrameOptions: process.env.X_FRAME_OPTIONS ?? "DENY",
    contentTypeNosniff: parseBool(process.env.SECURE_CONTENT_TYPE_NOSNIFF, true),
    hstsSeconds: parseIntEnv(process.env.SECURE_HSTS_SECONDS, 0),
    hstsIncludeSubdomains: parseBool(process.env.SECURE_HSTS_INCLUDE_SUBDOMAINS, false),
    hstsPreload: parseBool(process.env.SECURE_HSTS_PRELOAD, false),
  },

  rateLimit: {
    anonPerHour: parseIntEnv(process.env.RATE_LIMIT_ANON_PER_HOUR, 30),
    userPerHour: parseIntEnv(process.env.RATE_LIMIT_USER_PER_HOUR, 1200),
  },
};
