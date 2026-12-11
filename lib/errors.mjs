export class KairosError extends Error {
  constructor(code, { retryAfter } = {}) {
    super(/^[a-z0-9_]{1,80}$/.test(code) ? code : 'operation_failed');
    this.name = 'KairosError';
    this.code = this.message;
    if (retryAfter !== undefined) this.retryAfter = retryAfter;
  }
}

export function fail(code) { throw new KairosError(code); }
export function diagnostic(error) {
  return error instanceof KairosError ? error.code : 'operation_failed';
}

export const isLimitCode = code => ['rate_limited', 'quota_exceeded', 'too_many_streams'].includes(code);
