// The redaction kairos-mem applies (lib/redact.mjs) against the shared Kairos corpus
// vendor/kairos/redaction-cases.json, plus the Spanish rule the custom-agents journal guaranteed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { REDACTED, redact, stripPrivate, withoutOpenPem } from '../lib/redact.mjs';

const corpus = JSON.parse(readFileSync(new URL('../vendor/kairos/redaction-cases.json', import.meta.url), 'utf8'));

test('every case of the shared corpus', () => {
  assert.ok(corpus.cases.length >= 700);
  const failures = [];
  for (const sample of corpus.cases) {
    const out = redact(sample.input);
    // The engine refuses half of a surrogate pair, also inside a JSON string: stricter than the server.
    if (sample.error || sample.id === 'markdown-half-of-a-surrogate-pair') { if (out !== REDACTED) failures.push(`${sample.id}: refused text must be replaced whole`); continue; }
    for (const secret of sample.must_remove) if (out.includes(secret)) failures.push(`${sample.id}: kept ${secret.slice(0, 20)}`);
    for (const keep of sample.must_keep) if (!out.includes(keep)) failures.push(`${sample.id}: lost ${keep.slice(0, 20)}`);
    if (sample.expect !== undefined && out !== sample.expect) failures.push(`${sample.id}: not the expected text`);
  }
  assert.deepEqual(failures, []);
});

// Kairos adds it to the corpus when it starts to issue them (its T-63).
test('a token of kairos-mem login, loose in a text', () => {
  const token = `mpo_${'Ab3-E6_H9'.repeat(5).slice(0, 43)}`;
  for (const text of [`usa ${token} ya`, `(${token})`, `"${token}"`, token]) assert.equal(redact(text), text.replace(token, REDACTED));
  for (const clean of ['mpo_token_prefix', `mpo_${'a'.repeat(20)}`, `tempo_${'Ab3-E6_H9'.repeat(5)}`]) assert.equal(redact(clean), clean);
});

test('Spanish credential names with a mixed value, without false positives', () => {
  assert.equal(redact('clave: Sup3rS3cr3t0!!x'), `clave: ${REDACTED}`);
  assert.equal(redact('contraseña=abcDEF123!'), `contraseña=${REDACTED}`);
  for (const clean of ['clave: FTS5', 'la clave del asunto es importante', 'contraseña olvidada']) assert.equal(redact(clean), clean);
});

