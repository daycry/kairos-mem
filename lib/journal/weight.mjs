// How much a captured session says. The store keeps it in its index, so that the context can choose
// among thousands of sessions without opening them.
export const LISTS = ['decisiones', 'pendientes', 'tareas_cambiadas', 'commits', 'ficheros_tocados', 'marcadores_cerrados'];

export const PLACEHOLDER = 0;  // no summary beyond the default and no list at all
export const COUNTS_ONLY = 1;  // a count of turns: true, but of no use as context
// Only files changed in the working tree when it closed: with uncommitted work every session has
// those, even one that did nothing.
export const FILES_ONLY = 2;
export const TELLS = 3;        // something was said in it, or a summary was written

export function sessionWeight(entry) {
  const journal = entry.data?.journal ?? {}, title = entry.title ?? '';
  const has = key => (journal[key] ?? []).length > 0;
  if (journal.resultado || journal.resumen_previo || LISTS.some(key => key !== 'ficheros_tocados' && has(key))) return TELLS;
  // What the deterministic summary adds after its base: nothing or ': 2 turno(s)…'. Any other title was written.
  const base = [`Sesión sobre ${journal.iniciativa}`, 'Sesión sin iniciativa', 'Sesión de trabajo',
    `Session about ${journal.iniciativa}`, 'Session without an initiative', 'Work session'].find(item => title === item || title.startsWith(`${item}: `));
  const rest = base === undefined ? null : title.slice(base.length);
  if (title && !/^(: (\d+ (turno|turn)\(s\)|\d+ (decisión|pendiente|decision|pending)|(ficheros tocados|files changed): ).*)?$/.test(rest ?? '-')) return TELLS;
  if (has('ficheros_tocados')) return FILES_ONLY;
  return rest ? COUNTS_ONLY : PLACEHOLDER;
}
