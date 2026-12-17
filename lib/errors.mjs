// Typed errors of the CLI contract v1 (contracts/cli/v1). The exit code of each code is fixed
// in exit-codes.json; this module reads it so the code and the contract cannot drift.
import { readFileSync } from 'node:fs';

const EXIT = JSON.parse(readFileSync(new URL('../contracts/cli/v1/exit-codes.json', import.meta.url), 'utf8'));
export const CONTRACT = EXIT.contract;
export const EXIT_CODES = Object.freeze({ ...EXIT.errors });

export class ContractError extends Error {
  constructor(code, message, { httpStatus, serverCode, retryAfter } = {}) {
    super(message);
    if (!Object.hasOwn(EXIT_CODES, code)) throw new TypeError(`unknown contract error code ${code}`);
    this.code = code;
    this.httpStatus = httpStatus;
    this.serverCode = serverCode;
    this.retryAfter = retryAfter;
  }

  get exitCode() { return EXIT_CODES[this.code]; }

  // The stdout object of error.schema.json. `secrets` are scrubbed from the message as a last
  // line of defence: no message is ever built from a token, but none may ever carry one.
  toJSON(secrets = []) {
    let message = String(this.message || this.code);
    for (const secret of secrets) if (secret) message = message.split(secret).join('[redacted]');
    const error = { code: this.code, message };
    if (Number.isInteger(this.httpStatus) && this.httpStatus >= 100 && this.httpStatus <= 599) error.http_status = this.httpStatus;
    if (typeof this.serverCode === 'string' && this.serverCode) error.server_code = this.serverCode;
    if (this.code === 'transient' && Number.isFinite(this.retryAfter) && this.retryAfter >= 0) error.retry_after = this.retryAfter;
    return { error };
  }
}

export const usage = message => new ContractError('usage', message);

// The internal error of the redaction engine (privacy.mjs, from the 0.4 client): a code only, no
// text from the input, so a refusal never echoes what it refused.
export class KairosError extends Error {
  constructor(code) {
    super(/^[a-z0-9_]{1,80}$/.test(code) ? code : 'operation_failed');
    this.name = 'KairosError';
    this.code = this.message;
  }
}
export function fail(code) { throw new KairosError(code); }
