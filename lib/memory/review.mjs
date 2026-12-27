// `kairos-mem memory review`: the memories that Kairos proposes to archive or to look at again (Kairos 0.12.0), and what
// the person decides about each one. Nothing is decided here without the id of one proposal.
import { readBinding } from '../binding.mjs';
import { fetchAuthMe, mayInProject, serverFields } from '../authme.mjs';
import { ContractError, usage } from '../errors.mjs';
import { getJson, postJson } from '../kairos-api.mjs';
import { t } from '../lang.mjs';
import { redact } from '../redact.mjs';
import { scrubMessage } from '../secrets.mjs';
import { credentialFor, isExpired } from '../tokens.mjs';
import { visible } from './team.mjs';

export const ACTIONS = ['accept', 'snooze', 'reject'];
const STATUSES = ['open', 'snoozed', 'accepted', 'rejected'];
const KINDS = ['archive', 'review'];  // Kairos can add more: this version does not know what accepting them does
const ID = /^\w[\w-]{0,199}$/;

// The project in Kairos, after asking it what this session can do there: it may have been updated since the login. The
// list shows titles, so it needs `read` too.
async function connect(root, needed, { env, fetcher, now, secrets }) {
  const binding = readBinding(root);
  if (!binding) throw usage('memory review needs the Kairos binding in .kairos/project.json: run kairos-mem setup --url URL --project ID --yes');
  const credential = credentialFor(binding.resource, env);
  if (!credential) throw new ContractError('not_logged_in', `there is no session for ${binding.resource}: run kairos-mem login`);
  secrets.push(credential.token);
  if (isExpired(credential, now())) throw new ContractError('expired', 'the session expired: run kairos-mem login');
  const answer = await fetchAuthMe(credential, { env, fetcher });
  if (answer.answer.features?.review !== true) throw new ContractError('rejected', 'this Kairos has no review of memories: it needs Kairos 0.12.0 or later');
  const missing = needed.find(permission => !mayInProject(answer, binding.project_id, permission));
  if (missing) {
    const { permissions } = serverFields(answer, binding.project_id);
    throw new ContractError('insufficient_scope', permissions?.length
      ? `there is no ${missing} permission in the project ${binding.project_id}: run kairos-mem login, or ask for the permission`
      : `the session does not reach the project ${binding.project_id}: run kairos-mem login and tick it on the consent page`);
  }
  return { credential, path: `/v1/projects/${encodeURIComponent(binding.project_id)}/review`, clean: text => redact(scrubMessage(visible(String(text ?? '')), [credential.token])).replace(/\s+/g, ' ').trim() };
}

const word = value => typeof value === 'string' && /^[a-z_]{1,40}$/.test(value) ? value : null;
const date = value => typeof value === 'string' && /^\d{4}-\d\d-\d\d/.test(value) && Number.isFinite(Date.parse(value)) ? value.slice(0, 40).replace(/[^\dTZ:.+-]/g, '') : null;
const unreadable = () => new ContractError('transient', 'Kairos answered with something that cannot be read', { httpStatus: 200 });

// The days without use after which Kairos proposes a memory. With 0 it proposes nothing, not even what was snoozed. Null if it does not say it.
const afterDays = page => Number.isInteger(page?.archive_after_days) && page.archive_after_days >= 0 ? page.archive_after_days : null;

// `entry_id`: the entry of this computer that is that memory, which `memory show` opens.
export async function reviewList(store, root, { status = 'open', limit = 50, cursor } = {}, context) {
  if (!STATUSES.includes(status)) throw usage(`--status must be ${STATUSES.join(', ')}`);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw usage('--limit must be an integer from 1 to 100');
  const { credential, path, clean } = await connect(root, ['read', 'validate'], context);
  const page = await getJson(credential, `${path}?${new URLSearchParams({ status, limit: String(limit), ...(cursor ? { cursor } : {}) })}`, { fetcher: context.fetcher });
  if (!Array.isArray(page?.items)) throw unreadable();
  const valid = page.items.filter(item => typeof item?.id === 'string' && ID.test(item.id) && typeof item.item_id === 'string').slice(0, limit), items = valid.filter(item => KINDS.includes(item.kind));
  const wanted = new Set(items.map(item => item.item_id)), here = new Map(), readOne = store.reader();
  if (wanted.size) for (const record of store.index().values()) {
    const entry = readOne(record);
    if (wanted.has(entry?.sync?.item_id)) here.set(entry.sync.item_id, entry.id);
  }
  return {
    items: items.map(item => ({ id: item.id, kind: word(item.kind), status: word(item.status), item_id: clean(item.item_id).slice(0, 200), ...(here.has(item.item_id) ? { entry_id: here.get(item.item_id) } : {}),
      title: clean(item.title).slice(0, 200), validation_status: word(item.validation_status), reason: word(item.reason), created_at: date(item.created_at), snoozed_until: date(item.snoozed_until) })),
    next_cursor: page.has_more === true && /^[\w.~=+/-]{1,2000}$/.test(page.next_cursor) ? page.next_cursor : null, measured_since: date(page.measured_since), left_out: valid.length - items.length,
    archive_after_days: afterDays(page),
  };
}

