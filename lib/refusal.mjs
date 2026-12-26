// Why Kairos refused a tool, and what it means for whoever called it.
import { ContractError } from './errors.mjs';
import { MAX_RETRY_AFTER } from './http.mjs';
import { serverCodeOf } from './secrets.mjs';

// The stable code decides when it comes (`_meta` of a result with `isError`); up to
// Kairos 0.7.0 there is none, and only the text says it. With a code the text is never read: it may repeat what was sent.
export const CODE_KEY = 'kairos/code';
const PREFIX = '^(?:Error executing tool [a-z_]+: )?';
const TEXTS = [
  [new RegExp(PREFIX + 'Memory service temporarily unavailable$'), 'service_unavailable'],
  [new RegExp(PREFIX + 'The store is busy; retry shortly$'), 'store_busy'],
  [new RegExp(PREFIX + 'The store took too long to answer; retry shortly$'), 'store_timeout'],
  [/capture is disabled/i, 'capture_disabled'],
  [/conflicting event or version/i, 'conflict'],
];
export const codeOfText = text => TEXTS.find(([pattern]) => pattern.test(text))?.[1];
const textOf = result => result?.content?.find?.(item => typeof item?.text === 'string' && item.text.trim())?.text;

// Refusals that say nothing about what was sent: the same call may work later.
const LATER = new Set(['service_unavailable', 'store_busy', 'store_timeout', 'rate_limited', 'quota_exceeded', 'too_many_streams']);

// The error of a result with `isError`. `scrub` cleans the text, which comes from the server. A write that found the
// service unavailable may have been stored (its answer was lost behind the MCP): `uncertain`, as with a cut.
export function refusalOf(result, { write = false, scrub = text => text } = {}) {
  const data = result?.structuredContent, text = textOf(result);
  const message = text ?? (typeof data?.error?.message === 'string' ? data.error.message : 'refused');
  const serverCode = serverCodeOf(result?._meta?.[CODE_KEY]) ?? codeOfText(message) ?? [data?.error?.code, data?.code, data?.error_code].map(serverCodeOf).find(Boolean);
  const wait = /\bretry_after=(\d{1,9})\b/.exec(message);
  const code = !LATER.has(serverCode) ? 'rejected' : write && serverCode === 'service_unavailable' ? 'uncertain' : 'transient';
  return new ContractError(code, scrub(message), { serverCode, ...(wait && code === 'transient' ? { retryAfter: Math.min(MAX_RETRY_AFTER, Number(wait[1])) } : {}) });
}
