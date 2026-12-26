import assert from 'node:assert/strict';
import test from 'node:test';
import { sanitizeText, setWindowForTests } from '../../lib/privacy.mjs';

// Random texts built from the pieces of every rule, as Kairos measures its server (test_privacy_cost.py, seed 20261218).
// A text repeats a short unit made of a head (what a rule starts on), openers (what leaves a word, a string or a line
// open) and filler, with a piece of the whole pool now and then. The generator is not Python's, so the texts are not
// the server's: the families are.
const HEADS = [
  'password=', 'password: ', 'token=', 'API_TOKEN=', 'api_key="', "secret='", 'passwd = ', 'Set-Item ',
  'Set-Item -Path Env:API_TOKEN -Value ', 'Set-Content Env:DB_PASS ', 'New-Item -Path Env: -Name DB_PASS -Value ',
  ';set -x API_TOKEN ', ';setx API_TOKEN ', ';SET API_TOKEN ', 'set "API_TOKEN=', 'set API_TOKEN=', 'ENV API_TOKEN ',
  'ARG DB_PASS ', 'export DB_PASS=', 'setenv API_TOKEN ', '<password>', '<entry key="password">',
  '<add key="DB_PASS" value="', '<property name="token">', 'key="password" ', 'mysql -h a -u b ', 'mysql db -p',
  '/usr/bin/mysql -e "x" -p', 'sshpass -p', 'docker login -p', 'machine h login ', 'Authorization: Digest ',
  'Authorization: Basic ', 'Authorization: AWS4-HMAC-SHA256 ', 'Authorization: SharedKeyLite ', '-pass pass:',
  'curl -u a:', 'localhost:5432:db:user:', 'a:1:b:c:', 'TODO:1:fix:', 'os.environ["DB_PASS"] = ',
  "setenv('DB_PASS', ", 'ENV.fetch("API_TOKEN") ', '${env:API_TOKEN} = ', '--password ', '-Dpassword=', '<<EOF\n',
  '"password": ', '- token: ', 'token:\n  ', 'secret: |\n  ', 'postgres://u:', 'Bearer ', 'eyJ', 'AKIA', '<private>',
  '[REDACTED]', '${X}',
];
const OPENERS = [
  '"', "'", '`', '`"', "`'", '\\"', "\\'", '\\\\"', '"""', '$(', '${', '$(cat f)', '`a`', '<a>', '</a>', '<a/>', '<!--',
  '-->', '<![CDATA[', ']]>', '/>', '>', '<', '=', ':', ',', ';', '|', '&', ' ', '　', ' ', '\n', '\r\n',
  '\t', '\\n', '{', '}', '[', ']', '(', ')', '-x ', '-Value ', '-Value:', 'Env:', '/M ', ' ', '  ', '<<A\n', 'A\n',
  '\t'.repeat(64), ' '.repeat(200),
];
const FILLERS = ['a', 'x ', 'abc', '12', 'word ', 'foo=bar ', '_', '.', 'name=', 'Secret ', 'hunter2 '];
// One head of every family of rules, and the openers that leave something open: the first texts are every head with
// every one of them, so that no rule is left out by chance.
const CORE_HEADS = [
  'password=', 'password: ', 'api_key="', 'Set-Item -Path Env:API_TOKEN -Value ', 'Set-Item ', ';set -x API_TOKEN ',
  ';setx API_TOKEN ', ';SET API_TOKEN ', 'set "API_TOKEN=', 'ENV API_TOKEN ', 'password=${X}', '<password>',
  '<entry key="password">', '<add key="DB_PASS" value="', 'mysql db -p', 'sshpass -p', 'machine h login ',
  'Authorization: Digest ', 'Authorization: Basic ', '-pass pass:', 'curl -u a:', 'localhost:5432:db:user:',
  'os.environ["DB_PASS"] = ', "setenv('DB_PASS', ", 'token:\n  ', '<<EOF\n', 'postgres://u:', 'Bearer ',
];
const HOT_OPENERS = [
  '"', "'", '`', '`"', '\\"', '\\\\"', '$(', '${', '$(cat f)', '<a>', '<!--', '<![CDATA[', '\n', ' ',
  '"' + ' '.repeat(64), "'" + ' \t'.repeat(32),
];
// Runs of blanks as long as the text, after a head and an open string (CWE-1333: a pattern that backtracks over a run).
const RUNS = [' ', '\t', ' \t', ' ', '\r\n '];
// Characters and words that switch rules on: every text starts with them, so that a short text does not skip a rule
// that a long one runs.
const GATES = ':=<[(${</ -p -pass password set SET ENV ARG fetch -\n';
const SEED = 20261218;
const COUNT = 460;

