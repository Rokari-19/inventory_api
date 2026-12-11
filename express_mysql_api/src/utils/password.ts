import crypto from "node:crypto";
import { promisify } from "node:util";

const pbkdf2 = promisify(crypto.pbkdf2);

const PBKDF2_ITERATIONS = 600_000;
const SALT_BYTES = 16;
const KEY_LEN = 32;

const COMMON_PASSWORDS = new Set([
  "password",
  "12345678",
  "123456789",
  "qwerty123",
  "password1",
  "admin123",
  "letmein1",
  "welcome1",
  "iloveyou",
  "abc12345",
]);

/**
 * Hash password using Django's pbkdf2_sha256$<iterations>$<salt>$<base64_hash> format.
 * Supports verifying existing Django password hashes seamlessly as well.
 */
export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(SALT_BYTES).toString("base64url").slice(0, 22);
  const derived = await pbkdf2(password, salt, PBKDF2_ITERATIONS, KEY_LEN, "sha256");
  return `pbkdf2_sha256$${PBKDF2_ITERATIONS}$${salt}$${derived.toString("base64")}`;
}

export async function verifyPassword(password: string, encoded: string): Promise<boolean> {
  const parts = encoded.split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2_sha256") {
    return false;
  }
  const iterations = Number.parseInt(parts[1], 10);
  const salt = parts[2];
  const expectedB64 = parts[3];
  if (!Number.isFinite(iterations) || iterations <= 0 || !salt || !expectedB64) {
    return false;
  }
  const derived = await pbkdf2(password, salt, iterations, KEY_LEN, "sha256");
  const expectedBuf = Buffer.from(expectedB64, "base64");
  if (derived.length !== expectedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(derived, expectedBuf);
}

/**
 * Mirrors Django's default AUTH_PASSWORD_VALIDATORS:
 * - MinimumLengthValidator (8 chars)
 * - NumericPasswordValidator (cannot be entirely numeric)
 * - CommonPasswordValidator
 * - UserAttributeSimilarityValidator (basic username/email similarity)
 */
export function validatePasswordStrength(
  password: string,
  userAttrs?: { username?: string; email?: string }
): string[] {
  const errors: string[] = [];
  if (password.length < 8) {
    errors.push("This password is too short. It must contain at least 8 characters.");
  }
  if (/^\d+$/.test(password)) {
    errors.push("This password is entirely numeric.");
  }
  if (COMMON_PASSWORDS.has(password.toLowerCase())) {
    errors.push("This password is too common.");
  }
  const lower = password.toLowerCase();
  if (userAttrs?.username && userAttrs.username.length >= 3 && lower.includes(userAttrs.username.toLowerCase())) {
    errors.push("The password is too similar to the username.");
  }
  if (userAttrs?.email) {
    const emailLocal = userAttrs.email.split("@")[0];
    if (emailLocal && emailLocal.length >= 3 && lower.includes(emailLocal.toLowerCase())) {
      errors.push("The password is too similar to the email address.");
    }
  }
  return errors;
}

export function generateAuthToken(): string {
  return crypto.randomBytes(20).toString("hex"); // 40-char hex string matching DRF Token
}
