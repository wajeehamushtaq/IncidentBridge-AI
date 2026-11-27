/** Standard error codes. See docs/specifications/README.md. */
export const ERROR_CODES = [
  'VALIDATION_ERROR',
  'UNAUTHENTICATED',
  'FORBIDDEN',
  'NOT_FOUND',
  'CONFLICT',
  'INVALID_TRANSITION',
  'POLICY_DENIED',
  'PRECONDITION_FAILED',
  'DEPENDENCY_UNAVAILABLE',
  'INTERNAL',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export interface ErrorDetail {
  code: ErrorCode;
  message: string;
  reasons?: string[];
  field?: string;
}

export type Result<T> = { ok: true; data: T } | { ok: false; error: ErrorDetail };

export const ok = <T>(data: T): Result<T> => ({ ok: true, data });

export const fail = <T = never>(code: ErrorCode, message: string, reasons?: string[]): Result<T> => ({
  ok: false,
  error: reasons && reasons.length > 0 ? { code, message, reasons } : { code, message },
});

/** Thrown inside application code. Entry points convert it into a failed Result. */
export class AppError extends Error {
  readonly code: ErrorCode;
  readonly reasons: string[];

  constructor(code: ErrorCode, message: string, reasons: string[] = []) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.reasons = reasons;
  }

  toDetail(): ErrorDetail {
    return this.reasons.length > 0
      ? { code: this.code, message: this.message, reasons: this.reasons }
      : { code: this.code, message: this.message };
  }
}

/** Turns any thrown value into a safe ErrorDetail. Internal details are never leaked to callers. */
export const toErrorDetail = (err: unknown): ErrorDetail =>
  err instanceof AppError ? err.toDetail() : { code: 'INTERNAL', message: 'An unexpected error occurred.' };
