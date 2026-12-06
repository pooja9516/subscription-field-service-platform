/**
 * Typed application errors. Services throw these; the central error handler
 * turns them into the uniform JSON error response. Services never deal with
 * HTTP directly; the status code is a property of the error type.
 */
export type ErrorCode =
  | 'VALIDATION_ERROR'
  | 'BAD_REQUEST'
  | 'UNAUTHENTICATED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'PAYLOAD_TOO_LARGE'
  | 'TOO_MANY_REQUESTS'
  | 'BUSINESS_RULE_VIOLATION'
  | 'SERVICE_UNAVAILABLE'
  | 'PAYMENT_PROVIDER_ERROR'
  | 'INTERNAL_ERROR';

export interface ErrorDetail {
  path?: string;
  location?: 'body' | 'query' | 'params' | 'headers';
  message: string;
}

export class AppError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: ErrorCode,
    message: string,
    public readonly details?: ErrorDetail[] | Record<string, unknown>,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

/** 400 – request data failed validation. */
export class ValidationError extends AppError {
  constructor(details: ErrorDetail[], message = 'Request validation failed') {
    super(400, 'VALIDATION_ERROR', message, details);
  }
}

/** 400 – request is malformed in a way that is not a field validation issue. */
export class BadRequestError extends AppError {
  constructor(message: string) {
    super(400, 'BAD_REQUEST', message);
  }
}

/** 401 – missing/invalid credentials. Message is deliberately generic. */
export class UnauthenticatedError extends AppError {
  constructor(message = 'Authentication required') {
    super(401, 'UNAUTHENTICATED', message);
  }
}

/** 403 – authenticated but the role is not allowed to perform this action. */
export class ForbiddenError extends AppError {
  constructor(message = 'You do not have permission to perform this action') {
    super(403, 'FORBIDDEN', message);
  }
}

/** 404 – does not exist, or exists outside the caller's scope (no existence leak). */
export class NotFoundError extends AppError {
  constructor(resource = 'Resource') {
    super(404, 'NOT_FOUND', `${resource} not found`);
  }
}

/** 409 – conflicts with current state (duplicate, stale version, wrong status). */
export class ConflictError extends AppError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(409, 'CONFLICT', message, details);
  }
}

/** 429 – rate limit exceeded. */
export class TooManyRequestsError extends AppError {
  constructor(message = 'Too many requests, please try again later') {
    super(429, 'TOO_MANY_REQUESTS', message);
  }
}

/** 502 – the external payment provider failed or is unreachable; safe to retry. */
export class PaymentProviderError extends AppError {
  constructor(message = 'The payment provider is currently unavailable, please try again') {
    super(502, 'PAYMENT_PROVIDER_ERROR', message);
  }
}

/** 422 – well-formed request that breaks a business rule. */
export class BusinessRuleError extends AppError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(422, 'BUSINESS_RULE_VIOLATION', message, details);
  }
}
