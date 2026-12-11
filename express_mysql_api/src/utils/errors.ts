export type ErrorDetail = string | string[] | Record<string, unknown>;

export class ApiError extends Error {
  public readonly statusCode: number;
  public readonly detail: ErrorDetail;

  constructor(statusCode: number, detail: ErrorDetail, message?: string) {
    super(message ?? (typeof detail === "string" ? detail : "API Error"));
    this.statusCode = statusCode;
    this.detail = detail;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class ValidationError extends ApiError {
  constructor(detail: ErrorDetail = "Invalid input.") {
    super(400, detail);
  }
}

export class NotAuthenticated extends ApiError {
  constructor(detail = "Authentication credentials were not provided.") {
    super(401, { detail });
  }
}

export class AuthenticationFailed extends ApiError {
  constructor(detail = "Invalid token.") {
    super(401, { detail });
  }
}

export class PermissionDenied extends ApiError {
  constructor(detail = "You do not have permission to perform this action.") {
    super(403, { detail });
  }
}

export class NotFound extends ApiError {
  constructor(detail = "Not found.") {
    super(404, { detail });
  }
}

export class MethodNotAllowed extends ApiError {
  constructor(method: string) {
    super(405, { detail: `Method "${method}" not allowed.` });
  }
}

export class Throttled extends ApiError {
  public readonly retryAfterSeconds: number;

  constructor(retryAfterSeconds: number) {
    super(429, {
      detail: `Request was throttled. Expected available in ${retryAfterSeconds} seconds.`,
    });
    this.retryAfterSeconds = retryAfterSeconds;
  }
}
