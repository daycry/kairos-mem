// Text helpers shared by search (L6) and candidates (L7): normalization without accents, a small
// ES/EN stopword list and light roots, as in the custom-agents journal (port-journal-spec.md §12).
const STOPWORDS = new Set(('a al de del el la las lo los un una unos unas y o u e en con por para que se su sus es son ' +
  'the a an of to in on for and or is are be it this that no ni mas más pero como ya muy sin sobre entre hay ha he').split(' '));

export const normalize = text => String(text ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase();

// Light stemming: strips common plural and verb endings so «decidimos», «decidido» and «decide»
// share a root. Words of one character and stopwords never count.
export function root(word) {
  let value = word;
  for (const suffix of ['amientos', 'imientos', 'amiento', 'imiento', 'aciones', 'iciones', 'acion', 'icion', 'mente', 'ando', 'iendo',
    'amos', 'emos', 'imos', 'ados', 'idos', 'adas', 'idas', 'ado', 'ido', 'ada', 'ida', 'ing', 'ed', 'es', 's']) {
    if (value.length - suffix.length >= 3 && value.endsWith(suffix)) { value = value.slice(0, -suffix.length); break; }
  }
  return value;
}

export function tokens(text) {
  return (normalize(text).match(/[0-9a-z]+/g) ?? []).filter(word => word.length > 1 && !STOPWORDS.has(word));
}

export const roots = text => new Set(tokens(text).map(root));

export function jaccard(a, b) {
  if (!a.size && !b.size) return 0;
  let common = 0;
  for (const item of a) if (b.has(item)) common++;
  return common / (a.size + b.size - common);
}

// An excerpt of at most `max` characters around the first query root, on one line.
export function excerpt(text, queryRoots = new Set(), max = 240) {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  let start = 0;
  if (queryRoots.size) {
    const words = flat.split(' ');
    let offset = 0;
    for (const word of words) {
      const wordRoots = tokens(word).map(root);
      if (wordRoots.some(item => queryRoots.has(item))) { start = Math.max(0, offset - 60); break; }
      offset += word.length + 1;
    }
  }
  const slice = flat.slice(start, start + max - 2);
  return (start ? '…' : '') + slice.trimEnd() + '…';
}
