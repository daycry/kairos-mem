// The language of the messages and of the texts of a new entry. JSON keys, codes and contracts do
// not change with it. KAIROS_MEM_LANG, then `language` in ~/.kairos/config.json, then the system:
// Spanish there is Spanish, and any other language is English.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { kairosHome } from './paths.mjs';

const known = value => { const code = typeof value === 'string' ? value.trim().toLowerCase() : ''; return code === 'es' || code === 'en' ? code : null; };

function systemLanguage() {
  let locale = process.platform === 'win32' ? '' : process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || '';
  if (!locale) { try { locale = Intl.DateTimeFormat().resolvedOptions().locale; } catch { locale = ''; } }
  return /^es([-_.@]|$)/i.test(locale) ? 'es' : 'en';
}

function configured(home) {
  try { return known(JSON.parse(readFileSync(join(home, 'config.json'), 'utf8').replace(/^\uFEFF/, '')).language); } catch { return null; }
}

const byHome = new Map();
export function language() {
  const forced = known(process.env.KAIROS_MEM_LANG);
  if (forced) return forced;
  const home = kairosHome();
  if (!byHome.has(home)) byHome.set(home, configured(home) ?? systemLanguage());
  return byHome.get(home);
}

export const entriesText = n => language() === 'es' ? `${n} entrada(s)` : `${n} ${n === 1 ? 'entry' : 'entries'}`;

export const t = (en, es, lang = language()) => lang === 'es' ? es : en;
