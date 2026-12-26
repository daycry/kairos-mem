// `kairos-mem memory view`: the memory of the project as local web pages, only to read.
// It listens on 127.0.0.1 alone and answers only GET. The link it prints works once and becomes a
// cookie, so another user of the machine who sees the command line cannot follow it. The pages
// carry no script: the policy forbids any, and all the text of the memory is escaped.
import { createServer } from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { basename } from 'node:path';
import { KINDS } from '../store.mjs';
import { lineSafe } from '../journal/select.mjs';
import { cleanEntry, redact } from '../redact.mjs';
import { entriesText, language, t } from '../lang.mjs';
import { ContractError } from '../errors.mjs';
import { searchLocal, timeline, validateQuery } from './search.mjs';

export const IDLE_MS = 30 * 60 * 1000;
const PAGE = 50, BODY_MAX = 65536;

const html = text => lineSafe(String(text ?? '')).replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`);
// The body keeps its lines.
const block = text => String(text ?? '').split(/\r?\n/).map(html).join('\n');
const same = (a, b) => { const [x, y] = [a, b].map(value => createHash('sha256').update(String(value ?? '')).digest()); return timingSafeEqual(x, y); };
const when = iso => {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  const two = value => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}`;
};

const kindName = kind => ({ session: t('session', 'sesión'), decision: t('decision', 'decisión'), lesson: t('lesson', 'lección'), milestone: t('milestone', 'hito'),
  relation: t('relation', 'relación'), note: t('note', 'nota'), summary: t('summary', 'resumen') })[kind] ?? kind;
const statusName = status => ({ observed: t('observed', 'observada'), unverified: t('unverified', 'sin verificar'), validated: t('validated', 'validada'),
  corrected: t('corrected', 'corregida') })[status] ?? status;

const STYLE = `
:root{color-scheme:light dark;--bg:#fbfaf7;--card:#fff;--ink:#22252b;--soft:#5d6470;--line:#dedbd2;--accent:#0b6e6e}
@media (prefers-color-scheme:dark){:root{--bg:#16181c;--card:#1e2126;--ink:#e6e6e3;--soft:#a0a6b1;--line:#33373f;--accent:#6cc9c4}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,sans-serif}
header,main{max-width:60rem;margin:0 auto;padding:1rem}
header{border-bottom:1px solid var(--line)}
h1{font-size:1.25rem;margin:0}h2{font-size:1rem;margin:1.5rem 0 .5rem}h3{font-size:1.25rem;margin:0 0 .25rem;overflow-wrap:anywhere}
a{color:var(--accent)}a:focus-visible,input:focus-visible,select:focus-visible,button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.soft{color:var(--soft);font-size:.875rem;overflow-wrap:anywhere}
form{display:flex;flex-wrap:wrap;gap:.75rem;align-items:end;margin:0 0 1rem}
label{display:grid;gap:.25rem;font-size:.875rem}label.wide{flex:1 1 16rem}label.check{display:flex;align-items:center;gap:.4rem;min-height:2.5rem}
input,select,button{font:inherit;color:inherit;background:var(--card);border:1px solid var(--line);border-radius:.4rem;padding:.4rem .6rem;min-height:2.5rem}
label.check input{min-height:0}button{background:var(--accent);color:var(--bg);border-color:var(--accent);cursor:pointer}
ul.entries{list-style:none;margin:0;padding:0}
ul.entries li{background:var(--card);border:1px solid var(--line);border-radius:.5rem;padding:.6rem .8rem;margin:0 0 .5rem}
ul.entries a{font-weight:600;overflow-wrap:anywhere}li[aria-current]{border-color:var(--accent)!important}
pre{white-space:pre-wrap;overflow-wrap:anywhere;background:var(--card);border:1px solid var(--line);border-radius:.5rem;padding:.8rem;font:.875rem/1.5 ui-monospace,monospace}
nav{display:flex;justify-content:space-between;margin:1rem 0}
`;
const POLICY = `default-src 'none'; style-src 'sha256-${createHash('sha256').update(STYLE).digest('base64')}'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`;
const HEADERS = { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': POLICY, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store', 'Cross-Origin-Resource-Policy': 'same-origin', 'Cross-Origin-Opener-Policy': 'same-origin' };

const page = (title, content, project = '') => `<!doctype html>
<html lang="${language()}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${html(title)}</title><style>${STYLE}</style></head>
<body>${project}<main>${content}</main></body></html>
`;

const line = (item, current = false) => `<li${current ? ' aria-current="true"' : ''}><a href="/entry/${encodeURIComponent(item.id)}">${html(item.title)}</a>
<div class="soft">${[when(item.created_at), kindName(item.kind), statusName(item.validation_status), item.area,
    item.superseded_by && t('superseded', 'sustituida'), item.remote_deleted && t('deleted in Kairos', 'borrada en Kairos'), item.archived && t('archived in Kairos', 'archivada en Kairos')].filter(Boolean).map(html).join(' · ')}</div>
${item.excerpt ? `<div class="soft">${html(item.excerpt)}</div>` : ''}</li>`;
const list = items => `<ul class="entries">${items.join('')}</ul>`;

