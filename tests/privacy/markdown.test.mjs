import assert from 'node:assert/strict';
import test from 'node:test';
import { sanitizePayload, sanitizeText } from '../../lib/privacy.mjs';

// The pass that reads the secret names with Markdown format, and the values below their YAML properties, after every other
// rule. The same tests as Kairos has in test_redaction_markdown.py. Every value is synthetic.
const REDACTED = '[REDACTED]';
const FIRST = 'aB3dE6gH9jK2mN5pQ8sT1vW4', SECOND = 'Zc4Xv7Bn1Mq8Lk5Jh2Gf9Dp3';
const MARKS = [['**', '**'], ['*', '*'], ['_', '_'], ['__', '__'], ['`', '`'], ['***', '***'], ['**`', '`**'], ['_**', '**_']];
const VALUES = ['%s', '%s tail', '%s,%s;c', '"%s %s"', "'%s'", 'Bearer %s', '[%s, %s]', '{"a": "%s"}', '$(cat %s)', '- %s\n- %s', '* %s\n* %s',
  '1. %s\n2. %s', '1) %s', '\u2022 %s', '+ %s', '> %s', '> - %s', '`%s`', '**%s**', '`` %s ``', '```\n%s\n```', '~~~sh\n%s\n~~~', '(%s)',
  '<%s>', '%s.', '@%s', '*%s', '#%s', '- %s', '&a %s', '!t %s'];
const filled = value => value.replace('%s', FIRST).replace('%s', SECOND);
const scan = text => sanitizeText(text).value;
function hides(text, ...secrets) {
  const output = scan(text);
  for (const secret of secrets) assert.ok(!output.includes(secret), JSON.stringify([text, output]));
  return output;
}

test('a value goes with its name when the name has marks', () => {
  for (const name of ['password', 'DB_PASSWORD', 'apiKey', 'client-secret', 'authorization']) {
    for (const [opens, closes] of [...MARKS, ['**"', '"**']]) {
      for (const separator of [': ', ':\n', ':\r\n', ' = ', ' => ', '\uff1a']) {
        hides(`see:\n${opens}${name}${closes}${separator}${FIRST}\nnext`, FIRST);
        if (separator !== ' = ' && separator !== ' => ') hides(`${opens}${name}${closes}${separator}"${FIRST} ${SECOND}"`, FIRST, SECOND);
      }
    }
  }
});

test('the marks can close after the separator', () => {
  for (const name of ['password', 'DB_PASSWORD']) for (const [opens, closes] of MARKS) for (const value of VALUES) {
    for (const blank of /\n[-*2]/.test(value) ? ['\n', '\n\n'] : [' ', '\n', '\n\n']) {
      hides(`${opens}${name}:${closes}${blank}${filled(value)}`, FIRST, SECOND);
    }
  }
});

test('every function agrees and a second pass changes nothing', () => {
  for (const name of ['password', 'key', 'username']) for (const [opens, closes] of MARKS) for (const value of VALUES) {
    const text = `${opens}${name}:${closes} ${value.replaceAll('%s', FIRST)} tail`;
    const { value: output, redacted } = sanitizeText(text);
    assert.equal(redacted, output !== text);
    assert.equal(scan(output), output);
    assert.equal(sanitizePayload({ content: text }).value.content, output);
    assert.equal(JSON.parse(scan(JSON.stringify({ note: text }))).note, output);
  }
});

test('a value below the properties of its name is hidden', () => {
  const properties = ['&a', '!t', '!!str', '&a !t'];
  const values = ['%s', '"%s %s"', '- %s\n  - %s', '|\n    %s\n    %s', '>-\n    %s', '[%s,\n   %s]', '{a: %s}'];
  for (const name of ['password', '"token"', '`pwd`', 'key']) for (const first of properties) for (const value of values) {
    if (name === 'key' && !'%-'.includes(value[0])) continue;  // the entropy of a value is asked of the first one
    for (const gap of ['\n  ', '\n\n  ', '\r\n  ', '\n  # note\n  ', ' # note\n  ']) for (const second of properties) {
      for (const text of [`${name}:\n  ${first}${gap}${filled(value)}`, `${name}: ${first}${gap}${second}\n  ${filled(value)}`]) {
        const output = hides(text + '\nuser: bob', FIRST, ...name === 'key' ? [] : [SECOND]);
        assert.ok(output.endsWith('\nuser: bob'), text);
        assert.equal(scan(output), output, text);
      }
    }
  }
});

test('marks that do not open on the line are not marks, and the rest stays as it is', () => {
  for (const [text, expected] of [
    ['PASSWORD=*** USER=bob', `PASSWORD=${REDACTED} USER=bob`], ['**title**\nPASSWORD=** USER=bob', `**title**\nPASSWORD=${REDACTED} USER=bob`],
    ['snake_case TOKEN=_ next', `snake_case TOKEN=${REDACTED} next`],
  ]) assert.equal(scan(text), expected);
  for (const text of ['Set `token=` then restart', '`token`: the one of the header', '- **Password**:\n- another item',
    '- `token`: string, required', '| `token`: | session id |', '`POST /oauth/token`: returns a session', 'Uso de `refresh_token`: opcional',
    '**secret**: Boolean.', '`token`: string | null', '`token` = "string"', '`password`: obligatorio; `secret`: string (required)',
    '- `token`: string \u2013 the one of the user']) assert.equal(scan(text), text);
  for (const value of ['string-' + FIRST, 'text)' + FIRST, 'date|' + FIRST, 'strings', 'required' + FIRST]) {
    assert.equal(scan('`password`: ' + value), '`password`: ' + REDACTED);
  }
});