export async function reviewDecide(root, { action, id, days }, context) {
  if (!ID.test(id ?? '')) throw usage(`memory review ${action} takes the id of one proposal, from kairos-mem memory review`);
  if (days !== undefined && action !== 'snooze') throw usage('--days only goes with snooze');
  if (days !== undefined && (days < 1 || days > 365)) throw usage('--days must be an integer from 1 to 365');
  const { credential, path } = await connect(root, ['validate'], context);
  let done;
  try {
    done = await postJson(credential, `${path}/${id}`, { action, ...(days === undefined ? {} : { snooze_days: days }) }, { fetcher: context.fetcher, timeoutMs: 12000 });
  } catch (error) {
    const { httpStatus, serverCode } = error, extra = { httpStatus, serverCode };
    if (httpStatus === 404) throw new ContractError('rejected', `there is no proposal ${id} in this project any more: Kairos withdraws it when the memory is used again`, extra);
    if (serverCode === 'review_stale') throw new ContractError('rejected', 'nothing changed: that memory was validated, cited or replaced since it was proposed', extra);
    if (serverCode === 'review_conflict') throw new ContractError('rejected', 'someone already decided something else about that proposal: look at it with kairos-mem memory review', extra);
    if (error.code === 'uncertain') throw new ContractError('uncertain', action === 'snooze'
      ? 'nobody knows whether Kairos got the decision: look at it with kairos-mem memory review --status snoozed before repeating it, because each snooze counts its days again from now'
      : 'nobody knows whether Kairos got the decision: run the same command again, repeating it changes nothing', extra);
    throw error;
  }
  if (done?.id !== id) throw new ContractError('uncertain', 'Kairos answered something else: look at the proposal with kairos-mem memory review', { httpStatus: 200 });
  let off = false;
  if (action === 'snooze') try { off = afterDays(await getJson(credential, `${path}?limit=1`, { fetcher: context.fetcher })) === 0; } catch { /* the decision is already saved */ }
  return { id, action, kind: word(done.kind), status: word(done.status), snoozed_until: date(done.snoozed_until), ...(off ? { archive_after_days: 0 } : {}) };
}

const day = value => value?.slice(0, 10) ?? '—';
const proposal = kind => kind === 'archive' ? t('archive it', 'archivarla') : t('is it still valid?', '¿sigue valiendo?');

const OFF = () => t('This Kairos does not propose anything new now, so what you snooze does not come back by itself: look at it with `kairos-mem memory review --status snoozed`.', 'Este Kairos no propone nada nuevo ahora, así que lo que pospongas no vuelve solo: míralo con `kairos-mem memory review --status snoozed`.');

export function listText({ items, next_cursor: next, measured_since: since, left_out: left, archive_after_days: days }, status = 'open') {
  if (!items.length && !next && !left) return (days === 0 ? t('nothing to review: this Kairos does not propose anything new now', 'nada que revisar: este Kairos no propone nada nuevo ahora') : since ? t('nothing to review', 'nada que revisar') : t('nothing to review: Kairos has not measured yet how much the memories of this project are used', 'nada que revisar: Kairos aún no ha medido cuánto se usan las memorias de este proyecto')) + '\n';
  const lines = items.map(item => `- ${day(item.created_at)} · ${proposal(item.kind)} · ${item.title || t('(no title)', '(sin título)')}${item.validation_status === 'validated' ? ` · ${t('validated', 'validada')}` : ''}${item.snoozed_until ? ` · ${t('until', 'hasta')} ${day(item.snoozed_until)}` : ''}\n  ${t('proposal', 'propuesta')} ${item.id} · ${t('memory', 'memoria')} ${item.entry_id ?? item.item_id}`);
  if (left) lines.push(t(`${left} more of a kind that this version does not know: update kairos-mem, or look at them in the portal`, `${left} más de un tipo que esta versión no conoce: actualiza kairos-mem, o míralas en el portal`));
  if (items.length && ['open', 'snoozed'].includes(status)) lines.push(t('Kairos only proposes: nothing changes until you decide with `kairos-mem memory review accept|snooze|reject PROPOSAL`.', 'Kairos solo propone: nada cambia hasta que decidas con `kairos-mem memory review accept|snooze|reject PROPUESTA`.'));
  if (days === 0 && items.length && ['open', 'snoozed'].includes(status)) lines.push(OFF());
  if (next) lines.push(t(`There are more: add --cursor ${next}`, `Hay más: añade --cursor ${next}`));
  return lines.join('\n') + '\n';
}

export function decisionText({ id, action, kind, status, snoozed_until: until, archive_after_days: days }) {
  // Of another kind, or with another state than the one of that decision, nobody knows here what it did.
  if (!KINDS.includes(kind) || status !== { accept: 'accepted', snooze: 'snoozed', reject: 'rejected' }[action]) {
    return t(`${id}: Kairos recorded it as ${status ?? '—'}. Look at it in the portal\n`, `${id}: Kairos lo ha anotado como ${status ?? '—'}. Míralo en el portal\n`);
  }
  if (action === 'snooze' && days === 0) return `${id}: ${t('snoozed', 'pospuesta')}${until ? ` ${t('until', 'hasta el')} ${day(until)}` : ''}. ${OFF()}\n`;
  if (action === 'snooze') return t(`${id}: Kairos will ask again${until ? ` from ${day(until)}` : ' later'}\n`, `${id}: Kairos volverá a preguntar${until ? ` a partir del ${day(until)}` : ' más adelante'}\n`);
  if (action === 'reject') return t(`${id}: rejected, the memory stays as it was\n`, `${id}: rechazada, la memoria se queda como estaba\n`);
  return kind === 'archive'
    ? t(`${id}: archived in Kairos. It is hidden here from the next sync, and comes back if someone unarchives it in the portal\n`, `${id}: archivada en Kairos. Aquí se oculta en la próxima sincronización, y vuelve si alguien la desarchiva en el portal\n`)
    : t(`${id}: it is still valid\n`, `${id}: sigue valiendo\n`);
}