function projectHeader(store) {
  const { entries, last_entry_at: last } = store.stats();
  const name = store.partition?.root ? basename(store.partition.root) : store.dir;
  return `<header><h1><a href="/">${html(name)}</a></h1><div class="soft">${html(entriesText(entries))}${last ? ` · ${html(t('the last one of', 'la última del'))} ${when(last)}` : ''} · ${html(t('local memory, read only', 'memoria local, solo lectura'))}</div></header>`;
}

function listPage(store, params) {
  const text = name => (params.get(name) ?? '').trim().slice(0, 1000);
  const [q, file, since] = [text('q'), text('file'), text('since')];
  const kind = KINDS.includes(params.get('kind')) ? params.get('kind') : '', all = params.get('all') === '1';
  const number = /^\d{1,6}$/.test(params.get('page') ?? '') ? Number(params.get('page')) : 0;
  let items, more = false, note = '';
  try {
    if (q || file) {
      const query = validateQuery({ ...(q ? { query: q } : {}), ...(file ? { file } : {}), ...(kind ? { kind } : {}), ...(since ? { since } : {}), limit: PAGE, include_superseded: all });
      items = searchLocal(store, query).items;
      if (items.length === PAGE) note = t(`Only the first ${PAGE} results are shown: add words to narrow the search.`, `Solo se muestran los ${PAGE} primeros resultados: añade palabras para acotar la búsqueda.`);
    } else {
      if (since) validateQuery({ query: 'x', since });
      const records = store.list({ ...(kind ? { kind } : {}), ...(since ? { since } : {}), includeSuperseded: all }).filter(record => all || !record.unlisted);
      more = records.length > (number + 1) * PAGE;
      items = records.slice(number * PAGE, (number + 1) * PAGE).map(store.reader()).filter(Boolean)
        .map(entry => ({ ...entry, title: redact(entry.title), area: redact(entry.area), remote_deleted: entry.sync?.remote_deleted, archived: entry.sync?.remote_archived }));
    }
  } catch (error) {
    if (!(error instanceof ContractError)) throw error;
    items = []; note = error.message;
  }
  const go = target => { const next = new URLSearchParams(Object.entries({ kind, since, all: all ? '1' : '', page: target ? String(target) : '' }).filter(([, value]) => value)); return `/?${next}`; };
  const option = (value, label) => `<option value="${value}"${value === kind ? ' selected' : ''}>${html(label)}</option>`;
  const pages = [number > 0 && !q && !file ? `<a href="${html(go(number - 1))}" rel="prev">← ${html(t('Newer', 'Más recientes'))}</a>` : '<span></span>',
    more ? `<a href="${html(go(number + 1))}" rel="next">${html(t('Older', 'Más antiguas'))} →</a>` : ''].join('');
  return page(t('Memory of the project', 'Memoria del proyecto'), `<form action="/" method="get" role="search">
<label class="wide">${html(t('Search', 'Buscar'))}<input type="search" name="q" value="${html(q)}"></label>
<label class="wide">${html(t('File', 'Fichero'))}<input name="file" value="${html(file)}"></label>
<label>${html(t('Type', 'Tipo'))}<select name="kind">${option('', t('all', 'todos'))}${KINDS.map(value => option(value, kindName(value))).join('')}</select></label>
<label>${html(t('Since', 'Desde'))}<input type="date" name="since" value="${html(since)}"></label>
<label class="check"><input type="checkbox" name="all" value="1"${all ? ' checked' : ''}>${html(t('also superseded', 'también sustituidas'))}</label>
<button>${html(t('Search', 'Buscar'))}</button></form>
${note ? `<p role="status">${html(note)}</p>` : ''}${items.length ? list(items.map(item => line(item))) : `<p>${html(t('No entries.', 'No hay entradas.'))}</p>`}
<nav aria-label="${html(t('Pages', 'Páginas'))}">${pages}</nav>`, projectHeader(store));
}

