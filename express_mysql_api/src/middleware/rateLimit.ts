import { NextFunction, Request, Response } from "express";
import { env } from "../config/env.js";
import { Throttled } from "../utils/errors.js";

interface Bucket {
  timestamps: number[];
}

const HOUR_MS = 60 * 60 * 1000;

export function createRateLimiter() {
  const buckets = new Map<string, Bucket>();

  return function rateLimiter(req: Request, _res: Response, next: NextFunction): void {
    // Allow disabling rate limits cleanly in automated test runs if configured to 0
    const isAuth = Boolean(req.user);
    const limit = isAuth ? env.rateLimit.userPerHour : env.rateLimit.anonPerHour;
    if (limit <= 0) {
      return next();
    }

    const key = isAuth ? `user:${req.user!.id}` : `anon:${req.ip ?? "unknown"}`;
    const now = Date.now();
    const cutoff = now - HOUR_MS;

    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { timestamps: [] };
      buckets.set(key, bucket);
    }

    bucket.timestamps = bucket.timestamps.filter((ts) => ts > cutoff);

    if (bucket.timestamps.length >= limit) {
      const oldest = bucket.timestamps[0];
      const retryAfter = Math.max(1, Math.ceil((oldest + HOUR_MS - now) / 1000));
      return next(new Throttled(retryAfter));
    }

    bucket.timestamps.push(now);
    next();
  };
}
