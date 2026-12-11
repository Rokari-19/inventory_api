import { Decimal } from "decimal.js";
import { ValidationError } from "./errors.js";

export type DecimalInput = string | number | Decimal;

/**
 * Parse a decimal value strictly, rejecting NaN, Infinity, booleans, or invalid strings.
 */
export function parseDecimal(value: unknown, fieldName?: string): Decimal {
  if (
    value === null ||
    value === undefined ||
    typeof value === "boolean" ||
    (typeof value !== "string" && typeof value !== "number" && !(value instanceof Decimal))
  ) {
    throw new ValidationError(
      fieldName ? { [fieldName]: ["A valid number is required."] } : "A valid number is required."
    );
  }
  const str = typeof value === "string" ? value.trim() : String(value);
  if (str === "") {
    throw new ValidationError(
      fieldName ? { [fieldName]: ["A valid number is required."] } : "A valid number is required."
    );
  }
  try {
    const d = new Decimal(str);
    if (!d.isFinite()) {
      throw new Error("Non-finite decimal");
    }
    return d;
  } catch {
    throw new ValidationError(
      fieldName ? { [fieldName]: ["A valid number is required."] } : "A valid number is required."
    );
  }
}

/**
 * Validate max_digits and decimal_places to match DRF DecimalField behavior.
 */
export function validateDecimalBounds(
  value: unknown,
  opts: {
    maxDigits: number;
    decimalPlaces: number;
    minValue?: number | string;
    fieldName?: string;
  }
): Decimal {
  const d = parseDecimal(value, opts.fieldName);
  const rounded = d.toDecimalPlaces(opts.decimalPlaces, Decimal.ROUND_HALF_UP);
  // Check if input had more decimal places than allowed (DRF rejects excessive fractional digits)
  if (!d.equals(rounded)) {
    const msg = `Ensure that there are no more than ${opts.decimalPlaces} decimal places.`;
    throw new ValidationError(opts.fieldName ? { [opts.fieldName]: [msg] } : msg);
  }
  const intDigits = d.abs().trunc().toFixed(0).replace(/^0+/, "").length;
  const maxIntDigits = opts.maxDigits - opts.decimalPlaces;
  if (intDigits > maxIntDigits) {
    const msg = `Ensure that there are no more than ${opts.maxDigits} digits in total.`;
    throw new ValidationError(opts.fieldName ? { [opts.fieldName]: [msg] } : msg);
  }
  if (opts.minValue !== undefined) {
    const minD = new Decimal(opts.minValue);
    if (d.lt(minD)) {
      const msg = `Ensure this value is greater than or equal to ${opts.minValue}.`;
      throw new ValidationError(opts.fieldName ? { [opts.fieldName]: [msg] } : msg);
    }
  }
  return d;
}

export function formatDecimal3(value: DecimalInput): string {
  return new Decimal(value).toFixed(3);
}

export function formatDecimal2(value: DecimalInput): string {
  return new Decimal(value).toFixed(2);
}

export function formatDecimalPlain(value: DecimalInput): string {
  // Matches Python str(Decimal("45.000")) -> "45.000" when stored as DECIMAL(16,3)
  return new Decimal(value).toFixed(3);
}

export { Decimal };
