import { NextFunction, Request, Response } from "express";
import multer from "multer";
import { ZodError } from "zod";
import { ApiError, Throttled } from "../utils/errors.js";

function formatZodError(err: ZodError): Record<string, string[]> | string[] {
  const fieldErrors: Record<string, string[]> = {};
  const nonField: string[] = [];

  for (const issue of err.issues) {
    if (issue.path.length === 0) {
      nonField.push(issue.message);
    } else {
      const key = String(issue.path[0]);
      if (!fieldErrors[key]) fieldErrors[key] = [];
      fieldErrors[key].push(issue.message);
    }
  }

  if (nonField.length > 0 && Object.keys(fieldErrors).length === 0) {
    return nonField;
  }
  if (nonField.length > 0) {
    fieldErrors.non_field_errors = nonField;
  }
  return fieldErrors;
}

export function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction
): void {
  if (err instanceof ApiError) {
    if (err instanceof Throttled) {
      res.setHeader("Retry-After", String(err.retryAfterSeconds));
    }
    const payload =
      typeof err.detail === "string"
        ? err.statusCode === 400
          ? [err.detail]
          : { detail: err.detail }
        : err.detail;
    res.status(err.statusCode).json(payload);
    return;
  }

  if (err instanceof ZodError) {
    res.status(400).json(formatZodError(err));
    return;
  }

  if (err instanceof multer.MulterError) {
    if (err.code === "LIMIT_FILE_SIZE") {
      res.status(400).json({ file: ["CSV uploads are limited to 5 MB."] });
      return;
    }
    res.status(400).json({ file: [err.message] });
    return;
  }

  if (err instanceof SyntaxError && "body" in err) {
    res.status(400).json({ detail: "JSON parse error - malformed request body." });
    return;
  }

  console.error("Unhandled error:", err);
  res.status(500).json({ detail: "Internal server error." });
}