function generator(seed) {
  let state = (seed >>> 0) || 1;
  const next = () => {
    state ^= state << 13; state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5; state >>>= 0;
    return state / 4294967296;
  };
  return { random: next, choice: list => list[Math.floor(next() * list.length)], below: count => Math.floor(next() * count) };
}

export function randomCostTexts(seed, count, size) {
  const pool = [...HEADS, ...OPENERS, ...FILLERS];
  const core = CORE_HEADS.length;
  const texts = [];
  for (let index = 0; index < count; index++) {
    // Each text has its own generator, so that the text of a size starts as the text of another size does.
    const draw = generator(Math.imul(seed, 1000003) + index * 7919 + 1);
    let unit;
    if (index < core * HOT_OPENERS.length) {
      unit = CORE_HEADS[index % core] + HOT_OPENERS[Math.floor(index / core)]
        + (draw.random() < 0.5 ? draw.choice(OPENERS) : '') + (draw.random() < 0.5 ? draw.choice(FILLERS) : '');
    } else if (index < core * HOT_OPENERS.length + RUNS.length) {
      const run = RUNS[index - core * HOT_OPENERS.length];
      unit = CORE_HEADS[draw.below(core)] + draw.choice(['"', "'", '`']) + 'x' + run.repeat(size);
    } else {
      unit = (draw.random() < 0.8 ? draw.choice(HEADS) : '');
      for (let opener = 1 + draw.below(3); opener > 0; opener--) unit += draw.choice(OPENERS);
      if (draw.random() < 0.5) unit += draw.choice(FILLERS);
    }
    let text = GATES;
    while (text.length < size) text += draw.random() < 0.01 ? draw.choice(pool) : unit;
    texts.push(text.slice(0, size));
  }
  return texts;
}

// The best of a few runs, in milliseconds (an error such as an unbalanced quote costs what a scan costs).
function best(text, samples) {
  let least = Infinity;
  for (let sample = 0; sample < samples; sample++) {
    const start = process.hrtime.bigint();
    try { sanitizeText(text, 1048576); } catch { /* the cost is what matters */ }
    least = Math.min(least, Number(process.hrtime.bigint() - start) / 1e6);
  }
  return least;
}

test('random texts of every rule grow linearly with sixteen times the text', { timeout: 600000 }, () => {
  // Each text is measured at 1,024 characters and at 16,384 (16 times more). A scan that reads the rest of the text
  // from each match costs about 256 times more, a linear one about 16. A text over the bound is measured again with more
  // samples, and only that decides. The window is 64 here: a search bounded by the window costs the window squared for
  // each match, which is a quadratic growth up to the window and a linear one after it, so the texts are many windows long.
  const smallSize = 1024, largeSize = 16384, bound = 100, floor = 1;
  const smalls = randomCostTexts(SEED, COUNT, smallSize);
  const larges = randomCostTexts(SEED, COUNT, largeSize);
  assert.equal(new Set(larges).size, COUNT);
  const slow = [];
  const window = setWindowForTests(64);
  try {
    for (let index = 0; index < COUNT; index++) {
      if (best(larges[index], 1) / Math.max(best(smalls[index], 3), floor) > bound) {
        const again = best(larges[index], 3) / Math.max(best(smalls[index], 5), floor);
        if (again > bound) slow.push([index, Math.round(again), JSON.stringify(larges[index].slice(GATES.length, GATES.length + 60))]);
      }
    }
  } finally {
    setWindowForTests(window);
  }
  assert.deepEqual(slow, []);
});