function entryPage(store, id) {
  const stored = store.get(id);
  if (!stored) return null;
  const entry = cleanEntry(stored), journal = entry.data?.journal, body = (entry.body ?? '').slice(0, BODY_MAX);
  // The data of an entry can come from another program: a list that is not one must not hide the rest.
  const items = key => [].concat(journal[key] ?? []).filter(item => item !== null && item !== undefined);
  const part = (title, items) => items?.length ? `<h2>${html(title)}</h2><ul>${items.map(item => `<li>${html(String(item))}</li>`).join('')}</ul>` : '';
  const facts = [when(entry.created_at), kindName(entry.kind), statusName(entry.validation_status),
    entry.promoted && t(`promoted as ${entry.promoted}`, `promovida a ${entry.promoted === 'rule' ? 'regla' : 'flujo'}`), entry.area,
    journal?.runtime, entry.session_id && `${t('session', 'sesión')} ${entry.session_id}`, entry.sync?.remote_deleted && t('deleted in Kairos', 'borrada en Kairos'), entry.sync?.remote_archived && t('archived in Kairos', 'archivada en Kairos'), entry.id];
  const content = journal
    ? part(t('Decisions', 'Decisiones'), items('decisiones')) + part(t('Pending', 'Pendientes'), items('pendientes'))
      + part(t('Commits', 'Commits de la sesión'), items('commits').map(item => `${item.hash} ${item.titulo}`))
      + part(t('Tasks', 'Tareas'), items('tareas_cambiadas').map(item => item.texto ?? `${item.iniciativa} ${item.id}: ${item.antes} → ${item.ahora}`))
      + part(t('Changed files', 'Ficheros tocados'), items('ficheros_tocados').map(item => item.path ?? item))
      + part(t('Warnings', 'Avisos'), items('avisos'))
      + `<details><summary>${html(t('Whole text', 'Texto completo'))}</summary><pre>${block(body)}</pre></details>`
    : `<pre>${block(body)}</pre>${part(t('Files', 'Ficheros'), entry.files)}`;
  const command = rest => `kairos-mem memory ${rest}`;
  const commands = [command(`validate ${id}`), command(`correct ${id} --title "…" --body "…"`), command(`supersede ${id} --by ID`), command(`forget ${id} --confirm`)];
  const around = timeline(store, id).items.reverse();
  return page(entry.title, `<article><h3>${html(entry.title)}</h3><p class="soft">${facts.filter(Boolean).map(html).join(' · ')}</p>
${entry.superseded_by ? `<p>${html(t('Superseded by', 'Sustituida por'))} <a href="/entry/${encodeURIComponent(entry.superseded_by)}">${html(entry.superseded_by)}</a></p>` : ''}${content}</article>
<h2>${html(t('Before and after', 'Antes y después'))}</h2>${list(around.map(item => line({ ...item, excerpt: '' }, item.anchor)))}
<h2>${html(t('To change it, in the folder of the project', 'Para cambiarla, en la carpeta del proyecto'))}</h2><pre>${commands.map(html).join('\n')}</pre>`, projectHeader(store));
}

// `open()` gives the store as it is now: a session may close while the page is open.
export async function startView(open, { idleMs = IDLE_MS } = {}) {
  const key = randomBytes(32).toString('base64url'), session = randomBytes(32).toString('base64url');
  let used = false, timer, address, cookieName;
  const server = createServer((request, response) => {
    timer.refresh();
    const send = (status, text, headers = {}) => { response.writeHead(status, { ...HEADERS, ...headers }); response.end(request.method === 'HEAD' ? undefined : text); };
    const refuse = (status, text, headers) => send(status, page('kairos-mem', `<p>${html(text)}</p>`), headers);
    // Another name for this address (DNS rebinding) is another site.
    if (request.headers.host !== address) return refuse(403, t('Forbidden.', 'Prohibido.'));
    if (request.method !== 'GET' && request.method !== 'HEAD') return refuse(405, t('Read only.', 'Solo lectura.'), { Allow: 'GET, HEAD' });
    try {
      const url = new URL(request.url, `http://${address}`);
      const known = (request.headers.cookie ?? '').split(';').some(item => { const [name, value] = item.trim().split('='); return name === cookieName && same(value, session); });
      if (url.pathname === '/open' && same(url.searchParams.get('key'), key) && (known || !used)) {
        if (request.method === 'HEAD') return send(200);
        used = true;
        return send(303, '', { Location: '/', 'Set-Cookie': `${cookieName}=${session}; HttpOnly; SameSite=Strict; Path=/` });
      }
      if (!known) return refuse(403, t('This link has been used or is not valid. Run kairos-mem memory view again.', 'Este enlace ya se ha usado o no es válido. Vuelve a ejecutar kairos-mem memory view.'));
      if (url.pathname === '/') return send(200, listPage(open(), url.searchParams));
      const id = /^\/entry\/(km_[0-9A-HJKMNP-TV-Z]{26})$/.exec(url.pathname)?.[1], found = id && entryPage(open(), id);
      return found ? send(200, found) : refuse(404, t('Not found.', 'No encontrada.'));
    } catch { return refuse(500, t('The memory could not be read. Run kairos-mem doctor.', 'No se pudo leer la memoria. Ejecuta kairos-mem doctor.')); }
  });
  const closed = once(server, 'close');
  const close = () => { clearTimeout(timer); server.close(); server.closeAllConnections(); };
  timer = setTimeout(close, idleMs);
  try { server.listen(0, '127.0.0.1'); await once(server, 'listening'); }
  catch { clearTimeout(timer); throw new ContractError('transient', 'could not listen on 127.0.0.1'); }
  address = `127.0.0.1:${server.address().port}`;
  cookieName = `kairos_mem_${server.address().port}`;
  return { url: `http://${address}/open?key=${key}`, close, closed };
}