// V and W are synthetic values. The expected text is written: a comparison with the plain form would not see a leak of both.
const V = 'Sup3rS3cr3t0', W = 'Zz9yXx8wVv';
const filled = text => text.replaceAll('{V}', V).replaceAll('{W}', W);
test('Spanish names with Markdown marks, quotes, lists and blocks', () => {
  for (const [text, expected] of [
    ['**Clave:** {V}', '**Clave:** R'], ['**Clave: ** {V}', '**Clave: ** R'], ['**contraseña**: `{V}`', '**contraseña**: `R`'],
    ['_clave_: {V}', '_clave_: R'], ['`clave` = {V}', '`clave` = R'], ['- **Contraseña:** **{V}**', '- **Contraseña:** **R**'],
    ['**Contraseña:** super-secreta!', '**Contraseña:** R'], ['clave: `` {V} ``', 'clave: `` R ``'], ['clave\uff1a{V}', 'clave\uff1aR'],
    ['clave: "mi {V}"', 'clave: "R"'], ['clave: ["{V}"]', 'clave: ["R"]'], ['contrasen\u0303a: {V}', 'contrasen\u0303a: R'],
    ['{"clave": "{V}"}', '{"clave": "R"}'], ['{"a":"{\\"clave\\":\\"{V}\\"}"}', '{"a":"{\\"clave\\":\\"R\\"}"}'],
    ['{"clave":"Abcdefg1\\"rest9x"}', '{"clave":"R"}'],
    ['Clave:\n* {V}', 'Clave:\n* R'], ['Clave:\n1. {V}\n2. {W}\nfin', 'Clave:\n1. R\n2. R\nfin'], ['Clave:\r\n- {V}\r\n\r\n- {W}', 'Clave:\r\n- R\r\n\r\n- R'],
    ['Clave:\n- "{V}"\n- "{W}"', 'Clave:\n- "R"\n- "R"'], ['Clave:\n- {V},\n- {W} (admin)', 'Clave:\n- R,\n- R (admin)'],
    ['Clave:\n- admin\n- {V}', 'Clave:\n- admin\n- R'], ['Clave:\n> - {V}\n> - {W}', 'Clave:\n> - R\n> - R'],
    ['Contraseña:\n- producción: {V}\n- pruebas: {W}', 'Contraseña:\n- producción: R\n- pruebas: R'],
    ['Clave:\n```python\n{V}\n```\nfin', 'Clave:\n```python\nR\n```\nfin'], ['clave:\n~~~\n{V}\n~~~', 'clave:\n~~~\nR\n~~~'], ['clave: |\n  {V}', 'clave: |\n  R'],
    // A name under another name is not its value.
    ['Clave:\n- administrador\n- contraseña: {V}', 'Clave:\n- administrador\n- contraseña: R'], ['> Clave:\n> contraseña: {V}', '> Clave:\n> contraseña: R'],
    ['clave: contraseña: {V}', 'clave: contraseña: R'], ['clave:\ncontraseña: {V}', 'clave:\ncontraseña: R'],
  ]) {
    const want = expected.replace(/(?<![A-Za-z])R(?![A-Za-z])/g, REDACTED);
    assert.equal(redact(filled(text)), want);
    assert.equal(redact(want), want);
  }
  // Always hidden in the plain form, also with letters only in marks.
  for (const text of ['contraseña: `supersecreta`', 'contraseña: **supersecreta**', 'clave: *secretisimo', 'contraseña: _hunterhunter', 'contraseña=\n```supersecreta: x']) assert.doesNotMatch(redact(text), /supersec|secretis|hunterh/);
  // The engine can take the name for the value of the name before it.
  for (const text of ['**Credentials:**\nclave: {V}', '**Credentials:**\n**Contraseña:** {V}', 'Credentials:\nclave: {V}', '`password`:\nclave: "{V}"', '**Token**: contraseña: super-secreta!']) {
    const out = redact(filled(text));
    assert.ok(!out.includes(V) && !out.includes('super-secreta'), out);
    assert.equal(redact(out), out);
  }
});

test('«clave» in ordinary notes: key ideas, paths and names of tables stay', () => {
  for (const text of [
    '**Archivos clave:**\n- `lib/privacy.mjs`\n- `lib/redact.mjs`\n- docs/privacy.md', 'Puntos clave:\n- src/lib/foo.mjs: cambiado',
    'Puntos clave:\n1. **Autenticación:** usar OAuth', 'Conceptos clave:\n- **Idempotencia**: el hook', 'Palabras clave:\n- oauth2-login\n- sha256-suma',
    '**Puntos clave:** oauth2-login', 'Clave:\n1. npm-install\n2. npm-run-build', '**Clave:** lib/auth2/x9.mjs', '{"clave": "nombre_usuario"}',
    '**Decisión clave:** migrar-a-node22', '**Decisio\u0301n clave:** migrar-a-node22', '**Tarea clave:** T107-CA77', '**Decisiones clave:** migrar-a-node22', '**Punto clave:** usar-node22', '**clave:** importante', 'palabra_clave: valor-uno2', 'Clave:\n- primera\n- segunda', '| clave | valor |', '**Clave:**\n\nTexto normal que sigue',
  ]) assert.equal(redact(text), text);
  // The name of a service or of a person is not one of those words.
  for (const text of ['- Postgres **clave:** {V}', 'usuario: carlos `clave`: {V}', 'Redis clave:\n- {V}']) assert.equal(redact(filled(text)), text.replace('{V}', REDACTED));
});

