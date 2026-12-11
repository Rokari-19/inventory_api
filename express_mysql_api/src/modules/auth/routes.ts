import { Router } from "express";
import { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { z } from "zod";
import { getPool, isDuplicateEntryError } from "../../db/pool.js";
import { requireAuth } from "../../middleware/auth.js";
import { NotFound, PermissionDenied, ValidationError } from "../../utils/errors.js";
import { getPageNumber, paginate } from "../../utils/pagination.js";
import {
  generateAuthToken,
  hashPassword,
  validatePasswordStrength,
  verifyPassword,
} from "../../utils/password.js";
import { toBool } from "../../utils/serialize.js";

export const authRouter = Router();

const registerSchema = z.object({
  username: z
    .string({ required_error: "This field is required." })
    .min(1, "This field may not be blank.")
    .max(150, "Ensure this field has no more than 150 characters.")
    .regex(/^[\w.@+-]+$/, "Enter a valid username. This value may contain only letters, numbers, and @/./+/-/_ characters."),
  password: z.string({ required_error: "This field is required." }).min(1, "This field may not be blank."),
  email: z.string().email("Enter a valid email address.").max(254).optional().or(z.literal("")),
});

const loginSchema = z.object({
  username: z.string({ required_error: "Must include \"username\" and \"password\"." }).min(1),
  password: z.string({ required_error: "Must include \"username\" and \"password\"." }).min(1),
});

const setPasswordSchema = z.object({
  new_password: z.string({ required_error: "This field is required." }).min(1),
  current_password: z.string({ required_error: "This field is required." }).min(1),
});

const setUsernameSchema = z.object({
  new_username: z
    .string({ required_error: "This field is required." })
    .min(1)
    .max(150)
    .regex(/^[\w.@+-]+$/),
  current_password: z.string({ required_error: "This field is required." }).min(1),
});

const updateUserSchema = z.object({
  email: z.string().email("Enter a valid email address.").max(254).optional(),
  username: z
    .string()
    .min(1)
    .max(150)
    .regex(/^[\w.@+-]+$/)
    .optional(),
});

function serializeUser(row: RowDataPacket) {
  return {
    email: String(row.email ?? ""),
    id: Number(row.id),
    username: String(row.username),
  };
}

// POST /api/v1/users/ (Djoser user registration)
authRouter.post("/users", async (req, res, next) => {
  try {
    const parsed = registerSchema.parse(req.body);
    const email = parsed.email ?? "";
    const pwdErrors = validatePasswordStrength(parsed.password, {
      username: parsed.username,
      email,
    });
    if (pwdErrors.length > 0) {
      throw new ValidationError({ password: pwdErrors });
    }

    const passwordHash = await hashPassword(parsed.password);
    try {
      const [result] = await getPool().query<ResultSetHeader>(
        `INSERT INTO auth_user (username, email, password) VALUES (?, ?, ?)`,
        [parsed.username, email, passwordHash]
      );
      res.status(201).json({
        email,
        id: Number(result.insertId),
        username: parsed.username,
      });
    } catch (err) {
      if (isDuplicateEntryError(err)) {
        throw new ValidationError({ username: ["A user with that username already exists."] });
      }
      throw err;
    }
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/users/ (Djoser UserViewSet.list)
authRouter.get("/users", requireAuth, async (req, res, next) => {
  try {
    const page = getPageNumber(req);
    const pageSize = 50;
    const offset = (page - 1) * pageSize;

    const whereClause = req.user!.is_staff ? "" : "WHERE id = ?";
    const params = req.user!.is_staff ? [] : [req.user!.id];

    const [countRows] = await getPool().query<RowDataPacket[]>(
      `SELECT COUNT(*) AS cnt FROM auth_user ${whereClause}`,
      params
    );
    const count = Number(countRows[0].cnt);

    const [rows] = await getPool().query<RowDataPacket[]>(
      `SELECT id, username, email FROM auth_user ${whereClause} ORDER BY id ASC LIMIT ? OFFSET ?`,
      [...params, pageSize, offset]
    );
    res.json(paginate(req, count, page, rows.map(serializeUser), pageSize));
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/users/me/
authRouter.get("/users/me", requireAuth, async (req, res, next) => {
  try {
    const [rows] = await getPool().query<RowDataPacket[]>(
      `SELECT id, username, email FROM auth_user WHERE id = ? LIMIT 1`,
      [req.user!.id]
    );
    if (rows.length === 0) throw new NotFound();
    res.json(serializeUser(rows[0]));
  } catch (err) {
    next(err);
  }
});

// PUT / PATCH /api/v1/users/me/
authRouter.put("/users/me", requireAuth, async (req, res, next) => {
  try {
    const parsed = updateUserSchema.parse(req.body);
    if (parsed.email !== undefined) {
      await getPool().query(`UPDATE auth_user SET email = ? WHERE id = ?`, [
        parsed.email,
        req.user!.id,
      ]);
    }
    const [rows] = await getPool().query<RowDataPacket[]>(
      `SELECT id, username, email FROM auth_user WHERE id = ? LIMIT 1`,
      [req.user!.id]
    );
    res.json(serializeUser(rows[0]));
  } catch (err) {
    next(err);
  }
});

authRouter.patch("/users/me", requireAuth, async (req, res, next) => {
  try {
    const parsed = updateUserSchema.parse(req.body);
    if (parsed.email !== undefined) {
      await getPool().query(`UPDATE auth_user SET email = ? WHERE id = ?`, [
        parsed.email,
        req.user!.id,
      ]);
    }
    const [rows] = await getPool().query<RowDataPacket[]>(
      `SELECT id, username, email FROM auth_user WHERE id = ? LIMIT 1`,
      [req.user!.id]
    );
    res.json(serializeUser(rows[0]));
  } catch (err) {
    next(err);
  }
});

// DELETE /api/v1/users/me/
authRouter.delete("/users/me", requireAuth, async (req, res, next) => {
  try {
    const currentPassword = String(req.body?.current_password ?? "");
    const [rows] = await getPool().query<RowDataPacket[]>(
      `SELECT id, password FROM auth_user WHERE id = ? LIMIT 1`,
      [req.user!.id]
    );
    if (rows.length === 0) throw new NotFound();
    const ok = await verifyPassword(currentPassword, String(rows[0].password));
    if (!ok) {
      throw new ValidationError({ current_password: ["Invalid password."] });
    }
    await getPool().query(`DELETE FROM auth_user WHERE id = ?`, [req.user!.id]);
    res.status(204).send();
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/users/set_password/
authRouter.post("/users/set_password", requireAuth, async (req, res, next) => {
  try {
    const parsed = setPasswordSchema.parse(req.body);
    const [rows] = await getPool().query<RowDataPacket[]>(
      `SELECT id, username, email, password FROM auth_user WHERE id = ? LIMIT 1`,
      [req.user!.id]
    );
    if (rows.length === 0) throw new NotFound();
    const ok = await verifyPassword(parsed.current_password, String(rows[0].password));
    if (!ok) {
      throw new ValidationError({ current_password: ["Invalid password."] });
    }
    const pwdErrors = validatePasswordStrength(parsed.new_password, {
      username: String(rows[0].username),
      email: String(rows[0].email ?? ""),
    });
    if (pwdErrors.length > 0) {
      throw new ValidationError({ new_password: pwdErrors });
    }
    const newHash = await hashPassword(parsed.new_password);
    await getPool().query(`UPDATE auth_user SET password = ? WHERE id = ?`, [
      newHash,
      req.user!.id,
    ]);
    res.status(204).send();
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/users/set_username/
authRouter.post("/users/set_username", requireAuth, async (req, res, next) => {
  try {
    const parsed = setUsernameSchema.parse(req.body);
    const [rows] = await getPool().query<RowDataPacket[]>(
      `SELECT id, password FROM auth_user WHERE id = ? LIMIT 1`,
      [req.user!.id]
    );
    if (rows.length === 0) throw new NotFound();
    const ok = await verifyPassword(parsed.current_password, String(rows[0].password));
    if (!ok) {
      throw new ValidationError({ current_password: ["Invalid password."] });
    }
    try {
      await getPool().query(`UPDATE auth_user SET username = ? WHERE id = ?`, [
        parsed.new_username,
        req.user!.id,
      ]);
    } catch (err) {
      if (isDuplicateEntryError(err)) {
        throw new ValidationError({ new_username: ["A user with that username already exists."] });
      }
      throw err;
    }
    res.status(204).send();
  } catch (err) {
    next(err);
  }
});

// GET/PUT/PATCH /api/v1/users/:id/
authRouter.get("/users/:id", requireAuth, async (req, res, next) => {
  try {
    const targetId = Number.parseInt(req.params.id, 10);
    if (Number.isNaN(targetId)) throw new NotFound();
    if (!req.user!.is_staff && req.user!.id !== targetId) {
      throw new PermissionDenied();
    }
    const [rows] = await getPool().query<RowDataPacket[]>(
      `SELECT id, username, email FROM auth_user WHERE id = ? LIMIT 1`,
      [targetId]
    );
    if (rows.length === 0) throw new NotFound();
    res.json(serializeUser(rows[0]));
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/token/login/ (djoser.urls.authtoken)
authRouter.post("/token/login", async (req, res, next) => {
  try {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new ValidationError({
        non_field_errors: ["Unable to log in with provided credentials."],
      });
    }
    const { username, password } = parsed.data;
    const [rows] = await getPool().query<RowDataPacket[]>(
      `SELECT id, password, is_active FROM auth_user WHERE username = ? LIMIT 1`,
      [username]
    );
    if (rows.length === 0) {
      throw new ValidationError({
        non_field_errors: ["Unable to log in with provided credentials."],
      });
    }
    const userRow = rows[0];
    const valid = await verifyPassword(password, String(userRow.password));
    if (!valid || !toBool(userRow.is_active)) {
      throw new ValidationError({
        non_field_errors: ["Unable to log in with provided credentials."],
      });
    }

    const userId = Number(userRow.id);
    const [existingTokens] = await getPool().query<RowDataPacket[]>(
      `SELECT \`key\` FROM authtoken_token WHERE user_id = ? LIMIT 1`,
      [userId]
    );

    let key: string;
    if (existingTokens.length > 0) {
      key = String(existingTokens[0].key);
    } else {
      key = generateAuthToken();
      await getPool().query(
        `INSERT INTO authtoken_token (\`key\`, user_id) VALUES (?, ?)`,
        [key, userId]
      );
    }
    await getPool().query(`UPDATE auth_user SET last_login = CURRENT_TIMESTAMP(6) WHERE id = ?`, [
      userId,
    ]);

    res.status(200).json({ auth_token: key });
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/token/logout/ (djoser.urls.authtoken)
authRouter.post("/token/logout", requireAuth, async (req, res, next) => {
  try {
    await getPool().query(`DELETE FROM authtoken_token WHERE user_id = ?`, [req.user!.id]);
    res.status(204).send();
  } catch (err) {
    next(err);
  }
});
