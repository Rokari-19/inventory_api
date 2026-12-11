import { Request } from "express";
import { PoolConnection, RowDataPacket } from "mysql2/promise";
import { getPool } from "../db/pool.js";
import { PermissionDenied } from "../utils/errors.js";
import { toBool } from "../utils/serialize.js";

export type QueryExecutor = Pick<PoolConnection, "query">;

export interface OrganizationRow {
  id: number;
  name: string;
  slug: string;
  is_active: boolean;
}

export interface MembershipRow {
  id: number;
  organization_id: number;
  user_id: number;
  role: string;
  is_active: boolean;
}

export interface LocationRow {
  id: number;
  organization_id: number;
  name: string;
  code: string;
  address: string;
  is_active: boolean;
}

export const ROLE = {
  OWNER: "OWNER",
  ADMIN: "ADMIN",
  MANAGER: "MANAGER",
  STOREKEEPER: "STOREKEEPER",
  SALES: "SALES",
  AUDITOR: "AUDITOR",
} as const;

export const MANAGER_ROLES = new Set<string>([ROLE.OWNER, ROLE.ADMIN, ROLE.MANAGER]);
export const STOCK_ROLES = new Set<string>([
  ROLE.OWNER,
  ROLE.ADMIN,
  ROLE.MANAGER,
  ROLE.STOREKEEPER,
]);
export const SALE_ROLES = new Set<string>([
  ROLE.OWNER,
  ROLE.ADMIN,
  ROLE.MANAGER,
  ROLE.STOREKEEPER,
  ROLE.SALES,
]);

export function parseOrganizationIdHeader(req: Request, missingMessage: string): number {
  const raw = req.headers["x-organization-id"];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value || !String(value).trim()) {
    throw new PermissionDenied(missingMessage);
  }
  const trimmed = String(value).trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new PermissionDenied("You do not have access to this organization.");
  }
  return Number.parseInt(trimmed, 10);
}

export async function resolveOrgAndMembership(
  req: Request,
  opts: { missingHeaderMessage?: string } = {}
): Promise<{ organization: OrganizationRow; membership: MembershipRow }> {
  if (!req.user) {
    throw new PermissionDenied("You do not have access to this organization.");
  }
  const orgId = parseOrganizationIdHeader(
    req,
    opts.missingHeaderMessage ?? "You do not have access to this organization."
  );

  const [rows] = await getPool().query<RowDataPacket[]>(
    `SELECT
       m.id AS m_id, m.organization_id AS m_org_id, m.user_id AS m_user_id,
       m.role AS m_role, m.is_active AS m_is_active,
       o.id AS o_id, o.name AS o_name, o.slug AS o_slug, o.is_active AS o_is_active
     FROM operations_membership m
     INNER JOIN operations_organization o ON o.id = m.organization_id
     WHERE m.user_id = ? AND m.organization_id = ? AND m.is_active = 1 AND o.is_active = 1
     LIMIT 1`,
    [req.user.id, orgId]
  );

  if (rows.length === 0) {
    throw new PermissionDenied("You do not have access to this organization.");
  }

  const r = rows[0];
  return {
    organization: {
      id: Number(r.o_id),
      name: String(r.o_name),
      slug: String(r.o_slug),
      is_active: toBool(r.o_is_active),
    },
    membership: {
      id: Number(r.m_id),
      organization_id: Number(r.m_org_id),
      user_id: Number(r.m_user_id),
      role: String(r.m_role),
      is_active: toBool(r.m_is_active),
    },
  };
}

export async function membershipFor(
  userId: number,
  organizationId: number,
  db: QueryExecutor = getPool()
): Promise<MembershipRow | null> {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT id, organization_id, user_id, role, is_active
     FROM operations_membership
     WHERE user_id = ? AND organization_id = ? AND is_active = 1
     LIMIT 1`,
    [userId, organizationId]
  );
  if (rows.length === 0) return null;
  const r = rows[0];
  return {
    id: Number(r.id),
    organization_id: Number(r.organization_id),
    user_id: Number(r.user_id),
    role: String(r.role),
    is_active: toBool(r.is_active),
  };
}

export async function accessibleLocations(
  userId: number,
  organizationId: number,
  db: QueryExecutor = getPool()
): Promise<LocationRow[]> {
  const membership = await membershipFor(userId, organizationId, db);
  if (!membership) return [];

  if (membership.role === ROLE.OWNER || membership.role === ROLE.ADMIN) {
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT id, organization_id, name, code, address, is_active
       FROM operations_location
       WHERE organization_id = ? AND is_active = 1
       ORDER BY name ASC`,
      [organizationId]
    );
    return rows.map(mapLocationRow);
  }

  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT l.id, l.organization_id, l.name, l.code, l.address, l.is_active
     FROM operations_location l
     INNER JOIN operations_membership_locations ml ON ml.location_id = l.id
     WHERE ml.membership_id = ? AND l.is_active = 1
     ORDER BY l.name ASC`,
    [membership.id]
  );
  return rows.map(mapLocationRow);
}

export function mapLocationRow(r: RowDataPacket): LocationRow {
  return {
    id: Number(r.id),
    organization_id: Number(r.organization_id),
    name: String(r.name),
    code: String(r.code),
    address: String(r.address ?? ""),
    is_active: toBool(r.is_active),
  };
}