// The name before the Spanish one can take it for its value: the value under it goes too, also in a JSON text.
test('Spanish names after another name with marks', () => {
  for (const head of ['**Credentials**: ', '`pwd`: ', '**Token**: - ', '`token` = ', '**Token:**\n- ']) {
    for (const name of ['contraseña:', 'clave: ', 'Contraseña:\n', '**Clave**:\n', 'contraseña:\t', 'clave:\r\n']) {
      for (const tail of ['', '`', '.', '\n- otro']) for (const wrap of [text => text, text => JSON.stringify({ note: text })]) {
        const out = redact(wrap(head + name + V + tail));
        assert.ok(!out.includes(V), out);
      }
    }
  }
  for (const text of ['echo \\"clave: abc-def\\"', 'clave: contraseña:corta1', 'clave: contraseña=abc12']) assert.doesNotMatch(redact(text), /abc-def|corta1|abc12/);
  for (const [text, expected] of [
    ['echo \\"contraseña: supersecreta\\"', 'echo \\"contraseña: R\\"'], ['clave: contraseña:supersecreta', 'clave: R'], ['contraseña: clave=supersecreta x', 'contraseña: R x'],
    ['contraseña:\n```Sup3rS3cr3t0\n', 'contraseña:\nR\n'], ['Clave: `corta1\\ ', 'Clave: R\\ '], ['clave: **contraseña:** {V}', 'clave: **contraseña:** R'],
  ]) assert.equal(redact(filled(text)), expected.replace(/(?<![A-Za-z])R(?![A-Za-z])/g, REDACTED));
});

test('Spanish names: the text of a JSON document stays valid', () => {
  for (const [value, expected] of [
    ['clave: abcde1\\', 'clave: R\\'], ['dijo "**clave:** abcd123" y', 'dijo "**clave:** R" y'], ['**clave:** ' + 'Ab1'.repeat(200), '**clave:** R'],
    ['Clave:\n- ' + 'Ab1'.repeat(200) + '"', 'Clave:\n- R"'], ['echo "contraseña: supersecreta"', 'echo "contraseña: R"'], ['**clave:** ' + 'Ab1'.repeat(171) + '\\"', '**clave:** R\\"'],
  ]) {
    const want = expected.replace(/(?<![A-Za-z])R(?![A-Za-z])/, REDACTED);
    assert.deepEqual(JSON.parse(redact(JSON.stringify({ a: value, b: 'next' }))), { a: want, b: 'next' });
    assert.deepEqual(JSON.parse(JSON.parse(redact(JSON.stringify({ q: JSON.stringify({ a: value, b: 'next' }) }))).q), { a: want, b: 'next' });
  }
  // Values that are not in quotes, a name at the end of a string, and texts with nothing to hide.
  for (const value of [{ a: { b: { c: { contraseña: true } } } }, { a: { b: { contraseña: false } }, clave: 123456785e50 }, { label: 'Contraseña:', type: 'password' },
    { a: 'escribe tu contraseña: ', next: 'paso-dos', other: 'x' }, ['Contraseña:', null, null, 'x'], [['Contraseña:', null], ['Email:', null]], ['Clave:\n- ', 'clave: {a:1,b:2}'],
    ['contraseña:\n', 'next-field1'], { a: 'clave:\\', contraseña: { 'clave=': 'Clave:', contraseña: 'nota' }, b: 'next-field1' }, { a: "clave='", contraseña: 1.5e-9, b: "it's a1" },
    { contraseña: 'x', b: 1, c: 'paso2' }, { contraseña: ['x', 'y'] }, { b: "it's", contraseña: [1e21, 'x'], 'clave=': 1e21 }]) {
    for (const indent of [undefined, 2, '\t']) {
      let text = JSON.stringify(value, null, indent);
      for (let depth = 0; depth < 3; depth++) { assert.equal(redact(text), text); text = JSON.stringify({ q: text }); }
    }
  }
  assert.equal(redact('read -s -p "Contraseña: " PASS_1 && echo "ok"'), 'read -s -p "Contraseña: " PASS_1 && echo "ok"');
  for (const text of ['5" y clave: "Sup3rS3cr3t0"', "don't clave: 'mi Sup3rS3cr3t0'", 'contraseña: " Sup3rS3cr3t0 "']) assert.doesNotMatch(redact(text), /Sup3r/);
});

