// Text helpers shared by search (L6) and candidates (L7): normalization without accents, a small
// ES/EN stopword list and light roots, as in the custom-agents journal (port-journal-spec.md §12).
const STOPWORDS = new Set(('a al de del el la las lo los un una unos unas y o u e en con por para que se su sus es son ' +
  'the a an of to in on for and or is are be it this that no ni mas más pero como ya muy sin sobre entre hay ha he').split(' '));

const NOT_ASCII = /[^\x00-\x7f]/;
export function normalize(value) {
  const text = String(value ?? '');
  if (!NOT_ASCII.test(text)) return text.toLowerCase();
  return text.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().normalize('NFC');
}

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

// Scripts written without spaces, and Korean, which joins its particles to the word: there a word is
// each pair of letters, so a search finds it inside a longer one.
const JOINED = '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\u30fc\\p{Script=Hangul}\\p{Script=Thai}\\p{Script=Lao}\\p{Script=Khmer}\\p{Script=Myanmar}';
// Not the marks that make an emoji of a sign: «⚠️Migrar» has the word «migrar».
const WORDS = new RegExp(`[${JOINED}]+|(?:(?![${JOINED}\\ufe00-\\ufe0f\\p{Me}])[\\p{L}\\p{M}\\p{N}])+`, 'gu');
const isJoined = new RegExp(`^[${JOINED}]`, 'u');

// A text already normalized in words, but with a text without spaces in one piece.
const pieces = flat => flat.match(NOT_ASCII.test(flat) ? WORDS : /[0-9a-z]+/g) ?? [];

// The words of a text already normalized, with the ones that say nothing.
function words(flat) {
  return pieces(flat).flatMap(word => {
    if (!isJoined.test(word)) return [word];
    const letters = [...word];
    return letters.length < 3 ? [word] : letters.slice(1).map((letter, index) => letters[index] + letter);
  });
}
const says = word => (word.length > 1 || isJoined.test(word)) && !STOPWORDS.has(word);

export const tokens = text => words(normalize(text)).filter(says);

export const roots = text => new Set(tokens(text).map(root));

// As 1.3 split a text, if it found enough words in it. The fingerprint of a candidate came from them
// until 1.4, and one that was already decided must not come back as new.
export function earlierRoots(text, enough) {
  const before = new Set((normalize(text).match(/[0-9a-z]+/g) ?? []).filter(says).map(root));
  return before.size >= enough ? before : roots(text);
}

const FEW = 16;
const isLetter = item => isJoined.test(item) && [...item].length === 1;  // no pair is one letter

// What to look for in a query. One with only short or common words («the», «C») is about them, as they are.
export function queryRoots(query) {
  const found = roots(query);
  return found.size ? found : new Set(words(normalize(query)));
}

// Which of the wanted roots a text has. `common`: they are of common words, which otherwise do not
// count, not even for a root like the one of «sonido», which is «son».
export function rootFinder(wanted, { common = false } = {}) {
  const joined = [...wanted].filter(item => isJoined.test(item)), others = new Set([...wanted].filter(item => !isJoined.test(item)));
  // In a script without spaces, a root is in a text if its letters are: there is no word to split.
  // Many pairs are looked for in one pass, by the number that their two units make.
  const pairs = new Map(joined.length > FEW ? joined.filter(item => item.length === 2).map(item => [item.charCodeAt(0) * 65536 + item.charCodeAt(1), item]) : []);
  const alone = pairs.size ? joined.filter(item => item.length !== 2) : joined;
  const known = new Map();
  return text => {
    const flat = normalize(text), have = new Set(alone.filter(item => flat.includes(item)));
    if (pairs.size && NOT_ASCII.test(flat)) {
      for (let index = 1, before = flat.charCodeAt(0); index < flat.length; index++) {
        const unit = flat.charCodeAt(index), item = pairs.get(before * 65536 + unit);
        if (item !== undefined) have.add(item);
        before = unit;
      }
    }
    // A root is always the start of its word, so a text without those letters is not split, which is
    // most of the time of a search in a big memory. With many roots, looking for each one takes longer.
    if (!others.size || (others.size <= FEW && ![...others].some(item => flat.includes(item)))) return have;
    for (const word of pieces(flat)) {
      let value = known.get(word);
      if (value === undefined) known.set(word, value = common ? word : says(word) ? root(word) : '');
      if (others.has(value)) have.add(value);
    }
    return have;
  };
}

export function jaccard(a, b) {
  if (!a.size && !b.size) return 0;
  let common = 0;
  for (const item of a) if (b.has(item)) common++;
  return common / (a.size + b.size - common);
}

// Where a pair of letters is in a word as it was written.
function placeOf(word, pair) {
  const at = normalize(word).indexOf(pair);
  let place = 0, seen = 0;
  for (const letter of word) {
    if (seen >= at) break;
    seen += normalize(letter).length; place += letter.length;
  }
  return place;
}

// An excerpt of at most `max` characters around the first query root, on one line.
export function excerpt(text, queryRoots = new Set(), max = 240) {
  const flat = String(text ?? '').normalize('NFC').replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  let start = 0;
  if (queryRoots.size) {
    const words = flat.split(' '), letters = [...queryRoots].filter(isLetter);
    let offset = 0;
    for (const word of words) {
      const hit = tokens(word).map(root).find(item => queryRoots.has(item)) ?? letters.find(item => normalize(word).includes(item));
      if (hit !== undefined) { start = Math.max(0, offset + (isJoined.test(hit) ? placeOf(word, hit) : 0) - 60); break; }
      offset += word.length + 1;
    }
  }
  const slice = flat.slice(start, start + max - 2);
  return (start ? '…' : '') + slice.trimEnd() + '…';
}
