/**
 * Format Date / DATETIME(6) values as ISO-8601 UTC strings matching DRF DateTimeField.
 */
export function toIsoTimestamp(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    return value.toISOString();
  }
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? String(value) : d.toISOString();
}

/**
 * Format Date / DATE values as YYYY-MM-DD matching DRF DateField.
 */
export function toIsoDate(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    return value.toISOString().slice(0, 10);
  }
  const str = String(value);
  if (/^\d{4}-\d{2}-\d{2}/.test(str)) {
    return str.slice(0, 10);
  }
  const d = new Date(str);
  return Number.isNaN(d.getTime()) ? str : d.toISOString().slice(0, 10);
}

/**
 * Convert MySQL TINYINT(1) / boolean to JS boolean.
 */
export function toBool(value: unknown): boolean {
  return value === true || value === 1 || value === "1";
}