// A name of the engine under a Spanish one is not its value. A value with marks is not a name.
test('Spanish names before another name with marks', () => {
  for (const text of ['contraseña: ver-abajo\\n`{V}`: la nueva', 'clave: abc-1234\\n**{V}**: prod\\n', 'Clave:\n`{V}`: [REDACTED]', 'clave: `{V}`: ghp_' + 'aB3d'.repeat(10), 'clave: _{V}:ghp_' + 'aB3d'.repeat(10)]) {
    assert.ok(!redact(filled(text)).includes(V), text);
  }
  for (const name of ['Puntos clave:\n\n', 'Usuario y contraseña:\n\n', 'Clave: ', '**Clave:**\n', 'Clave:\n\n- x\n\n', 'Contraseña: admin1234\n', '**Contraseña:** admin1234\n']) {
    for (const other of ['**Token:** ', '**Password:**\n', '`DB_PASSWORD`: ', '**OAuth2-Token:** ', '**Token:**\n```\n']) for (const wrap of [text => text, text => JSON.stringify({ note: text })]) {
      const out = redact(wrap(name + other + V + '\n'));
      assert.ok(!out.includes(V), out);
      assert.equal(redact(out), out);
    }
  }
});

test('Spanish names: the work grows with the text', () => {
  const cost = (head, unit, size) => {
    const text = head + unit.repeat(Math.ceil(size / unit.length)) + 'z x';
    let best = Infinity;
    for (let attempt = 0; attempt < 3; attempt++) {
      const start = process.cpuUsage();
      redact(text);
      const { user, system } = process.cpuUsage(start);
      best = Math.min(best, (user + system) / 1000);
    }
    return best;
  };
  const linear = (head, unit) => {
    const small = cost(head, unit, 25000), large = cost(head, unit, 200000);  // 8 times more text: a quadratic read costs 64 times more
    assert.ok(large < 24 * small + 600, `${JSON.stringify([head, unit.slice(0, 12)])} ${small} ms, ${large} ms`);
  };
  for (const unit of ['clave: ', 'clave:* ', '**clave**=-', '**clave**:x9', 'clave' + ' '.repeat(50), 'clave:\n- ', 'clave:\n\n', 'clave:\n```\n', '> ', 'clave:' + '`'.repeat(40), '_', '*',
    'clave:\n- Abcdefg12\n', 'clave: "' + '\\a'.repeat(150)]) linear('clave:', unit);
  linear('**clave:**a1', '\\t**clave:**a1');
  linear('**clave:**a1', '\\t**clave:**' + 'a1'.repeat(300) + '\\n**token:**');
  for (const head of ['clave \\n ', 'clave: a1', '**clave:** a1', 'clave:\n- a1']) for (const unit of ['\\', '`', '\\`', '*', '*clave:*a1b2c3d4', '"', '\\"', '\\n', '**a:']) linear(head, unit);
});

test('fail-closed: text the engine refuses is replaced whole', () => {
  assert.equal(redact('<private\u00a0>hidden</private>'), REDACTED);
  assert.equal(redact('x'.repeat(3 * 1024 * 1024)), REDACTED);
  assert.equal(redact(''), '');
});

test('<private> blocks and open private keys', () => {
  assert.equal(stripPrivate('a <private>b</private> c <PRIVATE>d'), 'a  c ');
  assert.equal(withoutOpenPem('x -----BEGIN RSA PRIVATE KEY-----\nAAA'), `x ${REDACTED}`);
});