test('a sign before the value is not the value, whatever its length in UTF-16', () => {
  for (const sign of ['-', '->', '\u{1F510}', '\u{1F510}\u{1F511}', '\u{1F1EA}\u{1F1F8}', '\u{1F469}\u200d\u{1F4BB}']) {
    for (const head of ['**Password:**', '- **Password**:', '`token`:']) hides(`${head} ${sign} ${FIRST}`, FIRST);
  }
});

test('the steps under the title of a procedure stay, and only a procedure makes a title', () => {
  const steps = ['Open the settings page', 'Select a name for it', 'Copy the new value now'];
  for (const title of ['**Create a token:**', 'How to rotate the `token`:', '### **Change the password:**', '**Cambiar el token:**', 'C\u00f3mo crear el `token`:']) {
    for (const [before, item, after] of [['', '1. ', ''], ['', '* ', ''], ['```sh\n', '', '\n```']]) {
      const text = `${title}\n\n${before}${[...steps, FIRST].map(step => item + step).join('\n')}${after}\n\nNext part`;
      const output = hides(text, FIRST);
      for (const step of [...steps, 'Next part']) assert.ok(output.includes(step), output);
      assert.equal(scan(output), output);
    }
  }
  for (const name of ['**password:**', 'New password:', '**Root password:**', '### Nueva password:', 'Create user bob, password:']) {
    for (const value of ['hunterxyz', '4821', 'pa$$word!', 'Hunter-Two']) {
      const output = hides(`${name}\n1. the word is ${value} now`, value);
      assert.equal(scan(output), output);
    }
  }
});

test('the lines after a value are not taken one by one', () => {
  const rest = '\n\nnginx\nredis\npostgres\ncaddy\n\nThe text goes on\n';
  for (const text of ['Packages\n\npassword: &nbsp;', '**pwd**: &a', `pwd:\n  &a\n  ${FIRST}`, 'pwd: &a # note', `Password: !${FIRST}`, `Password:\n!${FIRST}`]) {
    const output = hides(text + rest, FIRST);
    assert.ok(output.endsWith(rest), output);
    assert.equal(scan(output), output);
  }
});

test('the strings of a JSON text are read, and the others stay as they are written', () => {
  const text = '{"a": "\\u0041 b",  "note": "**password**: Qx7a\\ntail"}';
  assert.equal(scan(text), `{"a": "\\u0041 b",  "note": "**password**: ${REDACTED}\\ntail"}`);
  assert.equal(JSON.parse(JSON.parse(scan(JSON.stringify({ x: text }))).x).note, `**password**: ${REDACTED}\ntail`);
});

test('a piece that hides a delimiter makes the whole text be read again', () => {
  const gap = 'A line of text\n'.repeat(20);
  for (const piece of ['`token`: x<y\n', '**pwd**:\n<<EOF\n', '**pwd:** a<b\n', '`secret`:\n- x<y\n']) {
    const output = hides(`<password>\nHunter2x\n${gap}${piece}${gap}</password>\n${gap}`, 'Hunter2x');
    assert.equal(scan(output), output);
  }
});

test('the time grows with the text', { timeout: 300000 }, () => {
  const cost = text => {
    let least = Infinity;
    for (let sample = 0; sample < 3; sample++) {
      const start = performance.now();
      try { sanitizeText(text, 2 ** 21); } catch { /* the cost is what matters */ }
      least = Math.min(least, performance.now() - start);
    }
    return least;
  };
  const slow = [];
  for (const [head, unit, tail] of [
    ['', '*', ''], ['', '`', ''], ['', '** ', ''], ['password:', '*', ''], ['`pwd`:\n', '> ', ''], ['`pwd`:\n', '>\n', ''], ['', '*x ', 'pwd:* v'],
    ['', '**password:** x ', ''], ['', '`token`: v ', ''], ['`pwd`:\n', '1. x\n', ''], ['', '`pwd`:\n* a: b\n', ''], ['', '**key:** [', ''], ['', '`pwd`: [', ''],
    ['', '`pwd`:\n```\n', ''], ['', '`pwd`: "\n', ''], ['', '&pwd:', `\n &a\n \${${'A'.repeat(20000)}}`], ['', '&pwd: ', `\n${'!t\n'.repeat(8000)}changeme`],
    ['', 'pwd: &a # ', `\n${' # c\n'.repeat(5000)} changeme`], ['', '**Create a token:**\n1. Open the settings page\n2. x\n', ''],
    ['Create the', ' `pwd`:', `\n${'* one two three\n'.repeat(1500)}`], ['Create the `pwd`:\none two three ', 'a', ''], ['`token`: ', 'string, ', 'x'],
    ['', '`token`: string ', ''], ['', 'token:\n - &a\n', ''], ['', '**password:** x<y\n', ''],
  ]) {
    const make = size => head + unit.repeat(Math.ceil(size / unit.length)) + tail;
    const small = cost(make(15000)), large = cost(make(120000));  // 8 times more text: a quadratic read costs 64 times more
    if (large > 24 * small + 300) slow.push([head + unit, small, large]);
  }
  assert.deepEqual(slow, []);
});