// Every form of fixes 3 to 18, at a size and at sixteen times that size. A scan that reads the rest of the text after
// each match grows with the square of the size: sixteen times the text costs about 256 times. A linear one costs
// about 16 times (up to 25 measured on a quiet host).
const fill = (unit, head = '', tail = '') => size => {
  let text = head;
  while (text.length < size - tail.length) text += unit;
  return (text.slice(0, size - tail.length) + tail).slice(0, size);
};
const FAMILIES = {
  backtick_runs: fill('`a`', 'password='),
  self_closed_keys: size => {
    let text = '';
    for (let index = 0; text.length < size; index++) text += `<t${index} key="password"/>x `;
    return text.slice(0, size);
  },
  self_closed_open: fill('<x key="token"/>', '<entry key="password"/>'),
  substitution_chain: fill('$(a', 'password='),
  closed_substitutions: fill('$(a)', 'password=', ' x'),
  pasted_quotes: fill('"b', 'password=a'),
  pasted_unclosed_lines: fill('password=a"b\n'),
  escaped_quotes: fill('password=a\\"b '),
  set_words: fill('a ', 'set -x API_TOKEN '),
  set_glued_words: fill('a"b" ', 'set -x API_TOKEN '),
  ps_commands: fill('Set-Item -Path Env:API_TOKEN -Value x; '),
  ps_words: fill('-Force ', 'Set-Item -Path Env:API_TOKEN '),
  mysql_commands: fill('mysql -u u db; '),
  mysql_wrappers: fill('timeout 5 ', ''),
  mysql_options: fill('-u u ', 'mysql '),
  heredocs: fill('cat <<EOF\npassword="a\n'),
  pgpass_lines: fill('a.b:1:c:d:e\n'),
  netrc_entries: fill('machine h login u port 1 '),
  authorization_lines: fill('Authorization: Digest a=b\n'),
  quoted_set: fill('set "API_TOKEN=a b\n'),
  xml_attributes: fill('<a key="password" b="c>d" value=x/>'),
  shell_words: fill('password=a"b"\'c\'$(d)${e} '),
  unclosed_shell_words: fill('password=a"b ', '', '\n'),
  code_spans: fill('`password=x` and ``set -x A_TOKEN y`` '),
  tick_runs: fill('``', '`password=a'),
  line_values: fill('A_TOKEN=a;b,c&d\n'),
  quoted_mysql: fill('"mysql -p"S3cr3t x" '),
  docker_env: fill('ENV A_TOKEN a;b c\n'),
  quoted_set_lists: fill('say "set -x DB_PASS a b c" and "more" '),
  glued_quotes: fill('password="a"\'b\'c '),
  ps_dollar_words: fill('Set-Item Env:A_TOKEN $(x) '),
};

function cpu(text) {
  // Windows counts process CPU in 15.6 ms ticks: each sample averages the scans of at least 50 ms.
  const start = process.cpuUsage();
  let calls = 0, used;
  do {
    try { sanitizeText(text, 1048576); } catch { /* the cost is what matters */ }
    calls++;
    const spent = process.cpuUsage(start);
    used = (spent.user + spent.system) / 1000;
  } while (used < 50);
  return used / calls;
}
const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

test('every form of fixes 3 to 18 grows linearly with sixteen times the text', { timeout: 600000 }, () => {
  const size = 65536;
  const slow = [];
  for (const [name, make] of Object.entries(FAMILIES)) {
    const small = make(size / 16), large = make(size);
    assert.equal(small.length, size / 16, name);
    assert.equal(large.length, size, name);
    const measure = samples => median(Array.from({ length: samples }, () => cpu(large) / cpu(small)));
    if (measure(3) > 40) {
      const again = measure(5);
      if (again > 40) slow.push([name, Math.round(again)]);
    }
  }
  assert.deepEqual(slow, []);
});
