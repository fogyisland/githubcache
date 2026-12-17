export class AppError extends Error {
  constructor(
    public readonly code: string,
    public readonly httpStatus: number,
    message: string,
    public readonly retryAfter?: number,
  ) {
    super(message);
    this.name = this.constructor.name;
  }
}

export class ValidationError extends AppError {
  constructor(message: string) {
    super('VALIDATION_ERROR', 400, message);
  }
}

export class AuthError extends AppError {
  constructor(message: string) {
    super('AUTH_ERROR', 401, message);
  }
}

export class NotFoundError extends AppError {
  constructor(message: string, status = 404) {
    super('NOT_FOUND', status, message);
  }
}

export class RateLimitError extends AppError {
  constructor(message: string, retryAfterSeconds: number) {
    super('RATE_LIMITED', 429, message, retryAfterSeconds);
  }
}

export class GitHubError extends AppError {
  constructor(code: string, status: number, message: string) {
    super(code, status, message);
  }
}

export class GitHubUnavailable extends AppError {
  /**
   * Earliest time at which a retry can succeed (e.g. the soonest token
   * rate-limit reset). `null` when unknown (no tokens configured at all):
   * callers should then wait for the pool to notify instead of polling.
   */
  public readonly retryAt: Date | null;
  constructor(message: string, retryAt: Date | null = null) {
    super('GITHUB_UNAVAILABLE', 503, message);
    this.retryAt = retryAt;
  }
}
