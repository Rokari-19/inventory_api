import { NextFunction, Request, Response } from "express";
import { RowDataPacket } from "mysql2/promise";
import { getPool } from "../db/pool.js";
import { AuthenticationFailed, NotAuthenticated } from "../utils/errors.js";
import { toBool } from "../utils/serialize.js";

export interface AuthenticatedUser {
  id: number;
  username: string;
  email: string;
  is_active: boolean;
  is_staff: boolean;
  is_superuser: boolean;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
    }
  }
}

/**
 * Populates req.user if Authorization: Token <key> is provided.
 * Mirrors DRF TokenAuthentication:
 * - Missing Authorization header -> req.user remains undefined (allows AllowAny endpoints).
 * - Malformed Token header or invalid/inactive token -> 401 AuthenticationFailed.
 */
export async function authenticateRequest(
  req: Request,
  _res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader) {
      return next();
    }

    const parts = authHeader.trim().split(/\s+/);
    if (parts[0] !== "Token") {
      return next();
    }

    if (parts.length === 1) {
      throw new AuthenticationFailed("Invalid token header. No credentials provided.");
    }
    if (parts.length > 2) {
      throw new AuthenticationFailed("Invalid token header. Token string should not contain spaces.");
    }

    const tokenKey = parts[1];
    const [rows] = await getPool().query<RowDataPacket[]>(
      `SELECT u.id, u.username, u.email, u.is_active, u.is_staff, u.is_superuser
       FROM authtoken_token t
       INNER JOIN auth_user u ON u.id = t.user_id
       WHERE t.\`key\` = ?
       LIMIT 1`,
      [tokenKey]
    );

    if (rows.length === 0) {
      throw new AuthenticationFailed("Invalid token.");
    }

    const row = rows[0];
    if (!toBool(row.is_active)) {
      throw new AuthenticationFailed("User inactive or deleted.");
    }

    req.user = {
      id: Number(row.id),
      username: String(row.username),
      email: String(row.email ?? ""),
      is_active: true,
      is_staff: toBool(row.is_staff),
      is_superuser: toBool(row.is_superuser),
    };
    next();
  } catch (err) {
    next(err);
  }
}

export function requireAuth(req: Request, _res: Response, next: NextFunction): void {
  if (!req.user) {
    return next(new NotAuthenticated());
  }
  next();
}
