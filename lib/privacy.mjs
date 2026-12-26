// Privacy runs before disk, IPC capture persistence and remote retrieval queries.
import { fail, KairosError } from './errors.mjs';

const knownSecretName = /^_auth$|(?:^|_)(?:password|passwd|pwd|passphrase|secret|token|credentials?|api_?key|access_?key(?:_id)?|secret_access_key|access_token|client_secret|private_key|connection_string|authorization|cookie|dsn)$|^pgpassword$/i;
const nonSecretKeys = new Set([
  'public', 'cache', 'partition', 'foreign', 'idempotency', 'primary',
  'sort', 'hash', 'range', 'row', 'cluster',
].map(name => name + '_key'));
const passSuffix = /_pass$/i;
const keyWhitespace = /[\x09-\x0d\x1c-\x20\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]/;
function trimKey(key) {
  let start = 0, end = key.length;
  while (start < end && keyWhitespace.test(key[start])) start++;
  while (end > start && keyWhitespace.test(key[end - 1])) end--;
  return key.slice(start, end);
}
const booleanValue = /^(?:true|false)$/i;
const nameEscapes = /(?<!\\)\\+u([0-9a-fA-F]{4})/g;
const camelCase = /([a-z0-9])([A-Z])/g;
const namePunctuation = /[.-]/g;
function normalizeName(key) {
  if (key.includes('\\')) key = key.replace(nameEscapes, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  return trimKey(key).replace(camelCase, '$1_$2').replace(namePunctuation, '_');
}
function isSecretName(name) {
  return knownSecretName.test(name) || (/_(?:key|pass)$/i.test(name) && !nonSecretKeys.has(name.toLowerCase()));
}
function secretKey(key) {
  return isSecretName(normalizeName(key));
}
export const secretName = failClosed(true, secretKey);
function secretMember(key, value) {
  if (value === null || value === '') return false;
  const name = normalizeName(key);
  if (!isSecretName(name)) return false;
  if (typeof value === 'string' && placeholder(value)) return false;
  return !(passSuffix.test(name) && (typeof value === 'boolean' || (typeof value === 'string' && booleanValue.test(value))));
}
const placeholderOpen = /^\$\{[A-Za-z_][A-Za-z0-9_]*$/;
const placeholder = value => /^(?:\[(?:REDACTED|REDACTADO)\]|REDACTED|REDACTADO|changeme|replace[_ -]?me|example-placeholder-value|<(?:REDACTED|SECRET|PASSWORD|TOKEN|API_KEY|YOUR_[A-Z_]+)>|\$\{[A-Za-z_][A-Za-z0-9_]*\})$/i.test(value);

const nameInitial = /[A-Za-z_]/;
const nameCharacter = /[A-Za-z0-9_.-]/;
const hex = /^[A-Fa-f0-9]{4}$/;
const isQuote = character => character === '"' || character === "'";

function backslashStart(value, end) {
  while (end && value[end - 1] === '\\') end--;
  return end;
}

const csiPrefixes = ['\x1b', '\\u001b', '\\u001B', '\\x1b', '\\x1B', '\\e', '\\033'];

function nameBoundaries(value) {
  const ends = new Set();
  if (!/[\\%\x1b\x9b]/.test(value)) return ends;
  const encoded = /%(?:[0-9a-fA-F]{2}|[uU][0-9a-fA-F]{4})|\\(?:[abfnrtv"]|x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8})/g;
  for (const match of value.matchAll(encoded)) {
    const end = match.index + match[0].length;
    ends.add(end);
    if (match[0] === '%25' && hexPair.test(value.slice(end, end + 2))) ends.add(end + 2);
  }
  const csi = /(?:(?:\x1b|\\(?:u001[bB]|x1[bB]|e|033))\[|\x9b)[ -?]*[@-~]/g;
  for (const match of value.matchAll(csi)) ends.add(match.index + match[0].length);
  return ends;
}

function escapedName(value, starts, end) {
  let tail = '', following = end;
  // Decode each chunk once, stopping after the longest possible secret suffix.
  for (const start of starts) {
    const part = value.slice(start, following).replace(nameEscapes, (_, code) => String.fromCharCode(parseInt(code, 16)));
    following = start;
    const camel = /^[A-Z]/.test(tail) && /[a-z0-9]$/.test(part);
    tail = trimKey(part.replace(camelCase, '$1_$2').replace(namePunctuation, '_') + (camel ? '_' : '') + tail);
    if (!/[delgnsty]$/i.test(tail)) break;
    if (isSecretName(tail)) return [start, tail];
    if (tail.length >= 32) break;
  }
  return null;
}

function* flagNames(value) {
  const flags = /(?:(?<![^ \t\r\n\f\v"';({=])(?<dash>--?)|\$\{[A-Za-z_][A-Za-z0-9_]*:-)(?<name>[A-Za-z_][A-Za-z0-9_.-]{2,127})(?:(?<equals>=)|[ \t]+(?=[^= \t\r\n\f\v]))/dg;
  for (const flag of chargedMatches(flags, value)) {
    const { dash, name, equals } = flag.groups;
    if (!equals && dash !== '--') continue;
    const [start, end] = flag.indices.groups.name;
    // A Java property name can be a secret name with or without dotted segments.
    const property = dash === '-' && name.startsWith('D') && (name.includes('.') || secretKey(name.slice(1)));
    yield [flag.index, start + Number(property), end, flag.index + flag[0].length, '='];
  }
}

// Named forms without a separator after the name. Each one yields the same
// tuple as an assignment, so the value rules (quotes, placeholders) still apply.
const formName = '(?<name>[A-Za-z_][A-Za-z0-9_.-]{2,127})';
// os.environ['NAME'] = v, process.env["NAME"] = v, ENV['NAME'] = v, and +=, ||= and &&= v.
const indexedAssignment = new RegExp(String.raw`\[[ \t]*(?<quote>["'])` + formName + String.raw`\k<quote>[ \t]*\][ \t\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]*(?:\+|\|\||&&)?[=\uff1d\ufe66](?![=~])[ \t\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]*`, 'dg');
// setenv('NAME', 'v'), os.Setenv, putenv, env::set_var, SetEnvironmentVariable,
// setdefault, System.setProperty, ENV.store, ENV.fetch, os.environ.get and os.getenv.
const setterCall = new RegExp(String.raw`(?<![A-Za-z0-9_])(?:ENV\.(?:store|fetch)|environ\.get|getenv|setenv|putenv|set_var|SetEnvironmentVariable|setdefault|setProperty)[ \t]*\([ \t]*(?<quote>["'])`
  + formName + String.raw`\k<quote>[ \t]*,[ \t]*(?=["'])`, 'dgi');
// ASCII white space and the Unicode spaces (no-break, en and em, ideographic) that separate the words of a command.
const SP = String.raw` \t\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000`;
const SPN = SP + String.raw`\r\n`;
// White space as Python's str.isspace has it, for the forms that the server reads with \s.
const pySpace = String.raw`\t\n\v\f\r\x1c-\x20\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000`;
// set NAME v (cmd, fish with short or long flags), SET NAME v (cmd) and setenv NAME v (csh) at the start of a
// command. `set` takes only an upper-case environment name without a flag, so that prose keeps its words.
const shellSet = new RegExp(String.raw`(?:^|(?<=[\r\n;&|("'\x60]))[ \t]*(?<command>set|setenv|setx|SET|SETENV|SETX)(?<flags>(?:[${SP}]+--?[A-Za-z][A-Za-z-]*)*)[${SP}]+`
  + String.raw`(?<name>[A-Za-z_][A-Za-z0-9_]{2,127})[${SP}]+(?=[^${SPN}=])`, 'dg');
// SET NAME=a b (cmd): the value is the rest of the line, or up to & or |. set "NAME=a b": up to the closing quote.
const cmdSet = /(?:^|(?<=[\r\n&(]))[ \t]*(?:set|SET)[ \t]+(?:\/[Aa][ \t]+)?(?<quote>")?(?<name>[A-Za-z_][A-Za-z0-9_]{2,127})=(?=[^\r\n])/dg;
const cmdEnd = /[\r\n&|]/g;
const lineEndChars = /[\r\n]/g;
// Where a value read up to its closing quote ends: the quote of set "NAME=a b" (followed by the end of the command),
// and the quote of -pass "pass:a b" or 'pass:a b'. Each is searched within a line.
const quoteStops = {
  qc: /"(?=[ \t]*(?:[&|\r\n)<>]|$))/,
  qd: /(?<!\\)"/,
  qs: /'/,
};
// The window: the most that a search which can extend itself (a word, glued pieces, a string glued to a value, the
// end of a line, a closer) reads from where it starts. What goes past it is not read for more structure: a string that
// has not closed by then is taken as unclosed, and the value is redacted up to the next field separator or the end of
// the line. A scan costs at most the window squared for each match.
let WINDOW = 4096;
// The tests measure the cost of the scan with a small window, so that their texts are many windows long.
export function setWindowForTests(size) {
  const previous = WINDOW;
  WINDOW = size;
  return previous;
}
// Where an unclosed string glued to a value ends: a field separator (, ; |), the name= that follows white space (the
// white space before it is given back) or the end of the line.
const fieldEnd = /[,;|\r\n]|(?<=[ \t])[A-Za-z_][A-Za-z0-9_.-]*=/g;
const assignmentEnd = /[ \t\r\n\f\v;,)&}\]"']/g;
// The work budget, independent of the rules: the loops of the scan of a text count what they read, and a text that
// costs more than WORK_FACTOR units for each of its characters plus WORK_BASE is refused (redaction_budget_exceeded),
// so nothing is stored and nothing is left in clear. It does not fall back to a coarser reading: a coarser rule that lets
// through what the fine ones redact is a way out for whoever builds a text that costs enough. It is a count, not a
// clock, so the same text always ends the same way. The budget is the text's: its strings, its stabilization and its
// rescans share it.
const WORK_FACTOR = 256;
const WORK_BASE = 20000;
let work = null;
let workLimitHits = 0;
// How many texts went over the work budget since the start (a metric: no text in it).
export const workLimitCount = () => workLimitHits;
function charge(amount = 1) {
  if (work) {
    work[0] -= amount;
    if (work[0] < 0) {
      workLimitHits++;
      fail('redaction_budget_exceeded');
    }
  }
}
let unexpectedErrors = 0;
// How many times a public function met an exception that nobody foresaw (a metric: no text in it).
export const unexpectedErrorCount = () => unexpectedErrors;
// The border of a public function of this module: the errors of the domain (KairosError) go through as they are; any
// other exception is the end of a scan that cannot say what a text holds, so it is answered as a text that was not
// scanned is: 'refuse' raises invalid_capture_text, any other value is what the function answers instead.
function failClosed(closed, scan) {
  return function guarded(...args) {
    try {
      return scan(...args);
    } catch (error) {
      if (error instanceof KairosError) throw error;
      unexpectedErrors++;
      if (closed === 'refuse') fail('invalid_capture_text');
      return closed;
    }
  };
}
// A .pgpass line: exactly five fields, host:port:database:user:password, whose password may hold escaped colons. The
// host is a name with a letter, an IPv4 address or *, the port is 1-65535 or *, and a line of hexadecimal groups (an
// IPv6 address, a MAC address) or a time stamp is not one (pgpassLine).
const pgpass = new RegExp(String.raw`(?:^|(?<=[\r\n]))[ \t]*(?<name>(?<host>[^:${pySpace}]+):(?<port>[^:${pySpace}]+):(?<database>[^:${pySpace}]+):(?<user>[^:${pySpace}]+)):`
  + String.raw`(?<password>(?:\\[^\n]|[^:\r\n\\])+)(?=\r|\n|$)`, 'dg');
const pgpassHost = /^(?:\*|(?:[0-9]{1,3}\.){3}[0-9]{1,3}|(?![0-9]{4}-[0-9]{2}-[0-9]{2})(?=[^A-Za-z]*[A-Za-z])[A-Za-z0-9_](?:[A-Za-z0-9_-]*[A-Za-z0-9_])?(?:\.[A-Za-z0-9_](?:[A-Za-z0-9_-]*[A-Za-z0-9_])?)*)$/;
// The output of grep -n (`compose.yaml:7:image:redis:7`): a file name, a line number below 1024 and two more fields.
// Code and text only: a script, an environment or a configuration file can hold a pasted .pgpass line, so a host with
// one of those is a host (`backup.sh:22:prod:admin:pw`).
const pgpassFiles = new Set([
  'xml', 'md', 'txt', 'html', 'htm', 'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'py', 'go', 'rs', 'java', 'kt', 'c', 'h', 'cpp',
  'hpp', 'cc', 'cs', 'php', 'rb', 'sql', 'css', 'scss', 'log', 'csv', 'lock', 'gradle', 'tf', 'proto', 'vue', 'swift', 'pl',
  'lua', 'rst', 'tex',
]);
// A version (v1) or a word of prose in a field is not a host, a database or a user.
const pgpassVersion = /^[vV][0-9]+(?:\.[0-9]+)*$/;
const pgpassWords = new Set([
  'fix', 'fixme', 'todo', 'this', 'that', 'these', 'those', 'later', 'soon', 'here', 'there', 'now', 'then', 'done', 'ok',
  'note', 'notes', 'release', 'release-notes', 'releases', 'changelog', 'bug', 'bugs', 'issue', 'issues', 'see', 'and',
  'the', 'for', 'with', 'wip', 'tbd', 'tba', 'next', 'step', 'steps', 'hack', 'xxx', 'warn', 'warning', 'error',
  'info', 'debug', 'ticket', 'item', 'line', 'page', 'section', 'chapter', 'version',
]);
const pgpassPort = /^(?:\*|[1-9][0-9]{0,4})$/;
const pgpassHex = /^[0-9A-Fa-f]{1,4}$/;
// A .netrc entry: machine HOST or default, with login, account and port, and its password. Without login, account or
// port the host has to look like one (a dot): `machine learning password reset` is prose.
const netrc = new RegExp(String.raw`(?:^|(?<=[${SPN}]))(?:machine[${SPN}]+[^${pySpace}]+(?:[${SPN}]+(?:login|account|port)[${SPN}]+[^${pySpace}]+)+`
  + String.raw`|machine[${SPN}]+(?=[^${pySpace}]*\.)[^${pySpace}]+`
  + String.raw`|default(?=[${SPN}]+(?:login|account)(?![\p{L}\p{N}_]))(?:[${SPN}]+(?:login|account|port)[${SPN}]+[^${pySpace}]+)*)`
  + String.raw`[${SPN}]+(?<name>password)[${SPN}]+(?=[^${pySpace}])`, 'dgu');
// npm config set //registry/:_authToken v, yarn config set npmAuthToken v and aws configure set aws_secret_access_key v.
const configSet = new RegExp(String.raw`(?<![A-Za-z0-9_-])(?:(?:npm|yarn|pnpm)[ \t]+config|aws[ \t]+configure)[ \t]+set[ \t]+(?:--?[A-Za-z-]+[ \t]+)*`
  + String.raw`(?:[^${pySpace}=]*[:/])?(?<name>[A-Za-z_][A-Za-z0-9_.-]{2,127})[ \t]+(?=[^ \t\r\n=])`, 'dg');
// openssl -pass pass:v, -passin pass:v and -passout pass:v, also quoted.
const opensslPass = new RegExp(String.raw`(?<![A-Za-z0-9_-])(?<name>-pass(?:in|out)?)[${SP}]+(?<quote>["']?)pass:`, 'dg');
// Commands that take the password in a flag: sshpass -p v, sshpass -pv and docker login -p v.
const passwordFlag = new RegExp(String.raw`(?<![A-Za-z0-9_-])(?:sshpass|(?:docker|podman)[${SP}]+login)(?![A-Za-z0-9_-])[^\r\n;&|]{0,512}?`
  + String.raw`(?<name>[${SP}]-p)(?:[${SP}]+(?=[^${SPN}-])|(?=[^${SPN}]))`, 'dg');
// mysql -pv, mysqladmin and mysqldump: a command at any path, with or without .exe, behind the wrappers that run it
// (sudo -u mysql, env X=1, nohup, timeout 5) or docker exec. A command starts at the beginning of the text, of a line,
// or after ; & | ( or a quote; the wrappers and its arguments are read word by word (mysqlCommandAt,
// mysqlPasswordForms), never with a pattern that can take the next command's words for its own.
const mysqlStart = /(?:^|(?<=[\r\n;&|("'`]))[ \t]*/g;
const mysqlWord = new RegExp(String.raw`(?:(?<=["'])[^"'\r\n]{0,260}?[/\\]|[^${pySpace};&|"'<>()=\x60]*[/\\])?`
  + String.raw`(?:(?<dump>mysql(?:dump|check|import|show)|mariadb-(?:dump|check|import|show))`
  + String.raw`|mysql(?:admin|slap|pump|binlog)?|mariadb(?:-(?:admin|slap|binlog))?)(?:\.exe)?["']?(?![A-Za-z0-9_.-])`, 'y');
const shellToken = new RegExp(String.raw`[^${pySpace};&|()<>"'\x60]+`, 'y');
const mysqlWrappers = new Set(['sudo', 'doas', 'env', 'exec', 'time', 'nohup', 'command', 'nice', 'watch', 'xargs', 'stdbuf',
  'setsid', 'timeout']);
const mysqlRunners = new Set(['docker', 'podman', 'kubectl']);
const mysqlAssignment = /^[A-Za-z_][A-Za-z0-9_]*=/;
const mysqlDuration = /^[0-9][0-9.]*[smhd]?$/;
const blankRun = /[ \t]+/y;
const blankRunAnywhere = /[ \t]+/;
const commandStop = /[\r\n;&|]/;
// The blanks between the arguments: ASCII and the Unicode spaces that separate words.
const MYSQL_BLANKS = ' \t\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u202f\u205f\u3000';
const mysqlArgument = new RegExp(String.raw`"[^"\r\n]*"|'[^'\r\n]*'|[^${pySpace};&|"']+`, 'y');
const mysqlTakesValue = /^-[huPDSe]$/;
const mysqlAnyPassword = new RegExp('[' + MYSQL_BLANKS + ']-p(?=[^' + MYSQL_BLANKS + '\\r\\n])', 'g');
// ENV NAME value and ARG NAME value (Dockerfile): the rest of the line is the value. In upper case it is the
// instruction; in lower case only a name in upper case counts (`env token rotation` is prose).
const dockerEnv = new RegExp(String.raw`(?:^|(?<=[\r\n]))[ \t]*(?<command>[Ee][Nn][Vv]|[Aa][Rr][Gg])[${SP}]+(?<name>[A-Za-z_][A-Za-z0-9_]{2,127})[${SP}]+(?=[^=${SPN}])`, 'dg');
// ENV.fetch("NAME") { "v" } and ENV.fetch('NAME') do "v" end (Ruby): the default is a value.
const envFetchBlock = new RegExp(String.raw`(?<![A-Za-z0-9_])ENV\.fetch[ \t]*\([ \t]*(?<quote>["'])` + formName
  + String.raw`\k<quote>[ \t]*\)[ \t]*(?:\{|do\b)[ \t\r\n]*(?:\|[^|\r\n]*\|[ \t\r\n]*)?(?=["'])`, 'dg');
// A command substitution inside an unquoted value.
const substitutionStart = /\$\(|`/g;
const substitutionToken = /"(?:[^"\\]|\\[\s\S])*"|'[^']*'|\\[\s\S]|[()]/g;
// Set-Item -Path Env:NAME -Force -Value v, Set-Item -Value v -Path Env:NAME, New-Item -Path Env: -Name NAME -Value v and
// Set-Item Env:NAME v (PowerShell): the command is read word by word (envItemForms), so that the parameters can come in
// any order and -Value:v attaches its value.
const psCommand = /(?<![A-Za-z0-9_-])(?:Set|New|Add)-(?:Item|Content)(?=[ \t])/gi;
const psNextCommand = /^(?:Set|New|Add)-(?:Item|Content)$/i;
// A word is its pieces glued together; a backtick escapes the character after it (a quote outside a string too).
const psWord = /(?:"(?:[^"`\r\n]|`[^\n])*"?|'[^'\r\n]*'?|`[^\r\n]|\$\([^)\r\n]{0,256}\)?|[^ \t\r\n;&|"'`])+/y;
const psGap = new RegExp(`[${SP}]+`, 'y');
const psParameter = /^-(?<name>[A-Za-z]+)(?<colon>:)?/;
const psTakesArgument = new Set([
  'path', 'literalpath', 'name', 'value', 'itemtype', 'type', 'encoding', 'filter', 'include', 'exclude', 'credential',
  'stream', 'delimiter',
]);
const psPath = new RegExp(String.raw`^(?<quote>["']?)Env:[\\/]?(?:` + formName + String.raw`)?\k<quote>$`, 'di');
const psName = new RegExp(String.raw`^(?<quote>["']?)` + formName + String.raw`\k<quote>$`, 'd');
// ${env:NAME} = v (PowerShell).
const bracedEnv = new RegExp(String.raw`\$\{env:` + formName + String.raw`\}[ \t\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]*\+?=(?![=~])[ \t\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]*`, 'dgi');
// The words of a fish list after `set -x NAME`: every one is an element. A word is its pieces glued together:
// `abc"x"` is one word, so that the redaction of a first word with a glued string leaves the same text for the second pass.
const setWord = /(?:"(?:[^"\\\r\n]|\\[^\n])*"?|'[^'\r\n]*'?|\\[^\r\n]|[^ \t\r\n;&|"'\\])+/y;
const setxOption = /^\/[A-Za-z]$/;
const setGap = new RegExp(`[${SP}]+`, 'y');
const setRest = new RegExp(`[^${SPN};&|]*`, 'y');
// <add key="NAME" value="v"/> and <param name="NAME" value="v"/>.
const xmlSetting = new RegExp(String.raw`(?<![A-Za-z0-9_:.-])(?:key|name)[ \t\r\n]*=[ \t\r\n]*(?<quote>["'])` + formName
  + String.raw`\k<quote>(?:[ \t\r\n]+[A-Za-z_][A-Za-z0-9_:.-]*[ \t\r\n]*=[ \t\r\n]*(?:"[^"<>]*"|'[^'<>]*')){0,16}`
  + String.raw`[ \t\r\n]+value[ \t\r\n]*=[ \t\r\n]*(?=["'])`, 'dgi');
// Comments between a start tag and its text.
const xmlComments = String.raw`(?:[ \t\r\n]*<!--[^<>]{0,256}-->)*`;
const xmlCommentsRun = /(?:[ \t\r\n]*<!--[^<>]{0,256}-->)+/y;
// The attributes of a start tag up to its > : a quoted value can hold a >.
const xmlAttributes = String.raw`(?:"[^"<]*"|'[^'<]*'|[^<>"'])*`;
const xmlClosing = /<\/[ \t\r\n]*([A-Za-z_][A-Za-z0-9_.:-]{0,127})[ \t\r\n]*>/g;
// <NAME>v</NAME> and <ns:NAME>v</ns:NAME>: an element whose text runs straight
// to its own closing tag.
const xmlElement = new RegExp(String.raw`<(?<prefix>(?:[A-Za-z_][A-Za-z0-9_.-]{0,63}:)?)` + formName
  + String.raw`(?:[ \t\r\n]` + xmlAttributes + String.raw`)?(?<!/)>(?=` + xmlComments + String.raw`[ \t\r\n]*<!\[CDATA\[|` + xmlComments
  + String.raw`[^<]*(?:<!--[^<>]{0,256}-->[^<]*)*</\k<prefix>\k<name>[ \t\r\n]*>)`, 'dg');
// <property name="NAME">v</property>, <entry key="NAME">v</entry> and
// <add value="v" key="NAME"/>: a start tag with attributes, read one tag at a time.
const xmlStartTag = new RegExp(String.raw`<(?<tag>[A-Za-z_][A-Za-z0-9_.:-]{0,127})[ \t\r\n](?<attributes>` + xmlAttributes + ')>', 'dg');
const xmlKeyHint = /(?:key|name|property)[ \t\r\n]*=/i;
const xmlKeyValue = new RegExp('^(?:[A-Za-z_][A-Za-z0-9_.-]*:)?' + formName + '$', 'd');
// One attribute of a start tag: its name and its value, quoted or not (up to white space or the end of the tag).
const xmlAttribute = /(?<name>[A-Za-z_][A-Za-z0-9_:.-]*)(?:[ \t\r\n]*=[ \t\r\n]*(?<value>"[^"]*"|'[^']*'|[^ \t\r\n"']+?(?=\/?(?:[ \t\r\n]|$))))?/dg;
// An unquoted attribute value in the text: up to white space, or the > of the tag with its / before it.
const xmlUnquoted = /[^ \t\r\n"'<>]+?(?=\/?(?:[ \t\r\n>]|$))/y;
// The next piece of markup inside an element: a closing tag, a start tag (maybe self-closing), a comment or CDATA.
const xmlToken = new RegExp(String.raw`<(?:\/[ \t\r\n]*(?<closing>[A-Za-z_][A-Za-z0-9_.:-]{0,127})[ \t\r\n]*>`
  + String.raw`|(?<opening>[A-Za-z_][A-Za-z0-9_.:-]{0,127})(?:[ \t\r\n]` + xmlAttributes + String.raw`|\/)?>|(?<comment>!--)|!\[CDATA\[)`, 'y');
const xmlSpace = /[ \t\r\n]*/y;
const notBlank = /[^ \t\r\n]/g;
// HTML elements without content: a start tag with a key attribute does not open a text of its own, and the next
// element is its sibling. (A closing tag of the same name right after the text still counts, as in <param name=x>v</param>.)
const htmlVoid = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const xmlWalk = 12;  // tokens read inside an element named by an attribute

// A sticky pattern matched from position within the window (or up to limit): { index, end, text, match } or null.
function matchWithin(pattern, value, position, limit = position + WINDOW) {
  pattern.lastIndex = 0;
  const match = pattern.exec(value.slice(position, limit));
  return match ? { index: position, end: position + match[0].length, text: match[0], match } : null;
}
// The first match of a (non-global) pattern in [start, end): { index, end } or null.
function searchWithin(pattern, value, start, end) {
  const match = pattern.exec(value.slice(start, end));
  return match ? { index: start + match.index, end: start + match.index + match[0].length } : null;
}
const isUpper = text => /[A-Z]/.test(text) && text === text.toUpperCase();

// indexOf that remembers where a needle is missing from, so that unclosed markup is searched for once.
function findOnce(value, needle, start, missing) {
  if (start >= (missing.get(needle) ?? value.length + 1)) return -1;
  const index = value.indexOf(needle, start);
  if (index < 0) missing.set(needle, start);
  return index;
}

// Whether a closing tag of the name starts at or after position. The closing tags are indexed once, by name.
function hasCloser(value, name, position, missing) {
  let index = missing.get('</');
  if (!index) {
    index = new Map();
    missing.set('</', index);
    for (const closing of value.matchAll(xmlClosing)) {
      if (!index.has(closing[1])) index.set(closing[1], []);
      index.get(closing[1]).push(closing.index);
    }
  }
  const positions = index.get(name);
  return Boolean(positions) && positions[positions.length - 1] >= position;
}

// Where the pieces of text begin inside the element whose start tag ends at position: its own text and the text of
// what it holds (elements, CDATA), read up to its closing tag or the end of the text, so a text that is only the next
// sibling is not inside. A closing tag of a name that is not open here means that the start tag held nothing, and the
// result is empty. The first xmlWalk tokens are read. With requireClose (a self-closed or empty tag, whose text can
// only be what precedes its closing tag) the element has to close.
function xmlContentTexts(value, position, name, missing, requireClose = false) {
  if (requireClose && !hasCloser(value, name, position, missing)) return [];
  const found = [];
  const names = [name];
  let closed = false;
  for (let step = 0; step < xmlWalk; step++) {
    charge(STEP);
    const mark = value.indexOf('<', position);
    notBlank.lastIndex = position;
    const text = notBlank.exec(value);
    if (text && text.index < (mark >= 0 ? mark : value.length)) found.push(position);
    if (mark < 0) break;
    const token = matchWithin(xmlToken, value, mark);
    if (!token) break;
    const { closing, opening, comment } = token.match.groups;
    if (closing !== undefined) {
      let index = names.length - 1;
      while (index >= 0 && names[index] !== closing) index--;
      if (index < 0) return [];
      names.length = index;
      if (!names.length) { closed = true; break; }
    } else if (opening) {
      if (!token.text.endsWith('/>') && !htmlVoid.has(opening.toLowerCase())) names.push(opening);
    } else if (comment) {
      const close = findOnce(value, '-->', token.end, missing);
      if (close < 0) break;
      position = close + 3;
      continue;
    } else {
      found.push(mark);
      const close = findOnce(value, ']]>', token.end, missing);
      if (close < 0) break;
      position = close + 3;
      continue;
    }
    position = token.end;
  }
  return closed || !requireClose ? found : [];
}

// Whether a line of five fields is a .pgpass entry: a host (a DNS name, an IPv4 address or *, not a version), a port,
// a database and a user that are names (with a letter, or *), and not a time stamp or a hexadecimal sequence. A host
// with a dot (or an IP) is a host as it stands, so its database and user can be any names; a host without one is read
// as prose when its database or user is a word of prose (`TODO:1:fix:this:later`).
function pgpassLine(match) {
  const { host, port, database, user, password } = match.groups;
  if (!pgpassHost.test(host) || !pgpassPort.test(port) || (port !== '*' && Number(port) > 65535)) return false;
  if (pgpassVersion.test(host)) return false;
  const extension = host.slice(host.lastIndexOf('.') + 1).toLowerCase();
  // grep -n output; a file name host with a real port (prod.log:5432) is still a host
  if (pgpassFiles.has(extension) && host.includes('.') && port !== '*' && Number(port) < 1024) return false;
  const dotted = host.includes('.');
  for (const field of [database, user]) {
    if (field !== '*' && (!/\p{L}/u.test(field) || (!dotted && pgpassWords.has(field.toLowerCase())))) return false;
  }
  return ![host, port, database, user, password].every(field => pgpassHex.test(field));
}

function psArgumentKind(name) {
  if (name.length >= 3 && 'value'.startsWith(name)) return 'value';
  if (['path', 'literalpath', 'pspath', 'lp'].includes(name)) return 'path';
  return name;
}

// Set-Item, New-Item, Set-Content and Add-Content on an environment variable: the name, and the value where it is. The
// words of the command are read up to its end, parameters in any order, with -Value:v attached or apart. A word reads
// no further than the window, and the commands inside one that fills it are not read.
function envItemForms(value) {
  const forms = [];
  let reach = 0;
  const read = new Map();  // the word that follows a position, read once for every command that gets there
  for (const command of value.matchAll(psCommand)) {
    if (command.index < reach) continue;
    let position = command.index + command[0].length;
    const words = [];
    charge(STEP);
    while (words.length < 24) {
      let entry;
      if (read.has(position)) {
        charge(STEP_WORD);
        entry = read.get(position);
      } else {
        psGap.lastIndex = position;
        const gap = psGap.exec(value);
        const word = gap ? matchWithin(psWord, value, psGap.lastIndex) : null;
        entry = word ? [[word.index, word.end], psNextCommand.test(word.text)] : null;
        read.set(position, entry);
        if (word) charge(word.end - word.index + 1 + STEP_WORD);
      }
      if (!entry || entry[1]) break;
      words.push(entry[0]);
      position = entry[0][1];
      if (position - entry[0][0] >= WINDOW) {
        reach = position;
        break;
      }
    }
    let path = null, name = null, argumentValue = null;
    const positional = [];
    let index = 0;
    while (index < words.length) {
      const [start, end] = words[index++];
      const parameter = psParameter.exec(value.slice(start, end));
      if (!parameter) {
        positional.push([start, end]);
        continue;
      }
      const kind = psArgumentKind(parameter.groups.name.toLowerCase());
      const parameterEnd = start + parameter[0].length;
      let argument = null;
      if (parameter.groups.colon) {
        if (parameterEnd < end) argument = [parameterEnd, end];
        else if (index < words.length) argument = words[index++];
      } else if (psTakesArgument.has(kind) && index < words.length) {
        argument = words[index++];
      }
      if (argument && kind === 'value') argumentValue = argument;
      else if (argument && kind === 'path') path = argument;
      else if (argument && kind === 'name') name = argument;
    }
    if (path === null && positional.length) path = positional.shift();
    if (argumentValue === null && positional.length) argumentValue = positional[0];
    const found = path ? psPath.exec(value.slice(path[0], path[1])) : null;
    if (!found || !argumentValue) continue;
    let nameStart, nameEnd;
    if (found.groups.name) {
      [nameStart, nameEnd] = found.indices.groups.name.map(offset => offset + path[0]);
    } else if (name) {
      const named = psName.exec(value.slice(name[0], name[1]));
      if (!named) continue;
      [nameStart, nameEnd] = named.indices.groups.name.map(offset => offset + name[0]);
    } else continue;
    if (argumentValue[0] >= nameEnd) forms.push([nameStart, nameStart, nameEnd, argumentValue[0], 'ps']);
    else forms.push([argumentValue[0], nameStart, nameEnd, argumentValue[0], 'ps']);
  }
  return forms;
}

// What each turn of a loop of the analyzers costs on top of the characters that it reads (Kairos: the time of a turn
// over the time of a unit), the turn of a loop over the words of a line, and what the tight loop of a run of plain words
// of a list costs for each word.
const STEP = 150;
const STEP_WORD = 50;
const STEP_ITEM = 85;
// What a word of a list goes on to after its own end: a value ends at a blank or at one of ; , ) & } ] and a quote, and
// a pipe is none of them (`a|b` is one value), so the first word, the words of a list and `NAME=` end alike.
const itemTail = /[^ \t\r\n\f\v;,)&}\]"']*/y;
const plainWord = /^[^"'`\\$]+$/;
// ENV and ARG of a Dockerfile are not shell: no command ends at ; or &, no structure at , ) } ]. A word ends at a blank
// outside the quotes.
const dockerWord = /(?:"(?:[^"\\\r\n]|\\[^\n])*"?|'[^'\r\n]*'?|\\[^\r\n]|[^ \t\r\n"'\\])+/y;
const dockerTail = /[^ \t\r\n\f\v"']*/y;
// The value of an assignment that is the first thing on its line (.env, ini, YAML, ENV KEY=VALUE of a Dockerfile) is not
// inline structured text: its plain word goes on through `;`, `,` and `&` (unless the next field, `name=`, follows) up
// to a blank, a quote, a backslash or a `) } ]`. Where the line starts is looked for within 200 characters.
const lineHead = /^[ \t]*(?:export[ \t]+)?$/;
const dockerHead = /^[ \t]*(?:ENV|ARG)[ \t]+(?:[A-Za-z_][A-Za-z0-9_.-]*=[^ \t\r\n"']*[ \t]+)*$/;
const yamlHead = /^[ \t]*(?:-[ \t]+)*$/;
const lineValue = /(?:[^ \t\r\n"'\\)}\];,&]|[;,&](?![A-Za-z_][A-Za-z0-9_.-]*=))+/y;
// The characters that the server's test `text[end] in _SPN + '\r\n'` accepts after a closing , ; or &: its blanks as
// written in the class, backslash, t, r and n included.
const lineValueClosers = ' \\t\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000\\r\\n\r\n';
// What follows a run of backticks without being a word glued to it, and what can follow a closing quote without being
// pasted to it.
const PASTED_AFTER_TICK = new Set(['', ...MYSQL_BLANKS, ...'\r\n.,;:!?)]}>"\'`']);
const PASTED_AFTER = new Set([...MYSQL_BLANKS, ...'\r\n.,;:!?)]}>"\'`']);
const isWordCharacter = character => /^[\p{L}\p{N}]$/u.test(character) || '_"\'$'.includes(character);

// Whether the quote at index closes a stretch opened by `closer`: a backslash escapes a double quote and a backtick, and
// `'\''` (a quote, an escaped quote, a quote) goes on inside a single-quoted stretch.
function closes(value, index, closer) {
  if (!closer || value.slice(index, index + 1) !== closer) return false;
  if (closer === "'") return !(value.startsWith("'\\''", index) || (index >= 2 && value.startsWith("\\''", index - 1)));
  const slashes = index - backslashStart(value, index);
  return slashes % 2 === 0;
}

// indexOf within [start, end), charged for the characters that it reads whether it finds the needle or not.
function find(value, needle, start, end) {
  const local = value.slice(start, end).indexOf(needle);
  const found = local >= 0 ? start + local : -1;
  charge((found >= 0 ? found : Math.min(end, value.length)) - start + 1);
  return found;
}

// The index of the end of the line that holds start, charged for the characters that it reads.
function lineEnd(value, start) {
  lineEndChars.lastIndex = start;
  const match = lineEndChars.exec(value);
  const end = match ? match.index : value.length;
  charge(end - start + 1);
  return end;
}

// The [start, length] of the run of backticks that holds index.
function tickRun(value, index) {
  let start = index;
  while (start && value[start - 1] === '`') start--;
  let end = index;
  while (end < value.length && value[end] === '`') end++;
  return [start, end - start];
}

// The length of the run of backticks that a code span has before position (one blank may follow it), or 0.
function openTicks(value, position) {
  let index = position;
  if (index && (value[index - 1] === ' ' || value[index - 1] === '\t')) index--;
  if (index && value[index - 1] === '`') return tickRun(value, index - 1)[1];
  return 0;
}

// Whether there is a line break in value[start:end], charged for the characters that it reads.
function crossesLine(value, start, end) {
  const match = searchWithin(/[\r\n]/, value, start, end);
  charge((match ? match.index : Math.max(end, start)) - start + 1);
  return match !== null;
}

// The index of the run of exactly `length` backticks that closes a code span (CommonMark: a longer or shorter run inside
// is content), within the window and the line, or -1.
function tickClose(value, start, length) {
  const limit = Math.min(value.length, start + WINDOW);
  let index = start, found;
  while ((found = find(value, '`', index, limit)) >= 0) {
    if (crossesLine(value, start, found)) return -1;
    const [first, run] = tickRun(value, found);
    if (first >= found && run === length) return found;
    index = found + Math.max(1, first + run - found);
  }
  return -1;
}

// The index of the quote that closes a stretch opened with `closer` before start, or -1 (within the window and the
// line). A closer of backticks is a code span: the run of exactly that many closes it.
function closingIndex(value, start, closer) {
  if (closer[0] === '`') return tickClose(value, start, closer.length);
  const limit = Math.min(value.length, start + WINDOW);
  let index = start, found;
  while ((found = find(value, closer, index, limit)) >= 0) {
    if (crossesLine(value, start, found)) return -1;
    if (closes(value, found, closer)) return found;
    index = found + 1;
  }
  return -1;
}

// pattern.matchAll, charged a turn for each match: what the loops do for each of them is the analysis.
function* chargedMatches(pattern, value) {
  for (const match of value.matchAll(pattern)) {
    charge(STEP);
    yield match;
  }
}

// Where the stretch that opens at start (a quote) ends, just after its closing quote, or -1 if it does not close in the
// line: a backslash escapes a double quote and a backtick.
function quotedEnd(value, start, quote, limit) {
  let index = start + 1;
  while (index < limit) {
    const found = find(value, quote, index, limit);
    if (found < 0 || crossesLine(value, index, found)) return -1;
    if (quote === "'" || closes(value, found, quote)) return found + 1;
    index = found + 1;
  }
  return -1;
}

const lineBlanks = MYSQL_BLANKS + '\r\n';

// Where the shell word that starts at begin ends: at a blank that is not escaped, at the end of the line or at a
// separator (; & | < > and a bare parenthesis) outside quotes. Its parts can be glued, as the shell does: text, a
// backslash and a blank, a stretch in "double" or 'single' quotes or in backticks, $(...) and ${...}, an escaped quote
// that opens a nested stretch and '\''. Inside a stretch quoted with `closer` the closing quote ends the word, unless a
// character of a word, or another quote that closes later in the line around a text without blanks, follows it. What it
// does not know where it ends is read to the end of the line, once. Every character that it reads is charged.
function shellWordEnd(value, begin, closer = '') {
  const limit = Math.min(value.length, begin + WINDOW);
  let position = begin;
  while (position < limit) {
    const character = value[position];
    if (lineBlanks.includes(character)) break;
    if (character === '\\') {
      let slashes = 0;
      while (value.startsWith('\\', position + slashes)) slashes++;
      const quote = value.slice(position + slashes, position + slashes + 1);
      if (quote === '"' || quote === "'" || quote === '`') {
        const found = find(value, '\\'.repeat(slashes) + quote, position + slashes + 1, limit);
        if (found >= 0 && !crossesLine(value, position, found)) {
          position = found + slashes + 1;  // an escaped quote opens a nested stretch
          continue;
        }
      }
      position += 2;  // an escaped blank, tab or character (or the end of the text)
      continue;
    }
    if (closer === "'" && value.startsWith("'\\''", position)) {
      position += 4;
      continue;
    }
    if (closer && character === closer && closes(value, position, closer)) {
      const following = value.slice(position + 1, position + 2);
      if (following && !PASTED_AFTER.has(following)) {
        position++;  // a character of a word pasted after the closing quote: part of the value
        continue;
      }
      if (following === '"' || following === "'" || following === '`') {
        const after = value.slice(position + 2, position + 3);
        const later = following === closer ? -1 : find(value, following, position + 2, limit);
        if (following === closer) {
          if (after && !PASTED_AFTER.has(after)) {
            position++;  // the stretch closes and opens again around the next word: the same string
            continue;
          }
        } else if (later >= 0) {
          const between = value.slice(position + 2, later);
          if (![...lineBlanks].some(blank => between.includes(blank))) {
            position++;  // a stretch pasted after the closing quote, around a text without blanks
            continue;
          }
        } else if (after && !PASTED_AFTER.has(after)) {
          position++;  // a quote that opens a stretch of a word and never closes: read on
          continue;
        }
      }
      break;
    }
    if (character === '"' || character === "'" || character === '`') {
      const end = quotedEnd(value, position, character, limit);
      if (end < 0) {
        position = lineEnd(value, position);  // does not close in the line: the value is the rest of it
        break;
      }
      position = end;
      continue;
    }
    if (character === '$' && (value[position + 1] === '(' || value[position + 1] === '{')) {
      const [opening, closing] = value[position + 1] === '(' ? ['(', ')'] : ['{', '}'];
      let depth = 1, index = position + 2;
      while (index < limit && depth && value[index] !== '\r' && value[index] !== '\n') {
        depth += (value[index] === opening) - (value[index] === closing);
        index++;
      }
      charge(index - position);
      if (depth) {
        position = lineEnd(value, position);  // never closes in the line: the rest of it
        break;
      }
      position = index;
      continue;
    }
    if (';&|<>()'.includes(character)) break;
    position++;
  }
  charge(position - begin + 1);
  if (position >= limit && position < value.length && !lineBlanks.includes(value[position])) {
    position = lineEnd(value, position);  // past the window: the value is the rest of the line
  }
  return Math.min(position, value.length);
}

// Where the name of the mysql command that starts at position ends, and whether it is mysqldump or its kind; null if
// the words from position are not a mysql command. Before it can come wrappers (sudo -u mysql, env X=1, timeout -k 1 5s,
// nohup...) with their options, assignments and numbers, or `docker exec ...`, as many as fit in the window.
function mysqlCommandAt(value, position) {
  let valueNext = false;
  const origin = position;
  let step = -1;
  while (position - origin < WINDOW) {
    step++;
    mysqlWord.lastIndex = position;
    const found = mysqlWord.exec(value);
    if (found) return [mysqlWord.lastIndex, Boolean(found.groups.dump)];
    shellToken.lastIndex = position;
    const token = shellToken.exec(value);
    if (!token) return null;
    const tokenEnd = shellToken.lastIndex;
    charge(token[0].length + 1 + STEP_WORD);
    const word = token[0];
    if (!step && !mysqlWrappers.has(word) && !mysqlRunners.has(word)) return null;
    blankRun.lastIndex = tokenEnd;
    if (!blankRun.exec(value)) return null;
    const gapEnd = blankRun.lastIndex;
    shellToken.lastIndex = gapEnd + 4;
    if (mysqlRunners.has(word) && value.startsWith('exec', gapEnd) && !shellToken.exec(value)) {
      // docker exec -i name mysql: any words up to 200 characters on the line, then the command
      let limit = Math.min(value.length, gapEnd + 200);
      const stop = searchWithin(commandStop, value, gapEnd, limit);
      if (stop) limit = stop.index;
      let blank = searchWithin(blankRunAnywhere, value, gapEnd, limit);
      while (blank) {
        mysqlWord.lastIndex = blank.end;
        const command = mysqlWord.exec(value);
        if (command) return [mysqlWord.lastIndex, Boolean(command.groups.dump)];
        blank = searchWithin(blankRunAnywhere, value, blank.end, limit);
      }
      return null;
    }
    position = gapEnd;
    // options, assignments, numbers and the value of an option are the wrapper's own words
    if (word.startsWith('-')) valueNext = !word.includes('=');
    else if (valueNext) valueNext = false;
    else if (!(mysqlAssignment.test(word) || mysqlDuration.test(word) || mysqlWrappers.has(word) || mysqlRunners.has(word))) return null;
  }
  return null;
}

// The -p of a mysql command whose name ends at position: its arguments are options (and the word after -h, -u, -P, -D,
// -S, -e), and one word that is not an option (a database; eight for mysqldump and its kind). The words are read up to
// the end of the command or the window. Past the window nothing is known of the line, so every -pVALUE of it is a
// password. A command inside a quoted stretch (`opener`) is read as any other; the opener decides only whether a -p
// followed by the closing quote has a value (a word pasted after that quote) and where the value ends. With the
// [start, end, begin of the value] of each -p, and where the reading ended.
function mysqlPasswordForms(value, position, dump, opener = '') {
  const limit = position + WINDOW;
  const allowed = dump ? 8 : 1;
  let words = 0, takes = false;
  for (;;) {
    let start = position;
    while (start < value.length && MYSQL_BLANKS.includes(value[start])) start++;
    if (start >= limit) break;
    const glued = start === position && (value[start] === '"' || value[start] === "'");
    if (start >= value.length || (start === position && !glued)) return [[], position];
    const token = matchWithin(mysqlArgument, value, start, limit);
    if (!token) {
      if (value[start] === '"' || value[start] === "'") break;  // a string that does not close in the window or the line
      return [[], position];
    }
    position = token.end;
    charge(position - start + 1 + STEP_WORD);
    const word = token.text;
    if (word.startsWith('-p') && (word.length > 2 || value[position] === '"' || value[position] === "'")) {
      const after = start + 2;
      if (opener && !glued && closes(value, after, opener)) {
        const following = value.slice(after + 1, after + 2);
        if (following && !PASTED_AFTER.has(following)) return [[[start - 1, start + 2, after + 1]], position];
        return [[], position];
      }
      return [[[start - 1, start + 2, after]], position];
    }
    if (glued) continue;
    if (takes && !word.startsWith('-')) takes = false;
    else if (word.startsWith('-')) takes = mysqlTakesValue.test(word);
    else if (++words > allowed) return [[], position];
  }
  lineEndChars.lastIndex = position;
  const line = lineEndChars.exec(value);
  const end = line ? line.index : value.length;
  charge(end - position + 1);
  const found = [];
  for (const password of value.slice(position, end).matchAll(mysqlAnyPassword)) {
    const at = position + password.index;
    found.push([at, at + 3, at + 3]);
  }
  return [found, end];
}

// Where a word that starts at start and would end at end stops when it is inside a quoted stretch that closes at stop
// (-1: it does not close). The closing quote ends the word, unless the shell glues something to it: then the word goes
// on to the end of what is glued. A code span (backticks) is Markdown, not shell: what follows its closing is text.
function wordLimit(value, start, end, stop, closer) {
  if (!(start < stop && stop < end)) return end;
  if (closer[0] !== '`') {
    const glued = shellWordEnd(value, start, closer);
    if (glued > stop) return Math.max(glued, stop);
  }
  return stop;
}

// The words after the first one of a `set` command, as [start, end], up to the end of the command (or the first /X
// option). A word that fills the window is cut there and goes on to the next blank. With the position where the last
// word read ends: the commands that start before it are inside it.
function setListItems(value, position, options = false, closer = '', docker = false) {
  const spans = [];
  let reach = 0;
  let stop = value.length;
  if (closer) {  // a command inside a quoted stretch: its words end with the stretch
    const found = closingIndex(value, position, closer);
    if (found >= 0) stop = found;
  }
  const [pattern, tail] = docker ? [dockerWord, dockerTail] : [setWord, itemTail];
  let word = matchWithin(pattern, value, position);  // the first word is the value of the first form, not an item
  let first = true;
  while (word) {
    const start = word.index;
    let end = word.end;
    charge(end - start + 1 + STEP_WORD);
    if (end - start >= WINDOW) {
      setRest.lastIndex = end;
      setRest.exec(value);
      end = setRest.lastIndex;
    }
    end = matchWithin(tail, value, end).end;
    end = wordLimit(value, start, end, stop, closer);
    if (!first) spans.push([start, end]);
    first = false;
    reach = Math.max(reach, end);  // what is read of the line as a list is not read again for a `set` inside it
    setGap.lastIndex = end;
    const gap = setGap.exec(value);
    word = gap ? matchWithin(pattern, value, setGap.lastIndex) : null;
    if (!(word && word.index < stop && value[word.index] !== '#' && !(options && setxOption.test(word.text)))) break;
  }
  return [spans, reach];
}

// The forms of `set NAME a b`: the first word, and the others when the name is secret (fish lists, Dockerfile ENV). The
// plain words of the list go in runs, one form for each run ('sl'); a word with a quote or an escape keeps a form of its
// own, so that its quotes stay. With the position where the last word read ends.
function wordListForms(value, match, options = false, closer = '', docker = false) {
  const [nameStart, nameEnd] = match.indices.groups.name;
  const end = match.index + match[0].length;
  const forms = [[nameStart, nameStart, nameEnd, end, (docker ? 'sd' : 'sw') + closer]];
  let reach = 0;
  if (secretKey(match.groups.name)) {
    const [spans, spansReach] = setListItems(value, end, options, closer, docker);
    reach = spansReach;
    let run = [];
    for (const [start, stop] of spans) {
      if (plainWord.test(value.slice(start, stop))) {
        run.push([start, stop]);
        continue;
      }
      if (run.length) {
        forms.push([run[0][0], nameStart, nameEnd, run[0][0], 'sl', run]);
        run = [];
      }
      forms.push([start, nameStart, nameEnd, start, '=']);
    }
    if (run.length) forms.push([run[0][0], nameStart, nameEnd, run[0][0], 'sl', run]);
  }
  return [forms, reach];
}

// Where the value ends when the assignment is the first thing on its line, or `begin` when it is not. `NAME=` of .env,
// ini and `ENV KEY=VALUE`, and `NAME:` of YAML: the plain word, through `;`, `,` and `&`.
function lineValueEnd(value, nameStart, begin, separator) {
  if (separator !== '=' && separator !== ':') return begin;
  const low = Math.max(0, nameStart - 200);
  // Only within the 200 characters before the name, as the server's rfind(low, name_start): a search back to the
  // start of the text for every name of a long line would cost the square of it.
  const back = value.slice(low, nameStart).lastIndexOf('\n');
  const line = back < 0 ? -1 : low + back;
  if (line < 0 && low) return begin;
  const head = value.slice(line + 1, nameStart);
  if (separator === ':') {
    if (!yamlHead.test(head) || ['-', '#', '&', '!', '*', '[', '{', '|', '>'].includes(value.slice(begin, begin + 1))) return begin;
  } else if (!(lineHead.test(head) || dockerHead.test(head))) return begin;
  const word = matchWithin(lineValue, value, begin, Math.min(value.length, begin + WINDOW));
  if (!word) return begin;
  let end = word.end;
  if (end - begin >= WINDOW) {
    setRest.lastIndex = end;
    setRest.exec(value);
    end = setRest.lastIndex;
  }
  charge(end - begin + 1);
  if (end > begin + 1 && ',;&'.includes(value[end - 1]) && (end === value.length || lineValueClosers.includes(value[end]))) {
    end--;  // the punctuation that closes the word is not part of it
  }
  return end;
}

// Where the command substitution that starts at the match ends, or -1 if it never closes.
function substitutionEnd(value, substitution, missing) {
  const start = substitution.index + substitution[0].length;
  if (start >= (missing.get(substitution[0]) ?? value.length + 1)) return -1;
  let end = -1;
  if (substitution[0] === '`') {
    end = find(value, '`', start, value.length);
    if (end >= 0) end++;
  } else {
    let depth = 1;
    substitutionToken.lastIndex = start;
    for (let token; (token = substitutionToken.exec(value));) {
      charge(STEP);
      if (token[0] === '(' || token[0] === ')') {
        depth += token[0] === '(' ? 1 : -1;
        if (!depth) { end = substitutionToken.lastIndex; break; }
      }
    }
  }
  if (end < 0) missing.set(substitution[0], start);
  return end;
}

// The text of an element named by its key, name or property attribute, and its value attributes.
function* xmlAttributeForms(value) {
  const missing = new Map();
  for (const tag of chargedMatches(xmlStartTag, value)) {
    const attributes = tag.groups.attributes;
    if (!xmlKeyHint.test(attributes)) continue;
    // Tags do not overlap, so each attribute list is read once.
    const offset = tag.indices.groups.attributes[0];
    const tagEnd = tag.index + tag[0].length;
    const name = tag.groups.tag;
    const meta = name.toLowerCase() === 'meta';
    const tokens = [];
    for (const token of attributes.matchAll(xmlAttribute)) {
      tokens.push(token);
      if (tokens.length >= 64) break;
    }
    // The value attributes, before or after the key: value=, and content= of a <meta>.
    const values = tokens.filter(token => token.groups.value !== undefined && (
      token.groups.name.toLowerCase() === 'value' || (meta && token.groups.name.toLowerCase() === 'content')));
    let texts;
    for (const token of tokens) {
      const attribute = token.groups.name.toLowerCase();
      const raw = token.groups.value;
      if (raw === undefined || !['key', 'name', 'property'].includes(attribute) || (attribute === 'property' && !meta)) continue;
      const quoted = isQuote(raw[0]);
      const key = xmlKeyValue.exec(quoted ? raw.slice(1, -1) : raw);
      if (!key) continue;
      const base = token.indices.groups.value[0] + offset + Number(quoted);
      const nameStart = base + key.indices.groups.name[0], nameEnd = base + key.indices.groups.name[1];
      if (texts === undefined) {
        if (attributes.endsWith('/') || htmlVoid.has(name.toLowerCase())) {
          // No content of its own: the text up to a closing tag of its name, or the text that touches a self-closed tag.
          texts = xmlContentTexts(value, tagEnd, name, missing, true);
          if (!texts.length && attributes.endsWith('/') && tagEnd < value.length && !' \t\r\n<'.includes(value[tagEnd])) {
            texts = [tagEnd];
          }
        } else {
          // <entry key="NAME">v</entry>, <property name="NAME"><value>v</value></property>, CDATA, a list of values.
          texts = xmlContentTexts(value, tagEnd, name, missing);
        }
      }
      for (const found of values) {
        const begin = found.indices.groups.value[0] + offset;
        yield [begin, nameStart, nameEnd, begin, isQuote(value[begin]) ? '=' : 'a'];
      }
      for (const begin of texts) yield [begin, nameStart, nameEnd, begin, '>'];
    }
  }
}

// Names whose value follows a call, an index, a shell command or XML.
function namedForms(value) {
  const forms = [];
  const patterns = [];
  if (value.includes('[')) patterns.push(indexedAssignment);
  if (value.includes('(')) patterns.push(setterCall);
  if (value.includes('=')) patterns.push(xmlSetting);
  for (const pattern of patterns) {
    for (const match of chargedMatches(pattern, value)) {
      const [nameStart, nameEnd] = match.indices.groups.name;
      forms.push([match.indices.groups.quote[0], nameStart, nameEnd, match.index + match[0].length, '=']);
    }
  }
  const named = (pattern, form) => {
    for (const match of chargedMatches(pattern, value)) forms.push(form(match, match.indices.groups.name));
  };
  if (value.includes('set') || value.includes('SET')) {
    let reach = 0;
    for (const match of chargedMatches(shellSet, value)) {
      // Without a flag only an upper-case name, so that prose keeps its words.
      const { name, command, flags } = match.groups;
      if (!flags && !isUpper(name) && !['setenv', 'SETENV', 'setx', 'SETX', 'SET'].includes(command)) continue;
      if (match.index < reach) continue;  // inside a word already read: it is not read for more commands
      // A command inside a quoted stretch or a code span ends with it.
      let opener = match.index && '"\'`'.includes(value[match.index - 1]) ? value[match.index - 1] : '';
      if (opener === '`') opener = '`'.repeat(tickRun(value, match.index - 1)[1]);
      // The words after the value of setx are options (/M, /S server) as soon as one starts with a slash and a letter.
      const [found, foundReach] = wordListForms(value, match, command === 'setx' || command === 'SETX', opener);
      reach = foundReach;
      forms.push(...found);
    }
    for (const match of chargedMatches(cmdSet, value)) {
      if (!secretKey(match.groups.name)) continue;
      const [nameStart, nameEnd] = match.indices.groups.name;
      const quoted = match.groups.quote !== undefined;
      forms.push([nameStart - (quoted ? 2 : 1), nameStart, nameEnd, match.index + match[0].length, quoted ? 'qc' : 'm']);
    }
  }
  if (value.split(':', 5).length === 5) {
    for (const match of chargedMatches(pgpass, value)) {
      if (!pgpassLine(match)) continue;
      const [start, end] = match.indices.groups.name;
      forms.push([start, start, end, match.indices.groups.password[0], 'l', 'password']);
    }
  }
  if (value.includes('password')) named(netrc, (match, [start, end]) => [start, start, end, match.index + match[0].length, '=']);
  if (value.includes('set')) named(configSet, (match, [start, end]) => [start, start, end, match.index + match[0].length, '=']);
  if (value.includes('-pass')) {
    named(opensslPass, (match, [start, end]) => [start, start, end, match.index + match[0].length,
      { '"': 'qd', "'": 'qs' }[match.groups.quote] ?? '=', 'password']);
  }
  if (value.includes('-p')) {
    named(passwordFlag, (match, [start, end]) => [start, start, end, match.index + match[0].length, '=', 'password']);
    let reach = 0;
    for (const begin of chargedMatches(mysqlStart, value)) {
      const at = begin.index + begin[0].length;
      if (at < reach) continue;
      const command = mysqlCommandAt(value, at);
      if (!command) continue;
      // Inside a quoted stretch (a Markdown code span, a bash -c string) its closing quote ends the command.
      const opener = begin.index && '"\'`'.includes(value[begin.index - 1]) ? value[begin.index - 1] : '';
      const [found, foundReach] = mysqlPasswordForms(value, command[0], command[1], opener);
      reach = foundReach;
      for (const [start, end, valueStart] of found) {
        // `"mysql -p"S3cr3t X"`: the value starts after the closing quote that follows -p ('mq').
        const pasted = Boolean(opener) && valueStart === end + 1 && value[end] === opener;
        forms.push([start, start, end, valueStart, opener ? (pasted ? 'mq' : 'mp') + opener : '=', 'password']);
      }
    }
  }
  if (/ENV|ARG|env|arg/.test(value)) {
    let reach = 0;
    for (const match of chargedMatches(dockerEnv, value)) {
      if ((isUpper(match.groups.command) || isUpper(match.groups.name)) && match.index >= reach) {
        const [found, foundReach] = wordListForms(value, match, false, '', true);
        reach = foundReach;
        forms.push(...found);
      }
    }
  }
  if (value.includes('fetch')) {
    named(envFetchBlock, (match, [start, end]) => [match.indices.groups.quote[0], start, end, match.index + match[0].length, '=']);
  }
  if (value.includes(':')) forms.push(...envItemForms(value));
  if (value.includes('${')) named(bracedEnv, (match, [start, end]) => [match.index, start, end, match.index + match[0].length, '=']);
  if (value.includes('</') || value.includes('<![CDATA[')) {
    for (const match of chargedMatches(xmlElement, value)) {
      const [nameStart, nameEnd] = match.indices.groups.name;
      forms.push([match.index, nameStart, nameEnd, match.index + match[0].length, '>']);
    }
  }
  if (value.includes('<') && value.includes('=')) forms.push(...xmlAttributeForms(value));
  return forms.sort((a, b) => a[0] - b[0]);
}

// pattern.search from a position, remembering the last result: scans that move forward share one search of the text.
// A result stays valid for a later position up to where it begins, and a miss for every position after it.
class Finder {
  constructor(pattern, value) {
    this.pattern = pattern;
    this.value = value;
    this.origin = 0;
    this.match = null;
    this.missing = value.length + 1;
  }
  find(position) {
    if (position >= this.missing) return null;
    const match = this.match;
    if (match && this.origin <= position && position <= match.index) return match;
    this.pattern.lastIndex = position;
    const found = this.pattern.exec(this.value);
    charge((found ? found.index : this.value.length) - position + 1);  // what a search reads, found or not
    if (!found) this.missing = position;
    else {
      this.origin = position;
      this.match = found;
    }
    return found;
  }
}

const heredocStart = /<<-?[ \t]*(["']?)([A-Za-z_][A-Za-z0-9_]*)\1[^\r\n]*(?:\r?\n|$)/g;

// The bodies of the here-documents (<<EOF ... EOF): a string there can run over lines. One that never ends, or whose end
// is past the window, is read to the window.
function heredocSpans(value) {
  const spans = [];
  let position = 0;
  for (;;) {
    heredocStart.lastIndex = position;
    const match = heredocStart.exec(value);
    if (!match) break;
    const word = match[2];
    const bodyStart = match.index + match[0].length;
    let search = bodyStart;
    const limit = Math.min(value.length, search + WINDOW);
    let end = limit;
    for (let index; (index = value.indexOf(word, search)) >= 0 && index + word.length <= limit;) {
      charge(STEP);
      search = index + word.length;
      let start = index;
      while (start > bodyStart && index - start < 256 && (value[start - 1] === ' ' || value[start - 1] === '\t')) start--;
      if ((start === bodyStart || value[start - 1] === '\n') && (search === value.length || value[search] === '\r' || value[search] === '\n')) {
        end = index;
        break;
      }
    }
    spans.push([bodyStart, end]);
    position = Math.max(end, bodyStart);
    if (end === value.length) break;
  }
  return spans;
}

// What the scan of one text shares: where the next separator and the next line end are, and the here-documents.
class Scan {
  constructor(value) {
    this.value = value;
    this.ends = new Finder(new RegExp(assignmentEnd.source, 'g'), value);
    this.eols = new Finder(new RegExp(lineEndChars.source, 'g'), value);
    this.fields = new Finder(new RegExp(fieldEnd.source, 'g'), value);
    this.heredocs = null;
    this.words = new Finder(new RegExp(yamlWordEnd.source, 'g'), value);
    this.properties = [0, 0];
  }
  // Where the anchors and tags that start at position end, or -1. The names inside a run of them share its end.
  yamlProperties(position) {
    if (this.value[position] !== '&' && this.value[position] !== '!') return -1;
    const word = this.words.find(position + 1);
    if (!word || word.index === position + 1 || (word[0] !== ' ' && word[0] !== '\t')) return -1;
    let [start, end] = this.properties;
    if (!(start <= position && position < end)) {
      yamlProperties.lastIndex = position;
      yamlProperties.test(this.value);
      end = yamlProperties.lastIndex;
      this.properties = [position, end];
      charge(end - position);
    }
    return end;
  }
  // Where the line that holds position ends, or the window after it if that is first.
  lineLimit(position) {
    const line = this.eols.find(position);
    return Math.min(line ? line.index : this.value.length, position + WINDOW);
  }
  inHeredoc(position) {
    this.heredocs ??= this.value.includes('<<') ? heredocSpans(this.value) : [];
    let low = 0, high = this.heredocs.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (this.heredocs[middle][0] < position + 1) low = middle + 1;
      else high = middle;
    }
    const index = low - 1;
    return index >= 0 && this.heredocs[index][0] <= position && position < this.heredocs[index][1] + 1;
  }
}

function* allAssignmentNames(value) {
  const forms = namedForms(value);
  if (!forms.length) { yield* separatorAndFlagNames(value); return; }
  let next = 0;
  for (const name of separatorAndFlagNames(value)) {
    while (next < forms.length && forms[next][0] < name[0]) yield forms[next++];
    yield name;
  }
  while (next < forms.length) yield forms[next++];
}

function* separatorAndFlagNames(value) {
  const names = assignmentNames(value);
  if (!value.includes('-')) { yield* names; return; }
  const flags = flagNames(value);
  let flag = flags.next();
  for (const name of names) {
    while (!flag.done && flag.value[0] <= name[0]) {
      yield flag.value;
      flag = flags.next();
    }
    yield name;
  }
  while (!flag.done) {
    yield flag.value;
    flag = flags.next();
  }
}

function* assignmentNames(value) {
  const boundaries = nameBoundaries(value);
  // A name cannot cross a separator. Walk back from each separator once,
  // counting a Unicode escape as one name character without decoding it.
  // A no-break space (U+00A0, U+202F), an ideographic space (U+3000) or the
  // spaces U+1680, U+2000 to U+200A and U+205F can surround the separator. The full-width equals sign and colon (U+FF1D,
  // U+FF1A) and the small equals sign (U+FE66) act as a plain equals sign, and
  // += appends a value as = assigns it.
  for (const separator of value.matchAll(/[A-Za-z0-9_.'"-][ \t\r\n\f\v\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]*(?:\+(?==))?(=>|[=:\uff1d\uff1a\ufe66])[ \t\r\n\f\v\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]*/g)) {
    let end = separator.index + 1;
    if (isQuote(value[end - 1])) end = backslashStart(value, end - 1);

    if (end < 3 || !nameCharacter.test(value[end - 2]) || !nameCharacter.test(value[end - 3])) continue;
    let start = end, nameStart = -1;
    const escapedStarts = [];
    charge(STEP);  // a separator that may have a name before it: up to 128 steps back from it
    for (let length = 1; length <= 128; length++) {
      if (start >= 6 && value[start - 6] === '\\' && value[start - 5] === 'u'
          && hex.test(value.slice(start - 4, start))) {
        // The 'u' can start a literal five-character name suffix.
        // After a name character, only the second slash can start
        // a match. The rest of the run would repeat the same escape.
        if (length + 4 <= 128) nameStart = start - 5;
        start = backslashStart(value, start - 5);
        let firstAllowed = start;
        if (start && nameCharacter.test(value[start - 1])) firstAllowed++;
        if (value[firstAllowed] === '\\') nameStart = firstAllowed;
      } else {
        if (!start || !nameCharacter.test(value[start - 1])) break;
        start--;
        if (!nameInitial.test(value[start])) continue;
        if (!start || !nameCharacter.test(value[start - 1])) {
          nameStart = start;
        } else if (boundaries.has(start) && !(
          value[start - 6] === '\\' && value[start - 5] === 'u'
          && hex.test(value.slice(start - 4, start))
          && nameCharacter.test(String.fromCharCode(parseInt(value.slice(start - 4, start), 16)))
        )) {
          escapedStarts.push(start);
        }
      }
    }

    let normalized;
    const escaped = escapedStarts.length && escapedName(value, escapedStarts, end);
    if (escaped) [nameStart, normalized] = escaped;
    if (nameStart < 0) continue;
    let matchStart = nameStart;
    if (isQuote(value[nameStart - 1])) {
      matchStart = backslashStart(value, nameStart - 1);
      if (matchStart && nameCharacter.test(value[matchStart - 1])) matchStart++;
    }
    const operator = wideSeparators.has(separator[1]) ? '=' : separator[1];
    yield [matchStart, nameStart, end, separator.index + separator[0].length, operator, normalized];
  }
}

const wideSeparators = new Set(['\uff1d', '\uff1a', '\ufe66']);

function isJsonMember(value, matchStart, nameStart, nameEnd, separator) {
  if (separator !== ':' || nameStart !== matchStart + 1
      || value[matchStart] !== '"' || value[nameEnd] !== '"') return false;
  let index = matchStart - 1;
  while (index >= 0 && /[ \t\r\n\f\v]/.test(value[index])) index--;
  return value[index] === '{' || value[index] === ',' ||
    value.endsWith('[REDACTED]', index + 1) || value.endsWith('[REDACTADO]', index + 1);
}

const containerOpener = { ']': '[', '}': '{' };

// Whether index begins a list or object element: after the opener, a comma, a colon or an equals sign.
// Spaces before it may be raw or escaped (\n, \r, \t) as inside a JSON string.
function elementStart(value, index, start) {
  index--;
  while (index > start) {
    if (/[ \t\r\n\f\v]/.test(value[index])) index--;
    else if ('nrt'.includes(value[index]) && value[index - 1] === '\\') index = backslashStart(value, index) - 1;
    else break;
  }
  return index >= start && '[{,:='.includes(value[index]);
}

const stringPrefixes = new Set(['br', 'rb', 'fr', 'rf']);
const wordBefore = (value, index) => unicodeTokenWord.test(value.slice(Math.max(0, index - 2), index));

// Whether a quote at index, or at the end of the backslash run at index, opens a string.
// A double quote opens one where an element begins. A single quote or a
// backtick also opens one after a character that is not a word character,
// or after a string prefix (b, f, r, u, br, rb, fr, rf) that does not follow
// one, so an apostrophe between two words or after a word is text.
function stringOpens(value, index, start, character) {
  if (character !== '"') {
    // Before the start of the text there is no word character.
    if (index < 1 || !wordBefore(value, index)) return true;
    if ('bfruBFRU'.includes(value[index - 1]) && !wordBefore(value, index - 1)) return true;
    if (index >= 2 && stringPrefixes.has(value.slice(index - 2, index).toLowerCase()) && !wordBefore(value, index - 2)) {
      return true;
    }
  }
  return elementStart(value, index, start);
}

// End of the list or object that opens at start, or of the text if it never closes.
// A double quote opens a string anywhere; a single quote or a backtick where
// stringOpens says so, so an apostrophe inside or after a word is text. A
// quote after an odd run of backslashes (JSON inside a string) also opens a
// string there, and only a quote with the same escaping closes it.
// That escaping, or the one of the name (level), is the escaping of the
// enclosing string: other quotes count their backslashes at that level, and
// an unescaped double quote that does not begin an element ends the
// enclosing string, so the container does not close. Inside a string only
// its own quote closes it, and a closer of the other type closes nothing.
function containerEnd(value, start, level = 0) {
  const token = /[\[\]{}"'`\\]/g;
  const backslashes = /\\+/y;
  const stack = [];
  let quote = null;
  token.lastIndex = start;
  for (let match = token.exec(value); match; match = token.exec(value)) {
    const at = match.index;
    let character = match[0], count = 0;
    if (character === '\\') {
      backslashes.lastIndex = at;
      backslashes.exec(value);
      const run = backslashes.lastIndex;
      if (run === value.length) break;
      count = run - at;
      character = value[run];
      token.lastIndex = run + 1;
      // An odd run escapes the next character, inside or outside a string.
      if (!'"\'`'.includes(character) && (count % 2 || !'[]{}'.includes(character))) continue;
    }
    if ('"\'`'.includes(character)) {
      if (quote) {
        const [closing, width, period] = quote;
        if (character === closing && count >= width && !((count - width) % period)) quote = null;
      } else if (count % 2) {
        if (stringOpens(value, at, start, character)) {
          quote = [character, count, 2 * count + 2];
          level ||= count;
        }
      } else if (count % (2 * level + 2)) continue;
      else if (stringOpens(value, at, start, character)) quote = [character, 0, 2 * level + 2];
      else if (character === '"') {
        if (level) break;
        quote = [character, 0, 2];
      }
    } else if (quote) continue;
    else if (character === '[' || character === '{') stack.push(character);
    else if (stack[stack.length - 1] === containerOpener[character]) {
      stack.pop();
      if (!stack.length) return token.lastIndex;
    }
  }
  return value.length;
}

const yamlItem = /-(?=[ \t\r\n]|$)/y;
const yamlLineIndent = /[ \t]*/y;
const yamlProperties = /(?:[&!][^ \t\r\n\f\v,\[\]{}]+[ \t]+)+/y;
const yamlWordEnd = /[ \t\r\n\f\v,\[\]{}]/g;  // what ends an anchor or a tag
const yamlBlock = /[|>](?:([1-9])[+-]?|[+-]([1-9])?)?[ \t]*(?:#|\r?\n)/y;
const yamlIndent = / */y;
const yamlEmphasis = /\*+[ \t]*/y;
const yamlValueOpeners = /(?:-[ \t]+)*[\[{ \t]*/y;
const wordAfter = /^[\p{L}\p{N}_]/u;

function yamlIndentEnd(value, position) {
  yamlLineIndent.lastIndex = position;
  yamlLineIndent.exec(value);
  return yamlLineIndent.lastIndex;
}

function yamlLineEnd(value, position) {
  const found = /[\r\n]/g;
  found.lastIndex = position;
  return found.exec(value)?.index ?? value.length;
}

function yamlNextLine(value, stop) {
  return stop + (value.startsWith('\r\n', stop) ? 2 : 1);
}

// Line bounds that several names can ask about, each region read once.
class YamlLines {
  constructor(value) {
    this.value = value;
    this.end = [-1, -1];
    this.start = [0, 0];
    this.content = [-1, -1, null];
    this.column = [-1, 0];
    this.words = new Finder(new RegExp(yamlWordEnd.source, 'g'), value);
    this.word = [-1, 0];
    this.quotes = null;
  }

  // Where the anchor or tag at position ends, with the blanks after it, or -1 if it is only its sign.
  propertyEnd(position) {
    const stop = this.words.find(position + 1)?.index ?? this.value.length;
    if (stop <= position + 1) return -1;
    if (this.word[0] !== stop) this.word = [stop, yamlIndentEnd(this.value, stop)];
    return this.word[1];
  }

  // Indentation of the content of the line at start, past its leading dashes.
  nameColumn(start) {
    let [line, column] = this.column;
    if (line !== start) {
      const value = this.value;
      let position = yamlIndentEnd(value, start);
      while (value[position] === '-' && (value[position + 1] === ' ' || value[position + 1] === '\t')) {
        position = yamlIndentEnd(value, position + 1);
      }
      column = position - start;
      this.column = [start, column];
    }
    return column;
  }

  // Quotes of character after exactly count backslashes in [start, end), from an index built once.
  *fieldQuotes(character, count, start, end) {
    if (!this.quotes) {
      this.quotes = new Map();
      for (const found of this.value.matchAll(/(?<!\\)\\*["']/g)) {
        const key = found[0].at(-1) + (found[0].length - 1);
        if (!this.quotes.has(key)) this.quotes.set(key, []);
        this.quotes.get(key).push(found.index + found[0].length - 1);
      }
    }
    const positions = this.quotes.get(character + count) ?? [];
    let low = 0, high = positions.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (positions[middle] < start) low = middle + 1;
      else high = middle;
    }
    for (let index = low; index < positions.length && positions[index] < end; index++) yield positions[index];
  }

  lineEnd(position) {
    let [start, end] = this.end;
    if (!(start <= position && position <= end)) {
      end = yamlLineEnd(this.value, position);
      this.end = [position, end];
    }
    return end;
  }

  lineStart(position) {
    let [start, checked] = this.start;
    if (position < start) [start, checked] = [0, 0];
    if (position > checked) {
      const span = this.value.slice(checked, position);
      // Without a break in the span, the line still starts where it did.
      const last = Math.max(span.lastIndexOf('\n'), span.lastIndexOf('\r'));
      if (last >= 0) start = checked + last + 1;
      checked = position;
    }
    this.start = [start, checked];
    return start;
  }

  // First line after the break at position that is not blank or a comment:
  // its start, its content and the least indentation of the comment lines
  // before it (-1 without comments). A later position in the same region
  // reuses the result: its comments are a subset, so the indentation can
  // only be lower, which widens the block.
  firstContent(position) {
    const [start, cached, known] = this.content;
    if (start <= position && position < cached) return known;
    const value = this.value;
    const origin = position;
    let line, result, lowest = -1;
    for (;;) {
      position = yamlNextLine(value, position);
      line = position;
      if (position >= value.length) { result = null; break; }  // past the end, a sticky pattern would start again at 0
      const content = yamlIndentEnd(value, position);
      if (content === value.length) { result = null; break; }
      if (value[content] === '\r' || value[content] === '\n') position = content;
      else if (value[content] === '#') {
        if (lowest < 0 || content - line < lowest) lowest = content - line;
        position = this.lineEnd(content);
        if (position === value.length) { result = null; break; }
      } else { result = [line, content, lowest]; break; }
    }
    this.content = [origin, result ? line : value.length + 1, result];
    return result;
  }
}

// Where the quoted field closes in [start, stop), at its backslashes, or -1.
// Its closer has the escaping of its opener and no word character after it
// (an apostrophe in a word is text). Two unescaped quotes in a row are an
// escaped quote, as in CSV, and close nothing.
function yamlFieldStop(value, lines, [character, count], start, stop) {
  let doubled = -1;
  for (const index of lines.fieldQuotes(character, count, start, stop)) {
    if (index === doubled) continue;
    const following = value[index + 1];
    if (!count && following === character) doubled = index + 1;
    else if (following === undefined || !wordAfter.test(value.slice(index + 1, index + 3))) return index - count;
  }
  return -1;
}

// Where the field closer may start on a line whose content begins at start.
// Content that opens with the quote of the field, after any dashes of nested
// items and any brackets, pairs that quote on its line: the closer comes
// after its pair, or not on this line if it has none.
function yamlValueQuote(value, lines, [character], start, stop) {
  yamlValueOpeners.lastIndex = start;
  yamlValueOpeners.exec(value);
  const position = Math.min(yamlValueOpeners.lastIndex, stop);
  let quote = position;
  while (quote < stop && value[quote] === '\\') quote++;
  if (quote >= stop || value[quote] !== character) return start;
  // A doubled quote pairs with itself, as an escaped quote of the field.
  for (const index of lines.fieldQuotes(character, quote - position, quote + 1, stop)) return index + 1;
  return stop;
}

function isYamlItem(value, position) {
  yamlItem.lastIndex = position;
  return yamlItem.test(value);
}

// A block sequence after a secret name with no value on its line.
// Returns the first item line, the item spans and the end of the last
// content line. The block ends at the first content line that is less
// indented than the name, or as indented without a dash. The column of the
// name is the indentation of its line past leading dashes. A name that opens
// a quoted field starts at column 0 and its block ends at the closing quote,
// which the walk looks for only on the lines of the block.
// broken: a line ends between the name and begin.
function yamlSequence(value, lines, matchStart, nameStart, nameEnd, begin, broken) {
  let first;
  if (broken) {
    // The separator crossed the line break, so begin starts a later line.
    const separator = value.slice(nameEnd, begin);
    const line = nameEnd + Math.max(separator.lastIndexOf('\n'), separator.lastIndexOf('\r')) + 1;
    if (yamlIndentEnd(value, line) !== begin) return null;
    first = [line, begin, -1];
    if (value[begin] === '#') {
      first = lines.firstContent(lines.lineEnd(begin));
      if (first && (first[2] < 0 || begin - line < first[2])) first = [first[0], first[1], begin - line];
    }
  } else {
    // Only a property, a Markdown emphasis closer or a comment may follow the name on its line.
    let position = begin;
    if (value[position] === '&' || value[position] === '!') {
      position = lines.propertyEnd(position);
      if (position < 0) return null;
    } else if (value[position] === '*') {
      yamlEmphasis.lastIndex = position;
      yamlEmphasis.test(value);
      position = yamlEmphasis.lastIndex;
    }
    if (value[position] === '#' && (value[position - 1] === ' ' || value[position - 1] === '\t')) {
      position = lines.lineEnd(position);
    }
    if (position === value.length || (value[position] !== '\r' && value[position] !== '\n')) return null;
    first = lines.firstContent(position);
  }
  if (!first || !isYamlItem(value, first[1])) return null;
  const [line, content, commentIndent] = first;
  let column, field = null;
  const opener = value[nameStart - 1];
  if (nameStart && (opener === '"' || opener === "'") && !['"', "'", '\\'].includes(value[nameEnd])) {
    field = [opener, nameStart - 1 - backslashStart(value, nameStart - 1)];
    column = 0;
    // The field closes before the first item.
    if (!lines.fieldQuotes(field[0], field[1], nameEnd, line).next().done) return null;
  } else {
    const lineStart = lines.lineStart(matchStart);
    column = lines.nameColumn(lineStart);
    // A comment less indented than the name before the first item
    // widens the block, as one between items does.
    if (commentIndent >= 0 && commentIndent < column) column = commentIndent;
  }
  const sequenceIndent = content - line;
  if (sequenceIndent < column) return null;
  const items = [];
  let body = -1, itemEnd = -1, blockEnd = -1;
  let position = line;
  for (;;) {
    const indentEnd = yamlIndentEnd(value, position);
    let stop = yamlLineEnd(value, indentEnd);
    let closed = false;
    if (indentEnd < stop) {
      const indent = indentEnd - position;
      const comment = value[indentEnd] === '#';
      const item = !comment && isYamlItem(value, indentEnd);
      if (!comment && (indent < column || (indent === column && !item))) break;
      // A comment less indented than the name widens the block, so
      // a name in it cannot leave the items after it outside.
      if (comment && indent < column) column = indent;
      const newItem = item && indent <= sequenceIndent;
      let start = -1;
      if (newItem) start = yamlIndentEnd(value, indentEnd + 1);
      else if (body < 0 && !comment) start = indentEnd;
      if (field) {
        const content = start < 0 || start >= stop ? indentEnd : start;
        const scan = comment ? indentEnd : yamlValueQuote(value, lines, field, content, stop);
        const closer = yamlFieldStop(value, lines, field, scan, stop);
        if (closer >= 0) {
          stop = closer;
          closed = true;
        }
      }
      if (indentEnd < stop) {
        let last = stop;
        while (value[last - 1] === ' ' || value[last - 1] === '\t') last--;
        if (newItem) {
          if (body >= 0) items.push([body, itemEnd]);
          body = start < stop ? start : -1;
        } else if (body < 0) {
          body = indentEnd;
        }
        if (body >= 0) itemEnd = last;
        if (!comment) blockEnd = last;
      }
    }
    if (closed || stop === value.length) break;
    position = yamlNextLine(value, stop);
  }
  if (body >= 0) items.push([body, Math.min(itemEnd, blockEnd)]);
  return [line, items, blockEnd];
}

// What can follow a quote that closes an outer string. Any other character means that the quote opens a string
// glued to the value, after a prefix, a placeholder or text: `f"x"`, `${X}"x"`, `abc"x"`.
const quoteClosers = new Set(' \t\r\n\f\v,;&}])>|:<\\');

// A placeholder is the whole value: the end of the text, a separator or a closing quote follows it. Text after it
// belongs to the value, so `[REDACTED]hunter2xyz` is a value.
const safePrefix = /(?:\[(?:REDACTED|REDACTADO)\]|\$\{[A-Za-z_][A-Za-z0-9_]*\})(?=$|[ \t\r\n\f\v,;)&}\]<>"']|\\+["']|\\[nrtfv])/iy;
const markerOpen = /\[(?:REDACTED|REDACTADO)/iy;

function assignments(value) {
  const quoteAt = /(\\*)(["'])/y;
  const markerOpenWhole = /^\[(?:REDACTED|REDACTADO)$/i;
  // The schemes of an Authorization header, Proxy-Authorization and X-*-Authorization; the credential is what follows.
  const basicScheme = /(?:Basic|Bearer|Token|Digest|ApiKey|Negotiate|NTLM|Bot|Hawk|OAuth|SharedKeyLite|SharedKey|AWS4-HMAC-SHA256)[ \t]+/iy;
  const authorizationName = /(?:^|[-_])authorization$/i;
  // Their credentials are a list of parameters: all of the line.
  const lineSchemes = new Set(['digest', 'hawk', 'oauth', 'aws4-hmac-sha256']);
  const basicValue = /[A-Za-z0-9+/]+={0,2}(?=$|[ \t\r\n\f\v,;&}\]"'])/y;
  const basicContinuation = /(?:\r\n|[\r\n])([ \t]*)([A-Za-z0-9+/]{8,}={0,2})(?=[ \t]*(?:[\r\n]|$))/y;
  const passBoolean = /(?:true|false)(?=$|[ \t\r\n\f\v;,)}\]&])/iy;
  const quotedNameAhead = /["'](?:[A-Za-z0-9_.-]|\\+u[0-9a-fA-F]{4}){3,128}\\*["'][ \t\r\n\f\v]*(?:=>|[=:])/y;
  const jsonScalar = /(?:-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?|true|false|null)(?=[ \t\r\n]*[,}])/y;
  const escapedSpace = /(?:\\+[nrt][ \t]*)+/y;
  const sameLineItem = /-[ \t]+(?=[^ \t\r\n])/y;
  let position = 0, output = '', changed = false;
  const scan = new Scan(value);
  const publicNames = new Set();
  const unclosed = new Set();
  const substitutionMissing = new Map();
  let substitutionCache = { from: Infinity, match: null };
  // The first command substitution in [search, end), remembering the last search so that a text is read once.
  const substitutionIn = (search, end) => {
    const cached = substitutionCache;
    if (!(cached.from <= search && (!cached.match || cached.match.index >= search))) {
      substitutionStart.lastIndex = search;
      substitutionCache = { from: search, match: substitutionStart.exec(value) };
    }
    const match = substitutionCache.match;
    return match && match.index < end ? match : null;
  };
  // Whether position holds a quote, with its backslashes, that opens a string glued to what precedes it. An escaped
  // quote opens one only if it closes within the line (and the window): otherwise it ends an outer string.
  const opensPastedString = at => {
    quoteAt.lastIndex = at;
    const quote = quoteAt.exec(value);
    if (!quote || quoteAt.lastIndex >= value.length || quoteClosers.has(value[quoteAt.lastIndex])) return false;
    if (quote[1]) {
      const after = quoteAt.lastIndex;
      return assignmentQuoteEnd(value, quote, after, false, unclosed, scan.lineLimit(after)) >= 0;
    }
    return true;
  };
  // Whether the plain quote at `at` opens a string that closes within its line.
  const plainQuoteCloses = at => {
    const quote = value[at];
    const after = at + 1;
    const triple = value.startsWith(quote + quote, after);
    return assignmentQuoteEnd(value, [quote, '', quote], after, triple, unclosed, triple ? undefined : scan.lineLimit(after)) >= 0;
  };
  // A placeholder that is the whole value: no string follows it glued to it. The server's own marker is
  // [REDACTADO], so [REDACTED]"x" is a string glued to a marker there. Here [REDACTED] is ours, and a rescan of our
  // own output has to keep it: an earlier redaction can stop before a quoted name ("token": v), before an escaped
  // quote (\"x) and at a quote that never closes in its line ("x). Only a plain quote that opens a string that closes
  // within its line is glued.
  // The credentials of a Basic header stop at the end of their base64 run, so there (ownStops) a quote after our marker
  // is always where an earlier redaction stopped.
  const cleanPlaceholder = (at, ownStops = false) => {
    safePrefix.lastIndex = at;
    const match = safePrefix.exec(value);
    if (!match) return false;
    const after = safePrefix.lastIndex;
    if (!opensPastedString(after)) return true;
    if (match[0].toUpperCase() !== '[REDACTED]') return false;
    if (ownStops) return true;
    if (value[after] === '\\') return true;
    quotedNameAhead.lastIndex = after;
    return quotedNameAhead.test(value) || !plainQuoteCloses(after);
  };
  // Where the string glued to an unquoted value ends, for the quote at end (its backslashes start after begin), and
  // whether that is the end of the value. The value goes up to the closing quote, in the same line (and the window)
  // unless the string is a triple-quoted one or is in a here-document: then the value may go on. A plain quote that
  // never closes ends the value at the first field separator (, ; |, white space before the next name=) or at the end
  // of the line, whichever comes first. An escaped quote that never closes is the end of an outer string, not the
  // start of one: null, and the value stops before its backslashes.
  const pastedStringEnd = (begin, end) => {
    quoteAt.lastIndex = Math.max(begin, backslashStart(value, end));
    const opener = quoteAt.exec(value);
    const afterQuote = quoteAt.lastIndex;
    const slashes = opener[1];
    const triple = !slashes && value.startsWith(opener[2].repeat(2), afterQuote);
    const until = !triple && !scan.inHeredoc(opener.index) ? scan.lineLimit(afterQuote) : undefined;
    const closing = assignmentQuoteEnd(value, opener, afterQuote, triple, unclosed, until);
    if (closing >= 0) return [closing + (triple ? 3 : slashes.length + 1), false];
    if (slashes) return [null, false];
    if (until !== undefined) {
      const field = scan.fields.find(afterQuote);
      let stop = field ? field.index : value.length;
      if (stop - afterQuote > WINDOW) {
        const line = scan.eols.find(afterQuote);  // the separator is past the window: the rest of the line goes with it
        stop = line ? line.index : value.length;
      }
      while (stop > afterQuote && (value[stop - 1] === ' ' || value[stop - 1] === '\t')) stop--;
      return [stop, true];
    }
    const stop = scan.ends.find(afterQuote);
    return [stop ? stop.index : value.length, false];
  };
  const lines = new YamlLines(value);
  const blocks = new YamlBlocks(value, scan.eols);
  let cdataMissing = false;
  let shared = [-1, false];  // where the last run of anchors and tags ended, and if a placeholder follows it
  let sharedItem = [-1, -1, false];  // the same for the last item on the line of its name: its dash, its value (-1 if it is none)
  let plain = [0, 0];  // the span of the last unquoted value this scan redacted
  for (let [matchStart, nameStart, nameEnd, start, separator, normalized] of allAssignmentNames(value)) {
    charge(STEP);
    // Even the shortest secret names (pwd and dsn) need three raw characters.
    if (nameEnd - nameStart < 3) continue;
    if (separator === 'sl') {
      // A run of plain words of a list after a secret name: each is a value, redacted whole unless it is a placeholder
      // (the words that a value before the run has read are before `position`).
      for (const [begin, end] of normalized) {
        charge(end - begin + 1 + STEP_ITEM);
        safePrefix.lastIndex = 0;
        if (begin >= position && !placeholder(value.slice(begin, end)) && !safePrefix.test(value.slice(begin, end))) {
          output += value.slice(position, begin) + '[REDACTED]';
          position = end;
          changed = true;
        }
      }
      continue;
    }
    // An unquoted value that ran over the header of another assignment does not hide it: that one is read too.
    if (matchStart < position && !(plain[0] <= nameStart && nameStart < plain[1] && start >= position)) continue;
    const name = value.slice(nameStart, nameEnd);
    if (publicNames.has(name)) continue;
    const wordValue = separator.startsWith('sw') || separator.startsWith('sd');  // the first word of set, setx, SET, ENV
    const docker = separator.startsWith('sd');
    let wordCloser = '';
    if (wordValue) {
      wordCloser = separator.slice(2);  // the quote of the stretch that the command is in, if it is in one
      separator = '=';
    }
    // In a code span (a Markdown note: `password=x`) the backtick that follows closes the span: it is not the start of a
    // command substitution that runs to the end of the line.
    const tickLength = wordCloser[0] === '`' ? wordCloser.length : openTicks(value, matchStart);
    normalized ??= normalizeName(name);
    if (!isSecretName(normalized)) {
      if (publicNames.size < 128) publicNames.add(name);
      continue;
    }
    const passName = passSuffix.test(normalized);
    const mysqlValue = separator.startsWith('mp') || separator.startsWith('mq');
    if (separator === 'l' || separator === 'm' || separator in quoteStops || mysqlValue) {
      // The rest of the line (a .pgpass password, a cmd SET value, which also ends at & or |), or up to the closing
      // quote of a quoted one, and the end of the line if the quote never closes.
      let end;
      if (mysqlValue) {
        // The password of a mysql command inside a quoted stretch: its shell word; after a -p that is right before the
        // closing quote ('mq') it is also, if the stretch closes again on the line, everything up to that quote.
        end = shellWordEnd(value, start, separator.slice(2));
        if (separator.startsWith('mq') && !placeholder(value.slice(start, end))) {
          const closing = find(value, separator.slice(2), start, Math.min(value.length, start + WINDOW));
          if (closing >= 0 && !crossesLine(value, start, closing)) end = Math.max(end, closing);
        }
      } else if (separator in quoteStops) {
        const line = scan.eols.find(start);
        const bound = line ? line.index : value.length;
        const stop = searchWithin(quoteStops[separator], value, start, bound);
        end = stop ? stop.index : bound;
      } else {
        const stopper = separator === 'l' ? lineEndChars : cmdEnd;
        stopper.lastIndex = start;
        const stop = stopper.exec(value);
        end = stop ? stop.index : value.length;
      }
      while (end > start && (value[end - 1] === ' ' || value[end - 1] === '\t')) end--;
      if (end > start && !placeholder(value.slice(start, end))) {
        output += value.slice(position, start) + '[REDACTED]';
        position = end;
        changed = true;
      }
      continue;
    }
    if (separator === 'ps') {
      // A PowerShell value: the word that the command read, without the quotes that wrap it (a quote escaped with a
      // backtick does not close it).
      const word = matchWithin(psWord, value, start);
      if (word) {
        let begin = start, end = word.end;
        if (end - word.index >= WINDOW) {
          const line = scan.eols.find(end);  // cut by the window: the rest of the line is redacted with it
          end = line ? line.index : value.length;
        }
        const lead = value[begin];
        if (isQuote(lead) && end - begin >= 2 && value[end - 1] === lead && value[end - 2] !== '`') {
          begin++;  // one stretch in quotes: the quotes stay
          end--;
        }
        // Anything else (`"a"'b'`, a quote that does not close) is redacted with its quotes: a quote left alone would
        // open a string that a second scan reads to the end of the line.
        if (end > begin && !placeholder(value.slice(begin, end))) {
          output += value.slice(position, begin) + '[REDACTED]';
          position = end;
          changed = true;
        }
      }
      continue;
    }
    if (separator === 'a') {
      // An unquoted attribute value, up to white space or the end of the tag.
      xmlUnquoted.lastIndex = start;
      const end = xmlUnquoted.test(value) ? xmlUnquoted.lastIndex : start;
      const text = value.slice(start, end);
      if (text && !placeholder(text) && !(passName && booleanValue.test(text))) {
        output += value.slice(position, start) + '[REDACTED]';
        position = end;
        changed = true;
      }
      continue;
    }
    if (separator === '>') {
      // The text of an XML element with a secret name, up to its closing
      // tag. Only a placeholder for the whole text keeps it.
      let end;
      xmlCommentsRun.lastIndex = start;
      if (xmlCommentsRun.test(value)) start = xmlCommentsRun.lastIndex;
      xmlSpace.lastIndex = start;
      xmlSpace.test(value);
      const cdata = xmlSpace.lastIndex;
      if (cdata < value.length && value[cdata] !== '<') start = cdata;
      if (value.startsWith('<![CDATA[', cdata)) {
        start = cdata + 9;
        end = cdataMissing ? -1 : value.indexOf(']]>', start);
        cdataMissing = end < 0;
      } else end = value.indexOf('<', start);
      if (end < 0) end = value.indexOf('<', start);
      if (end < 0) end = value.length;
      const text = value.slice(start, end);
      if (/[^ \t\r\n\f\v]/.test(text) && !placeholder(text) && !(passName && booleanValue.test(text))) {
        output += value.slice(position, start) + '[REDACTED]';
        position = end;
        changed = true;
      }
      continue;
    }
    if (cleanPlaceholder(start)) continue;
    let basicPassword;
    if ((separator === ':' || separator === '=') && authorizationName.test(name)) {
      basicScheme.lastIndex = start;
      const scheme = basicScheme.exec(value);
      if (scheme) {
        const credentials = basicScheme.lastIndex;
        if (cleanPlaceholder(credentials, value.slice(start, start + 5).toLowerCase() === 'basic')) continue;
        basicValue.lastIndex = credentials;
        if (separator === ':' && value.slice(start, start + 5).toLowerCase() === 'basic' && basicValue.test(value)) {
          output += value.slice(position, credentials) + '[REDACTED]';
          position = basicValue.lastIndex;
          // A full base64 quantum needs an indentation or padding signal.
          basicContinuation.lastIndex = position;
          while (value[position - 1] !== '=') {
            const line = basicContinuation.exec(value);
            if (!line || line[2].length % 4 || (!line[1] && !line[2].endsWith('='))) break;
            position = basicContinuation.lastIndex;
          }
          changed = true;
          continue;
        }
        if (lineSchemes.has(scheme[0].split(/[ \t]/)[0].toLowerCase())) {
          const line = scan.eols.find(credentials);
          let end = line ? line.index : value.length;
          while (end > credentials && (value[end - 1] === ' ' || value[end - 1] === '\t')) end--;
          if (end > credentials && !placeholder(value.slice(credentials, end))) {
            output += value.slice(position, credentials) + '[REDACTED]';
            position = end;
            changed = true;
          }
          continue;
        }
        // The scheme and its credential are a single value even with an invalid Basic boundary.
        basicPassword = credentials;
      }
    }
    const yaml = separator === ':';
    if (yaml) {
      const propertiesEnd = scan.yamlProperties(start);
      if (propertiesEnd >= 0) {
        start = propertiesEnd;
        if (shared[0] !== start) shared = [start, cleanPlaceholder(start)];
        if (shared[1]) continue;
      }
    }
    const block = yaml && blocks.at(matchStart, start);
    if (block) {
      const { begin, end } = block;
      if (!(block.clean ??= placeholder(value.slice(begin, end)))) {
        output += value.slice(position, begin) + '[REDACTED]';
        position = end;
        changed = true;
      }
      continue;
    }
    const lineBreak = yaml ? scan.eols.find(nameEnd) : null;
    const broken = lineBreak !== null && lineBreak.index < start;
    const sequence = yaml && start < value.length && '-#&!*\r\n'.includes(value[start])
      && yamlSequence(value, lines, matchStart, nameStart, nameEnd, start, broken);
    if (sequence) {
      // Each item of a block sequence after a secret name is a value with
      // its continuation lines. Comments before the first item are text.
      const [line, items, blockEnd] = sequence;
      if (start < line) {
        let head;
        try {
          head = assignments(value.slice(start, line));
        } catch (error) {
          if (error?.code !== 'invalid_secret_assignment') throw error;
          // An unbalanced quote in the comments before the items
          // leaves no reliable bound: the rest of the text is the value.
          output += value.slice(position, start) + '[REDACTED]';
          position = value.length;
          changed = true;
          break;
        }
        output += value.slice(position, start) + head.value;
        position = line;
        changed ||= head.redacted;
      }
      for (const [begin, end] of items) {
        if (begin < end && !placeholder(value.slice(begin, end))) {
          output += value.slice(position, begin) + '[REDACTED]';
          position = end;
          changed = true;
        }
      }
      output += value.slice(position, blockEnd);
      position = blockEnd;
      continue;
    }
    if (yaml && !broken && value[start] === '-') {
      if (sharedItem[0] !== start) {
        sameLineItem.lastIndex = start;
        const item = sameLineItem.test(value) ? sameLineItem.lastIndex : -1;
        sharedItem = [start, item, item >= 0 && cleanPlaceholder(item)];
      }
      if (sharedItem[2]) continue;
      if (sharedItem[1] >= 0) start = sharedItem[1];  // a dash and a space after the name start an item value on the same line
    }
    quoteAt.lastIndex = start;
    let quote = quoteAt.exec(value);
    let begin = start, end = start, scalar, container = false;
    let replacement = '[REDACTED]';
    if (quote) {
      const afterQuote = quoteAt.lastIndex;
      const triple = !quote[1] && value.startsWith(quote[2].repeat(2), afterQuote);
      end = assignmentQuoteEnd(value, quote, afterQuote, triple, unclosed);
      if (end < 0) {
        if (separator !== '=>') fail('invalid_secret_assignment');
        begin = afterQuote;
        quote = null;
        if (cleanPlaceholder(begin)) continue;
      } else {
        begin = afterQuote + (triple ? 2 : 0);
      }
    }
    if (!quote) {
      passBoolean.lastIndex = begin;
      if (passName && passBoolean.test(value)) continue;
      jsonScalar.lastIndex = begin;
      scalar = isJsonMember(value, matchStart, nameStart, nameEnd, separator) && jsonScalar.exec(value);
      escapedSpace.lastIndex = begin;
      if (escapedSpace.test(value) && (value[escapedSpace.lastIndex] === '[' || value[escapedSpace.lastIndex] === '{')) {
        // Inside a string, escaped line breaks can separate a name from its list or object.
        begin = escapedSpace.lastIndex;
        if (cleanPlaceholder(begin)) continue;
      }
      markerOpen.lastIndex = begin;
      if ((value[begin] === '[' || value[begin] === '{') && !markerOpen.test(value)) {
        // A list or object value is redacted whole, up to its balanced closer.
        container = true;
        const level = value[nameStart - 1] === '"' ? nameStart - 1 - backslashStart(value, nameStart - 1) : 0;
        end = containerEnd(value, begin, level % 2 ? level : 0);
        // `token: [a]b`: the word glued to the list is the value too.
        if (end < value.length && isWordCharacter(value[end])) end = shellWordEnd(value, end);
      } else if (scalar) {
        if (scalar[0] === 'null' || (passName && booleanValue.test(scalar[0]))) continue;
        end = jsonScalar.lastIndex;
        replacement = '"[REDACTED]"';
      } else {
        let search = basicPassword ?? begin, stop;
        for (;;) {
          charge();
          stop = scan.ends.find(search);
          end = stop?.index ?? value.length;
          if (stop && (stop[0] === ' ' || stop[0] === '\t') && (end - backslashStart(value, end)) % 2) {
            search = end + 1;  // a space escaped with a backslash (`export X=a\ b`) is part of the value
            continue;
          }
          const substitution = substitutionIn(search, end);
          if (substitution && tickLength && substitution[0] === '`') {
            const [first, run] = tickRun(value, substitution.index);
            const content = (first === begin || value[begin] === '`') && !PASTED_AFTER_TICK.has(value.slice(first + run, first + run + 1));
            if (run === tickLength && !content) {
              end = first;  // the run that closes the code span
              break;
            }
            search = first + run;  // any other run of backticks inside the span is part of the value
            continue;
          }
          if (substitution) {
            const closed = substitutionEnd(value, substitution, substitutionMissing);
            if (closed >= 0) {
              // $(cat file) and `cat file` are part of the value, with the text glued after them.
              search = closed;
              continue;
            }
            // A substitution that never closes runs to the end of the line.
            const after = substitution.index + substitution[0].length;
            lineEndChars.lastIndex = after;
            const line = lineEndChars.exec(value);
            end = line ? line.index : value.length;
            break;
          }
          if (stop && (stop[0] === '}' || stop[0] === ']')) {
            // The closing brace of a ${NAME} placeholder or the bracket of a marker inside the value does not end it.
            const brace = stop[0] === '}';
            const segment = value.slice(search, end);
            const opener = segment.lastIndexOf(brace ? '${' : '[');
            if (opener >= 0 && (brace ? placeholderOpen : markerOpenWhole).test(segment.slice(opener))) {
              search = end + 1;
              continue;
            }
          } else if (stop && isQuote(stop[0])) {
            quotedNameAhead.lastIndex = end;
            if (quotedNameAhead.test(value)) {
              let keyStart = backslashStart(value, end);
              if (keyStart > begin && (value[keyStart - 1] === '{' || value[keyStart - 1] === '[')) keyStart--;
              end = Math.max(begin, keyStart);
            } else if (end + 1 === value.length || quoteClosers.has(value[end + 1])) {
              end = Math.max(begin, backslashStart(value, end));
            } else {
              // A string glued to the value, after a prefix, a placeholder or text: the value runs to its closing quote.
              const [pasted, final] = pastedStringEnd(begin, end);
              if (pasted !== null) {
                search = end = pasted;
                if (final) break;
                continue;
              }
              // An escaped quote that never closes ends an outer string: the value stops before its backslashes, so
              // that the output keeps no quote that a second pass reads as a string.
              end = Math.max(begin, backslashStart(value, end));
            }
          }
          break;
        }
        if (!wordValue) end = Math.max(end, lineValueEnd(value, nameStart, begin, separator));
        if (wordValue) {
          const word = matchWithin(docker ? dockerWord : setWord, value, begin);
          if (word && word.end > end) {
            let wordEnd = matchWithin(docker ? dockerTail : itemTail, value, word.end).end;
            if (wordCloser) wordEnd = wordLimit(value, begin, wordEnd, closingIndex(value, begin, wordCloser), wordCloser);
            end = Math.max(end, wordEnd);
            if (end - begin >= WINDOW) {
              setRest.lastIndex = end;
              setRest.exec(value);
              end = setRest.lastIndex;
            }
          }
        }
        plain = [begin, end];
      }
    }
    if (end <= begin || placeholder(value.slice(begin,end))) continue;
    if (quote && passName && booleanValue.test(value.slice(begin, end))) continue;
    output += value.slice(position,begin) + replacement; position = end; changed = true;
    if (quote && !container && !yaml) {
      // The shell glues what follows a closing quote to the string: "a"'b', 'a''b', "a"b, "a"$(b). That is still the value.
      const tripleQuote = !quote[1] && value.startsWith(quote[2].repeat(2), quote.index + quote[0].length);
      const closeEnd = end + (tripleQuote ? 3 : quote[1].length + 1);
      const following = value.slice(closeEnd, closeEnd + 1);
      if (following && isWordCharacter(following)) {
        const tail = shellWordEnd(value, closeEnd);
        if (tail > closeEnd) {
          output += value.slice(end, closeEnd);
          position = tail;
        }
      }
    }
    if (yaml && !quote && !scalar && !container) {
      const continuation = yamlPlainContinuation(value, matchStart, end);
      if (continuation) {
        const [body, last] = continuation;
        if (!placeholder(value.slice(body, last))) {
          output += value.slice(end, body) + '[REDACTED]';
          position = last;
        }
      }
    }
  }
  return { value: output + value.slice(position), redacted: changed };
}

// Where the string that opens at quote closes, or -1. With until, a closing quote at or after it does not count (the
// string is searched for within one line); a miss is only remembered when no quote closes it in all the text.
function assignmentQuoteEnd(value, quote, start, triple, unclosed, until) {
  const width = quote[1].length;
  const delimiter = quote[2].repeat(triple ? 3 : 1);
  const key = width + delimiter;
  if (unclosed.has(key)) return -1;
  let from = start + (triple ? 2 : 0);
  for (let closing = value.indexOf(delimiter, from); closing >= 0;
       closing = value.indexOf(delimiter, closing + 1)) {
    charge();
    charge(closing - from + 1);  // what the search for this quote read
    from = closing + 1;
    if (until !== undefined && closing >= until) return -1;
    if (triple) return closing;
    const count = closing - Math.max(start, backslashStart(value, closing));
    if (count >= width && (count - width) % (2 * (width + 1)) === 0) return closing - width;
  }
  unclosed.add(key);
  return -1;
}

const asciiWord = /[A-Za-z0-9_]/;
const awsWord = /[A-Z0-9]/;
const skWord = /[A-Za-z0-9_-]/;
const unicodeWord = /[\p{L}\p{N}_-]$/u;
const unicodeTokenWord = /[\p{L}\p{N}_]$/u;
const hexDigit = /[0-9A-Fa-f]/;
const hexPair = /^[0-9A-Fa-f]{2}$/;

function leftBoundary(value, start, extra = '', word = unicodeWord) {
  if (!start) return true;
  const previous = value[start - 1];
  const preceding = word === unicodeWord || word === unicodeTokenWord ? value.slice(Math.max(0, start - 2), start) : previous;
  if (!extra.includes(previous) && !word.test(preceding)) return true;
  if (value[start - 2] === '\\' && /[abfnrtv"\\]/.test(previous)) return true;
  if (previous === '-' && value[start - 2] === ':') return true;
  if (hexDigit.test(previous)) {
    if (value[start - 3] === '%' && hexDigit.test(value[start - 2] ?? '')) return true;
    if (value.slice(start - 5, start - 2) === '%25' && hexPair.test(value.slice(start - 2, start))) return true;
    if (value[start - 4] === '\\' && value[start - 3] === 'x' && hexPair.test(value.slice(start - 2, start))) return true;
    if (['\\u', '%u', '%U'].includes(value.slice(start - 6, start - 4)) && hex.test(value.slice(start - 4, start))) return true;
    if (value.slice(start - 10, start - 8) === '\\U' && /^[0-9A-Fa-f]{8}$/.test(value.slice(start - 8, start))) return true;
  }
  if (previous >= '@' && previous <= '~') {
    // The final byte of a CSI follows parameters/intermediates, never letters.
    let at = start - 2;
    while (at >= 0 && value[at] >= ' ' && value[at] <= '?') at--;
    return value[at] === '\x9b' || (value[at] === '[' && csiPrefixes.some(prefix => value.endsWith(prefix, at)));
  }
  return false;
}

function* patternSpans(value, pattern, word) {
  for (const match of value.matchAll(pattern)) {
    if (leftBoundary(value, match.index, '', word)) yield [match.index, match.index + match[0].length];
  }
}

// The block scalars (`name: |`) of a text. The names of one line share its start, its end and the lines of the block.
class YamlBlocks {
  constructor(value, eols) {
    this.value = value;
    this.eols = eols;
    this.name = this.line = 0;  // the last name asked for, and where its line starts
    this.indent = this.indentAt(0);  // of that line
    this.start = this.header = -1;  // the last start asked for, and where the lines after its header start (-1 without one)
    this.explicit = 0;  // its explicit indentation
    this.lines = -1;  // the last header with a block in found
    this.found = new Map();
  }
  indentAt(line) {
    yamlIndent.lastIndex = line;
    yamlIndent.test(this.value);
    return yamlIndent.lastIndex - line;
  }
  open(start) {
    const value = this.value;
    this.start = start;
    this.header = -1;
    yamlBlock.lastIndex = start;
    const block = yamlBlock.exec(value);
    if (!block) return;
    let header = yamlBlock.lastIndex;
    if (value[header - 1] === '#') {  // a comment up to the end of the line
      const end = this.eols.find(header)?.index ?? value.length;
      if (value[end] !== '\n' && !value.startsWith('\r\n', end)) return;
      header = yamlNextLine(value, end);
    }
    this.header = header;
    this.explicit = Number(block[1] ?? block[2] ?? 0);
  }
  // The block that opens at start for the name at name ({ begin, end }), or null.
  at(name, start) {
    const value = this.value;
    if (start !== this.start) this.open(start);
    if (this.header < 0) return null;
    const from = this.name <= name ? this.name : 0;
    const last = value.slice(from, name).lastIndexOf('\n');
    const line = last < 0 ? 0 : from + last + 1;
    if (line > this.line || name < this.name) {
      this.line = line;
      this.indent = this.indentAt(line);
    }
    this.name = name;
    if (this.header !== this.lines) {
      this.lines = this.header;
      this.found = new Map();
    }
    const key = `${this.indent} ${this.explicit}`;
    if (!this.found.has(key)) {
      const lines = yamlIndentedLines(value, this.header, this.indent, this.explicit ? this.indent + this.explicit : null);
      this.found.set(key, lines && { begin: lines[0], end: lines[1] });
    }
    return this.found.get(key);
  }
}

function yamlIndentedLines(value, position, parentIndent, required) {
  const indentAt = / */y;
  const lineEnd = /\r?\n/g;
  let body = -1, end = -1;
  while (position < value.length) {
    indentAt.lastIndex = position;
    const indent = indentAt.exec(value)[0].length;
    const content = position + indent;
    lineEnd.lastIndex = content;
    const newline = lineEnd.exec(value);
    const stop = newline ? newline.index : value.length;
    if (content < stop) {
      if (indent <= parentIndent || (required !== null && indent < required)) break;
      if (body < 0) {
        body = content;
        required ??= indent;
      }
      end = stop;
    }
    position = newline ? lineEnd.lastIndex : value.length;
  }
  return body < 0 ? null : [body, end];
}

function yamlPlainContinuation(value, name, end) {
  let line = name;
  while (line && value[line - 1] === ' ') line--;
  if (line && value[line - 1] !== '\n') return null;
  const newlineAt = /\r?\n/g;
  newlineAt.lastIndex = end;
  if (!newlineAt.test(value) || value[newlineAt.lastIndex] !== ' ') return null;
  return yamlIndentedLines(value, newlineAt.lastIndex, name - line, null);
}

function* prefixSpans(value) {
  const prefix = /(?:sk_live_[A-Za-z0-9]{24,}|sk_test_[A-Za-z0-9]{24,}|rk_live_[A-Za-z0-9]{24,}|glpat-[A-Za-z0-9_-]{20,}|hf_[A-Za-z0-9]{30,}|npm_[A-Za-z0-9]{36,}|mpo?_[A-Za-z0-9_-]{43,}|kinv_[A-Za-z0-9_-]{43,}|GOCSPX-[A-Za-z0-9_-]{20,})/g;
  const right = /^[\p{L}\p{N}_-]/u;
  for (const match of value.matchAll(prefix)) {
    const start = match.index, end = start + match[0].length;
    if (leftBoundary(value, start) && !right.test(value.slice(end, end + 2))) yield [start, end];
  }
}

const curlCommand = /(?:^|[/\\])curl(?:\.exe)?$/i;

function curlArgumentStart(args) {
  let wrapped = false;
  for (const [index, command] of args.entries()) {
    if (typeof command !== 'string') break;
    if (curlCommand.test(command)) return index + 1;
    if (/(?:^|[/\\])(?:sudo|env)$/i.test(command)) wrapped = true;
    // Wrapper options, assignments and values can follow sudo or env.
    else if (!wrapped) break;
  }
  return -1;
}

function* curlArgPasswords(argumentsWithIndex) {
  const optionAt = /(?:--(?:proxy-)?user(?==|$)=?|-[A-Za-z0-9#]*?[uU])/y;
  let consumesNext = false;
  for (const [index, arg] of argumentsWithIndex) {
    let begin = 0;
    if (typeof arg !== 'string') { consumesNext = false; continue; }
    if (consumesNext) {
      consumesNext = false;
    } else {
      optionAt.lastIndex = 0;
      if (!optionAt.test(arg)) continue;
      begin = optionAt.lastIndex;
      if (begin === arg.length) {
        consumesNext = !arg.endsWith('=');
        continue;
      }
    }
    const colon = arg.indexOf(':', begin);
    if (colon >= 0 && colon + 1 < arg.length && !placeholder(arg.slice(colon + 1))) {
      yield [index, colon + 1, arg.length];
    }
  }
}

function* curlArgvSpans(value) {
  // After sudo or env, wrapper options, assignments and values can precede curl.
  // A list that starts inside a quoted item fails at its first item, so scans do not overlap.
  const command = /\[[ \t\r\n]*(?:(?<wrapper>["'])(?:[^"'\r\n]*[/\\])?(?:[Ss][Uu][Dd][Oo]|[Ee][Nn][Vv])\k<wrapper>[ \t\r\n]*,[ \t\r\n]*(?:(?<item>["'])[^"'\r\n]*\k<item>[ \t\r\n]*,[ \t\r\n]*)*?)?(?<quote>["'])(?:[^"'\r\n]*[/\\])?[Cc][Uu][Rr][Ll](?:\.[Ee][Xx][Ee])?\k<quote>(?=[ \t\r\n]*,)/g;
  const argumentAt = /[ \t\r\n]*,[ \t\r\n]*(?<quote>["'])(?<arg>(?:\\[\s\S]|(?!\k<quote>)[^\\])*)\k<quote>/y;
  while (command.exec(value)) {
    argumentAt.lastIndex = command.lastIndex;
    function* argumentsWithIndex() {
      for (let argument; (argument = argumentAt.exec(value));) {
        command.lastIndex = argumentAt.lastIndex;
        yield [command.lastIndex - argument.groups.arg.length - 1, argument.groups.arg];
      }
    }
    for (const [index, begin, end] of curlArgPasswords(argumentsWithIndex())) yield [index + begin, index + end];
  }
}

function* curlPasswordSpans(value) {
  if (!value.includes('-')) return;
  const marker = /([Cc][Uu][Rr][Ll](?:\.[Ee][Xx][Ee])?)(?=[ \t\f\v\\\x60^])|(?:^|(?<=[ \t\r\n\f\v]))(--(?:proxy-)?user(?:[ \t]+|=)|-[A-Za-z0-9#]*?[uU][ \t]*)|(?:^|(?<=[ \t\r\n\f\v]))(?:-d[ \t]*|--data(?:-[a-z]+)?(?:[ \t]+|=))(["'])|([\\\x60^]\r?\n)|[\r\n;&|]/g;
  const splitUserAt = /(["'])(?:[^ \t\r\n\f\v'";&|<>]*)\1:/y;
  const userAt = /(["']?)[^ \t\r\n\f\v:'";&|<>]*:/y;
  const cleanPasswordAt = /\[(?:REDACTED|REDACTADO)\](?=\\|$|[ \t\r\n\f\v"';&|<>])/iy;
  const quotedArg = { '"': /(?:[^"\\]|\\[\s\S])*"/y, "'": /[^']*'/y };
  const passwordAt = {
    '': /(?:[^ \t\r\n\f\v"'\\;&|<>]|\\[^\r\n])*/y,
    '"': /(?:[^"\\\r\n]|\\[^\r\n])*/y,
    "'": /[^'\r\n]*/y,
  };
  let curl = false;
  for (let match; (match = marker.exec(value));) {
    if (match[1]) {
      if (leftBoundary(value, match.index, '.')) curl = true;
      continue;
    }
    if (!match[2]) {
      if (match[3]) {
        if (curl) {
          const quoted = quotedArg[match[3]];
          quoted.lastIndex = marker.lastIndex;
          if (quoted.test(value)) marker.lastIndex = quoted.lastIndex;
        }
      } else if (!match[4]) {
        curl = false;
      }
      continue;
    }
    if (!curl && !match[2].startsWith('--')) continue;
    userAt.lastIndex = marker.lastIndex;
    const user = userAt.exec(value);
    splitUserAt.lastIndex = marker.lastIndex;
    const splitUser = curl && !user && splitUserAt.exec(value);
    if (!user && !splitUser) continue;
    let begin = splitUser ? splitUserAt.lastIndex : userAt.lastIndex;
    let quote = splitUser ? '' : user[1];
    if (!quote && isQuote(value[begin])) quote = value[begin++];
    cleanPasswordAt.lastIndex = begin;
    if (cleanPasswordAt.test(value)) { marker.lastIndex = cleanPasswordAt.lastIndex; continue; }
    const password = passwordAt[quote];
    password.lastIndex = begin;
    const secret = password.exec(value)[0];
    marker.lastIndex = password.lastIndex;
    if (!curl) {
      const username = user[0].slice(user[1].length);
      if (username === ':' || username.includes('\\') || (/^[0-9]+:$/.test(username) && /^[0-9]+$/.test(secret))) continue;
    }
    if (secret && !placeholder(secret)) yield [begin, password.lastIndex];
  }
}

const entropyFraction = 0.84;
const entropyMinLength = 24;
const entropyName = /^(?:key|auth|sig|signature|hmac|pat|credential)$/i;
function entropySecretScan(value, fraction = entropyFraction) {
  if (value.includes('%')) value = value.replace(/%([0-9A-Fa-f]{2})/g, (_, pair) => String.fromCharCode(parseInt(pair, 16)));
  const length = value.length;
  if (length < entropyMinLength || !/^[A-Za-z0-9+/_=-]+$/.test(value)
      || /^(?:\/|(?:[a-z][a-z0-9_-]{2,}\/){2})|\/\//.test(value)
      || /^(?:[0-9a-f]+|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i.test(value)
      || /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(value)) return false;
  const classes = Number(/[A-Z]/.test(value)) + Number(/[a-z]/.test(value)) + Number(/[0-9]/.test(value));
  if (classes < 2) return false;
  let wordLetters = 0;
  for (const [segment] of value.matchAll(/[A-Z]?[a-z]+|[A-Z]+(?=[A-Z][a-z]|[^A-Za-z]|$)/g)) {
    if (segment.length >= 3 && /[AEIOUaeiou]/.test(segment) && !/[^AEIOUYaeiouy]{4}/.test(segment)) wordLetters += segment.length;
  }
  if (5 * wordLetters >= 3 * length) return false;
  const counts = new Map();
  for (const character of value) counts.set(character, (counts.get(character) ?? 0) + 1);
  let repeated = 0;
  for (const count of counts.values()) repeated += count * Math.log2(count);
  const score = (Math.log2(length) - repeated / length) / Math.log2(Math.min(length, 64));
  return score >= fraction;
}

function* entropySpans(value) {
  // Check the context boundary before scanning its value. Consume rejected values
  // as well, so key=key=... is scanned once.
  const assignments = /(?<namequote>\\["']|["'\x60]|)(?:key|auth|sig|signature|hmac|pat|credential)\k<namequote>[ \t\f\v]*(?:(?:=>?|%3d)[ \t\f\v]*|(?<colon>:)[ \t\f\v]*(?<fold>\r?\n[ \t]+)?)/gi;
  const valueAt = /(?<quote>\\["']|["'\x60]|)(?<value>[^ \t\r\n\f\v"'\x60,;<>}\]&]+)/y;
  const blocks = new YamlBlocks(value, new Finder(new RegExp(lineEndChars.source, 'g'), value));
  for (let match; (match = assignments.exec(value));) {
    if (!leftBoundary(value, match.index, './\\', skWord)) {
      continue;
    }
    if (match.groups.colon && !match.groups.fold) {
      const block = blocks.at(match.index, assignments.lastIndex);
      if (block) {
        const { begin, end } = block;
        const qualifies = value.slice(begin, end).split(/\r?\n/).some(line =>
          entropySecretScan(line.replace(/^[ \t]+|[ \t]+$/g, '')));
        if (qualifies) yield [begin, end];
        assignments.lastIndex = end;
        continue;
      }
    }
    valueAt.lastIndex = assignments.lastIndex;
    const candidateMatch = valueAt.exec(value);
    if (!candidateMatch) continue;
    const stop = valueAt.lastIndex;
    assignments.lastIndex = stop;
    const start = stop - candidateMatch.groups.value.length;
    let end = stop;
    const { quote } = candidateMatch.groups;
    if (quote) {
      if (quote.startsWith('\\')) end--;
      if (end <= start || !value.startsWith(quote, end)) continue;
    } else {
      while (end > start && (value[end - 1] === ')' ||
        (value[end - 1] === '.' && (end < start + 2 || value[end - 2] !== '/')))) end--;
    }
    const candidate = value.slice(start, end);
    const padding = match.groups.fold ? candidate.indexOf('=') : -1;
    if (padding >= 0 && !/^=+$/.test(candidate.slice(padding))) continue;
    if (entropySecretScan(candidate)) yield [start, end];
  }
}

function* pemSpans(value) {
  const opening = /-----BEGIN (?:(?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY|PGP PRIVATE KEY BLOCK)-----/g;
  const closing = /-----END (?:(?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY|PGP PRIVATE KEY BLOCK)-----/g;
  for (let begin; (begin = opening.exec(value));) {
    closing.lastIndex = opening.lastIndex;
    if (!closing.exec(value)) break;
    opening.lastIndex = closing.lastIndex;
    yield [begin.index, closing.lastIndex];
  }
}

function* dsnSpans(value) {
  const scheme = /[A-Za-z0-9+.-]/;
  const letter = /[A-Za-z]/;
  const word = /[A-Za-z0-9_]/;
  const userinfo = /[^ \t\r\n\f\v/@"'<>]*/y;
  const host = /[^ \t\r\n\f\v"'<>]+/y;
  let position = 0;
  for (let separator; (separator = value.indexOf('://', position)) >= 0;) {
    // The scheme cannot cross a separator, and userinfo stops at the first slash.
    let start = -1;
    for (let index = separator - 1; index >= position && scheme.test(value[index]); index--) {
      if (letter.test(value[index]) && (index === 0 || !word.test(value[index - 1]))) start = index;
    }
    position = separator + 3;
    if (start < 0) continue;
    userinfo.lastIndex = position;
    const credentials = userinfo.exec(value)[0];
    if (value[userinfo.lastIndex] !== '@' || !credentials.includes(':')) continue;
    host.lastIndex = userinfo.lastIndex + 1;
    if (host.test(value)) {
      position = host.lastIndex;
      yield [start, position];
    }
  }
}

function* jwtSpans(value) {
  const prefix = /eyJ/g;
  const run = /[A-Za-z0-9_-]*/y;
  const tail = /\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/y;
  for (let begin; (begin = prefix.exec(value));) {
    if (!leftBoundary(value, begin.index, '', unicodeTokenWord)) continue;
    // All later candidates in this run have the same tail and a shorter first segment.
    run.lastIndex = prefix.lastIndex;
    run.test(value);
    tail.lastIndex = run.lastIndex;
    prefix.lastIndex = run.lastIndex;
    if (run.lastIndex - (begin.index + 3) >= 8 && tail.test(value)) {
      prefix.lastIndex = tail.lastIndex;
      yield [begin.index, tail.lastIndex];
    }
  }
}

const tokenPatterns = [
  [/sk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{32,}(?![A-Za-z0-9_-])/g, skWord],
  [/AKIA[A-Z0-9]{16}(?![A-Z0-9])/g, awsWord],
  [/Bearer[ \t]+(?:eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}|[A-Za-z0-9._~+/=-]{16,})/gi, asciiWord],
  [/(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{16,}|AIza[A-Za-z0-9_-]{30,})/g, unicodeTokenWord],
];

function redactTokens(value) {
  value = replaceSpans(value, prefixSpans(value));
  for (const [pattern, word] of tokenPatterns) {
    value = replaceSpans(value, patternSpans(value, pattern, word));
  }
  return replaceSpans(value, jwtSpans(value));
}

function replaceSpans(value, spans) {
  const parts = [];
  let position = 0;
  for (const [start, end] of spans) {
    parts.push(value.slice(position, start), '[REDACTED]');
    position = end;
  }
  return parts.length ? parts.join('') + value.slice(position) : value;
}

// Match Python's Unicode character count without allocating a code-point array.
function characterCount(value) {
  let count = value.length;
  for (const _ of value.matchAll(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g)) count--;
  return count;
}

function scanBudget(original) {
  let remaining = 4 * characterCount(original);
  return value => {
    remaining -= characterCount(value);
    if (remaining < 0) fail('invalid_capture_text');
  };
}

// extra: rules of the caller over the output of the others, before the names with Markdown format are read. That pass can
// take a name of the caller for the value of the name before it.
function sanitizeTextScan(value, maximum = 262144, extra = undefined) {
  if (privateScope?.hidden && value) return { value: '[PRIVATE]', redacted: true };
  const before = unclosedPrivate;
  const result = scanMarked(value, maximum, 0, undefined, false, extra);
  if (privateScope && unclosedPrivate !== before) privateScope.hidden = privateScope.stripped = true;
  return result;
}

// One whole capture payload (Kairos sanitize_payload, CA-77): its text fields are scanned in one order, title,
// content, problem, correction, evidence, tags and facts (subject, predicate, object, evidence_quote), and inside a
// string that holds JSON in document order. A private block left open hides everything after it in that order, up to
// the strings of `structured` (its keys and numbers stay); a fact with anything redacted is dropped, since its quote
// no longer matches; `category` and the other metadata are never rewritten, though a malformed private tag in them
// still refuses the capture. `private` says whether any private text went.
function sanitizePayloadScan(payload) {
  const result = structuredClone(payload);
  const scope = { hidden: false, stripped: false };
  const previous = privateScope;
  privateScope = scope;
  let changed = false;
  const clean = value => {
    if (typeof value !== 'string') return value;
    const out = sanitizeTextScan(value);
    changed ||= out.redacted;
    return out.value;
  };
  try {
    for (const key of ['title', 'content', 'problem', 'correction']) if (key in result) result[key] = clean(result[key]);
    for (const key of ['evidence', 'tags']) if (Array.isArray(result[key])) result[key] = result[key].map(clean);
    if ('facts' in result) {
      const facts = [];
      for (const fact of result.facts ?? []) {
        let drop = false;
        if (fact && typeof fact === 'object') {
          for (const key of ['subject', 'predicate', 'object', 'evidence_quote']) {
            if (typeof fact[key] !== 'string') continue;
            const out = sanitizeTextScan(fact[key]);
            drop ||= out.redacted;
            fact[key] = out.value;
          }
        }
        if (drop) { changed = true; continue; }
        facts.push(fact);
      }
      result.facts = facts;
    }
  } finally {
    privateScope = previous;
  }
  if (scope.hidden && result.structured != null) { result.structured = hideStrings(result.structured); changed = true; }
  else {
    // Metadata keeps its values, but a malformed or stray private tag in its keys or strings refuses the capture.
    for (const [key, value] of Object.entries(result)) {
      if (['title', 'content', 'problem', 'correction', 'evidence', 'tags', 'facts', 'source'].includes(key)) continue;
      checkPrivateTags(value);
    }
  }
  return { value: result, redacted: changed, private: scope.stripped };
}

function hideStrings(value, depth = 0) {
  if (depth > 16) fail('capture_tree_too_large');
  if (typeof value === 'string') return value ? '[PRIVATE]' : value;
  if (Array.isArray(value)) return value.map(item => hideStrings(item, depth + 1));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, hideStrings(item, depth + 1)]));
  return value;
}

function checkPrivateTags(value, depth = 0) {
  if (depth > 16) fail('capture_tree_too_large');
  if (typeof value === 'string') { if (/<[ \t\r\n\f\v]*(?:\/[ \t\r\n\f\v]*)?private/i.test(value)) stripPrivateTags(value); return; }
  if (Array.isArray(value)) { for (const item of value) checkPrivateTags(item, depth + 1); return; }
  if (value && typeof value === 'object') for (const [key, item] of Object.entries(value)) { checkPrivateTags(key, depth + 1); checkPrivateTags(item, depth + 1); }
}

const NOT_JSON = Symbol('not JSON');
const JSON_CLOSER = { '{': '}', '[': ']', '"': '"' };
const jsonSpace = character => character === ' ' || character === '\t' || character === '\n' || character === '\r';

// Decode every object member before assigning its last value to the object.
// Native parsing of isolated string tokens also avoids feedback from earlier
// objects with escaped property names.
function parseObjectText(value) {
  const tokens = /[ \t\n\r]*("[^"\\\x00-\x1f]*(?:\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4})[^"\\\x00-\x1f]*)*"|-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?|true|false|null|[{}\[\],:])/y;
  const shadowed = new WeakMap();
  let token, end = 0;

  function advance() {
    token = tokens.exec(value)?.[1];
    if (token !== undefined) end = tokens.lastIndex;
  }

  function string() {
    return token.includes('\\') ? JSON.parse(token) : token.slice(1, -1);
  }

  function take(expected) {
    if (token !== expected) throw NOT_JSON;
    advance();
  }

  function read(depth) {
    if (depth > 32) throw JSON_TOO_DEEP;
    if (token === '{') {
      const result = Object.create(null);
      advance();
      if (token !== '}') {
        while (true) {
          if (token?.[0] !== '"') throw NOT_JSON;
          const key = string();
          advance();
          take(':');
          const child = read(depth + 1);
          if (!shadowed.has(result)) shadowed.set(result, []);
          shadowed.get(result).push([key, child]);  // every member, in document order
          result[key] = child;
          if (token !== ',') break;
          advance();
        }
      }
      take('}');
      return result;
    }
    if (token === '[') {
      const result = [];
      advance();
      if (token !== ']') {
        while (true) {
          result.push(read(depth + 1));
          if (token !== ',') break;
          advance();
        }
      }
      take(']');
      return result;
    }
    if (!token || ',:]}'.includes(token)) throw NOT_JSON;
    const result = token[0] === '"' ? string() :
      token === 'null' ? null : token === 'true' ? true : token === 'false' ? false : Number(token);
    advance();
    return result;
  }

  advance();
  const result = read(0);
  if (token || !/^[ \t\n\r]*$/.test(value.slice(end))) throw NOT_JSON;
  return { value: result, shadowed };
}

const JSON_TOO_DEEP = Symbol('JSON too deep to scan');

// Same answer as JSON.parse, cheaper for text that merely starts like JSON
// ("[INFO] step 1 ok"): a JSON text must end with the closer of its opener,
// and a failed parse skips the stack trace a SyntaxError would capture.
function parseEmbedded(value) {
  let start = 0, end = value.length;
  while (start < end && jsonSpace(value[start])) start++;
  while (end > start && jsonSpace(value[end - 1])) end--;
  if (end - start < 2 || value[end - 1] !== JSON_CLOSER[value[start]]) return NOT_JSON;
  const limit = Error.stackTraceLimit;
  Error.stackTraceLimit = 0;
  try {
    if (value[start] !== '"' && value.includes('{') && /[,\\]/.test(value)) {
      try {
        return parseObjectText(value);
      } catch (error) {
        if (error === JSON_TOO_DEEP) {
          // Check validity before rejecting text beyond the lexical walk's bound.
          JSON.parse(value);
          return JSON_TOO_DEEP;
        }
        if (error === NOT_JSON) return NOT_JSON;
        throw error;
      }
    }
    return { value: JSON.parse(value) };
  } catch (error) {
    if (error instanceof SyntaxError) return NOT_JSON;
    throw error;
  } finally {
    Error.stackTraceLimit = limit;
  }
}

function validateSerializedCaptureScan(value) {
  scanText(value, 262144, 0, undefined, true);
}

const jsonMarkers = /\[(?:REDACTED|REDACTADO|PRIVATE|PRIVADO)\]/;

function stableJsonText(value, originalBytes, spend) {
  // A shadowed member can be the only redaction. Escape quotes inside JSON
  // strings if raw assignment rules would reinterpret the serialization.
  if (jsonMarkers.test(value)) return value;
  const escaped = value.replace(/\\(?:\\|")/g, match => match === '\\"' ? '\\u0022' : match);
  for (const candidate of new Set([value, escaped])) {
    if (Buffer.byteLength(candidate) > originalBytes) continue;
    // Each rescan is decoded work: it spends the allowance of the original text.
    spend(candidate);
    try {
      if (!scanPlainText(candidate).redacted) return candidate;
    } catch (error) {
      if (!(error instanceof KairosError)) throw error;
    }
  }
  return JSON.stringify('[REDACTED]');
}

const joinedQuote = /\[(?:REDACTED|REDACTADO|PRIVATE)\]["'`]+(?=[^ \t\r\n\f\v,;&|}\]])/;

function scanText(value, maximum, nesting, spend, budgetOnly = false, stabilize = true) {
  // The work budget is the text's, not each pass's: its own strings, its stabilization and its rescans share it.
  const opened = work === null;
  if (opened) work = [WORK_FACTOR * (typeof value === 'string' ? value.length : 0) + WORK_BASE];
  try {
    return scanTextOnce(value, maximum, nesting, spend, budgetOnly, stabilize);
  } finally {
    if (opened) work = null;
  }
}

function scanTextOnce(value, maximum, nesting, spend, budgetOnly, stabilize) {
  if(nesting>8) fail('invalid_capture_text');
  if (typeof value !== 'string') fail('invalid_capture_text');
  if (nesting && spend) spend(value);
  const bytes = Buffer.byteLength(value);
  if (bytes > maximum || /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(value)) fail('invalid_capture_text');
  if(/^[ \t\r\n\f\v]*[{[\"]/.test(value)) {
    const decoded = parseEmbedded(value);
    if (decoded === JSON_TOO_DEEP) fail('capture_tree_too_large');
    if (decoded !== NOT_JSON) {
      const allowance = spend ?? scanBudget(value);
      const clean = scanTree(decoded.value, nesting + 1, true, allowance, budgetOnly, decoded.shadowed);
      if (clean.redacted && !budgetOnly) {
        const encoded = JSON.stringify(clean.value);
        return { value: stableJsonText(encoded, bytes, allowance), redacted: true };
      }
      // The decoded walk includes shadowed members before preserving markers.
      if (budgetOnly || jsonMarkers.test(value)) return { value, redacted: false };
    }
  }
  if (budgetOnly) return { value, redacted: false };
  const result = scanPlainText(value);
  if (stabilize && result.redacted && (joinedQuote.test(result.value) || /[\r\n]/.test(result.value))) {
    result.value = stabilizeText(result.value, maximum, nesting, spend);
  }
  return result;
}

// Counts the unclosed <private> blocks found so far: a JSON walk hides every later string after
// one (Kairos fix1 of phase 3), so it checks whether the count moved while scanning a string.
let unclosedPrivate = 0;
// The scope of one whole capture (sanitizePayload): once a block stays open, every later text of it is [PRIVATE].
let privateScope = null;
const cutTag = /^<[ \t\r\n\f\v]*(?:\/[ \t\r\n\f\v]*)?private(?:[ \t\r\n\f\v][^<>]*)?$/i;

// The <private> tags of one string: the text without its blocks, whether any went, and whether one stays open.
function stripPrivateTags(value) {
  let depth = 0, position = 0, output = '', changed = false;
  const tagAt = /<[ \t\r\n\f\v]*(?:(\/)[ \t\r\n\f\v]*)?private[ \t\r\n\f\v]*>/iy;
  for (const candidate of value.matchAll(/<[ \t\r\n\f\v]*(?:\/[ \t\r\n\f\v]*)?private\b/gi)) {
    tagAt.lastIndex = candidate.index;
    const tag = tagAt.exec(value);
    // A tag cut by the end of the text (nothing after `private` but the end, or white space and the start of its
    // attributes): an opener opens a block; a closer outside any block is as stray as a whole one. A malformed tag
    // with more text after it is rejected below.
    if (!tag && cutTag.test(value.slice(candidate.index))) {
      if (/^<[ \t\r\n\f\v]*\//.test(value.slice(candidate.index))) { if (!depth) fail('invalid_private_block'); continue; }
      if (depth++ === 0) output += value.slice(position, candidate.index);
      continue;
    }
    if (!tag) fail('invalid_private_block');
    if (!tag[1]) { if (depth++ === 0) output += value.slice(position, candidate.index); }
    else {
      if (!depth) fail('invalid_private_block');
      if (--depth === 0) { output += '[PRIVATE]'; position = candidate.index + tag[0].length; changed = true; }
    }
  }
  // T-107 (CA-77): an unclosed block takes the rest of the text with it, as on the server. A
  // stray closing tag or a malformed tag still refuses the text above.
  if (depth) return { output: output + '[PRIVATE]', changed: true, opened: true };
  return { output: output + value.slice(position), changed, opened: false };
}

function scanPlainText(value) {
  const tags = stripPrivateTags(value);
  if (tags.opened) unclosedPrivate++;
  if (tags.changed && privateScope) privateScope.stripped = true;
  let output = tags.output, changed = tags.changed;
  let updated = replaceSpans(output, pemSpans(output));
  changed ||= updated !== output;
  output = updated;
  // Before the tokens: one glued in front, whose alphabet has the hyphen, would take the BEGIN with it and leave the key.
  if (/-----BEGIN (?:(?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY|PGP PRIVATE KEY BLOCK)-----/.test(output)) fail('invalid_private_key_block');
  if (output.includes('-')) {
    updated = replaceSpans(output, curlArgvSpans(output));
    changed ||= updated !== output;
    output = updated;
  }
  updated = replaceSpans(output, curlPasswordSpans(output));
  changed ||= updated !== output;
  output = updated;
  updated = redactTokens(output);
  changed ||= updated !== output;
  output = updated;
  updated = replaceSpans(output, dsnSpans(output));
  changed ||= updated !== output;
  output = updated;
  const opened = work === null;
  if (opened) work = [WORK_FACTOR * output.length + WORK_BASE];
  let assigned;
  try {
    assigned = assignments(output);
  } finally {
    if (opened) work = null;
  }
  output = assigned.value; changed ||= assigned.redacted;
  updated = replaceSpans(output, entropySpans(output));
  changed ||= updated !== output;
  output = updated;
  return { value: output, redacted: changed };
}

function stabilizeText(value, maximum, nesting, spend) {
  // A redacted quoted or multiline fragment can expose an adjacent assignment.
  // Each pass of decoded text spends the allowance of its original string.
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const next = scanTextOnce(value, maximum, nesting, spend, false, false);
      value = next.value;
      if (!next.redacted) return value;
    } catch (error) {
      if (error.code !== 'invalid_secret_assignment') throw error;
      return '[REDACTED]';
    }
  }
  return '[REDACTED]';
}

function sanitizeTreeScan(value) {
  return scanTree(value, 0, false);
}

const jsonTextStart = /^[ \t\r\n\f\v]*[{["]/;

function scanTree(value, nesting, structuredText, spend, budgetOnly = false, shadowed) {
  let nodes = 0, redacted = false, hidden = false;
  // After an unclosed <private> every later key and value, in document order, is [PRIVATE].
  const scanned = (text, maximum, budget) => {
    if (hidden && !budget) { redacted = true; return { value: '[PRIVATE]', redacted: true }; }
    const before = unclosedPrivate;
    const result = scanMarked(text, maximum, nesting, spend, budget);
    if (!budget && unclosedPrivate !== before) hidden = true;
    return result;
  };

  // A value replaced whole by a marker is still read: a <private> left open inside it opens the block.
  function openInRedacted(item) {
    const pending = [[item, 0]];
    while (pending.length && !hidden && !budgetOnly) {
      const [current, depth] = pending.pop();
      if (depth > 16) fail('capture_tree_too_large');
      if (typeof current === 'string') {
        if (current.includes('<') && stripPrivateTags(current).opened) {
          hidden = true; unclosedPrivate++;
          if (privateScope) privateScope.stripped = true;
        }
        if (jsonTextStart.test(current)) {
          // A string that holds JSON: its own strings escape what the raw text does not show (\u003c).
          let parsed;
          try { parsed = JSON.parse(current); } catch { parsed = undefined; }
          if (parsed !== undefined) pending.push([parsed, depth + 1]);
        }
      }
      else if (Array.isArray(current)) for (let index = current.length - 1; index >= 0; index--) pending.push([current[index], depth + 1]);
      else if (current && typeof current === 'object') {
        // Names and values, in document order.
        const members = Object.entries(current).flat();
        for (let index = members.length - 1; index >= 0; index--) pending.push([members[index], depth + 1]);
      }
    }
  }

  // A name with a token loses all of it; a <private> left open inside it still hides what follows, as in a
  // redacted value. Any other name is read as text.
  function sanitizeKey(key) {
    if (structuredText && !budgetOnly && key.length >= 20 && redactTokens(key) !== key) {
      scanText(key, 500, nesting, spend, true);
      openInRedacted(key);
      return { value: '[REDACTED]', redacted: true };
    }
    return scanned(key, 500, budgetOnly);
  }

  function visitMember(key, child, depth) {
    const entropyMember = !budgetOnly && entropyName.test(trimKey(key))
      && typeof child === 'string' && entropySecretScan(child);
    if (entropyMember || secretMember(key, child)) {
      redacted = true;
      openInRedacted(child);
      return '[REDACTED]';
    }
    return visit(child, depth + 1);
  }

  function visit(item, depth, secretAfter) {
    if (++nodes > 10000 || depth > 12) fail('capture_tree_too_large');
    if (typeof item === 'string') {
      if (secretAfter !== undefined) {
        scanText(item, 262144, nesting, spend, true);
        redacted = true;
        const clean = scanText(item.slice(0, secretAfter) + '[REDACTED]', 262144, 0).value;
        openInRedacted(item.slice(secretAfter));
        return clean;
      }
      const result = scanned(item, 262144, budgetOnly);
      redacted ||= result.redacted;
      return result.value;
    }
    if (item === null) return item;
    if (typeof item === 'boolean') return item;
    if (typeof item === 'number' && Number.isFinite(item)) return item;
    if (Array.isArray(item)) {
      const start = budgetOnly ? -1 : curlArgumentStart(item);
      if (start >= 0) {
        const secrets = new Map(curlArgPasswords([...item.entries()].slice(start)));
        return item.map((child, index) => visit(child, depth + 1, secrets.get(index)));
      }
      return item.map(child => visit(child, depth + 1));
    }
    if (item && typeof item === 'object') {
      const result = Object.create(null);
      let suffix = 1, reserved;
      // Members are read in document order: a shadowed one (a duplicate name) where the document has it, so a block
      // it opens hides what follows; the emitted object keeps the last value of each name.
      const pairs = shadowed?.get(item) ?? Object.entries(item);
      const last = new Map(pairs.map(([key], index) => [key, index]));
      const members = new Map();
      for (const [position, [key, child]] of pairs.entries()) {
        if (last.get(key) !== position) {
          // Its name is read as the last one is, so a <private> left open there opens the block at the first member.
          if (budgetOnly) scanText(key, 500, nesting, spend, true);
          else sanitizeKey(key);
          visitMember(key, child, depth);
          continue;
        }
        if (!structuredText && ['__proto__','constructor','prototype'].includes(key)) fail('invalid_capture_key');
        const safe = sanitizeKey(key);
        let publicKey = safe.value;
        if (safe.redacted || publicKey !== key) {
          reserved ??= new Set(Object.keys(item).map(name => name.replaceAll('[REDACTADO]', '[REDACTED]')));
          let identity = publicKey.replaceAll('[REDACTADO]', '[REDACTED]');
          while (reserved.has(identity)) {
            publicKey = '[REDACTED]#' + ++suffix;
            identity = publicKey;
          }
          reserved.add(identity);
        }
        redacted ||= safe.redacted || publicKey !== key;
        members.set(key, [publicKey, visitMember(key, child, depth)]);
      }
      for (const key of Object.keys(item)) { const [publicKey, member] = members.get(key); result[publicKey] = member; }
      return result;
    }
    fail('invalid_capture_value');
  }
  const result = visit(value, 0);
  if (Buffer.byteLength(JSON.stringify(result)) > 120000) fail('capture_body_too_large');
  return { value: result, redacted };
}

// --- Names with Markdown format ---
// `**password:** v`, `` `pwd`: v ``, a Markdown list under a name, and a value below the lines of its YAML anchors and
// tags are read by a pass of their own, after all the rules above are done with the text. It only replaces pieces of
// their output with the marker, so it cannot bring back anything that they removed: what it reads wrong is a marker too
// many or one missing. It never refuses a text. The same pass as Kairos has in privacy.py. JavaScript has no possessive
// quantifiers: where they matter, `(?=(?<x>...))\k<x>` reads a run once.
const MARKER = '[REDACTED]', PRIVATE_MARKER = '[PRIVATE]';
const markCharacters = '*_`';
const NL = 'A-Za-z0-9_.-';
const bulletSource = String.raw`(?:[-*+\u2022]|[0-9]{1,3}[.)])`;
// A name with what closes after it, its separator and the blanks after it: each run of letters is read once.
const markedName = new RegExp(String.raw`(?<![${NL}])(?<name>[${NL}]{3,})(?![${NL}])(?<close>[*_\x60"']*)[${SP}]*(?<sign>=>|::?|\+?=(?!=)|[\uff1d\uff1a\ufe66])[${SP}]*`, 'g');
const marksAfter = new RegExp(String.raw`[${SP}]*(?<marks>["']?[*_\x60]{1,8})(?=[${SPN}]|$)`, 'y');
// The first bullet or quote mark of the lines under a name. The rules above take it for the value.
const leadBelow = new RegExp(String.raw`[${SP}]*[\r\n][${SPN}]*(?<lead>>|${bulletSource})(?=[${SP}])`, 'y');
const markerAhead = new RegExp(String.raw`(?<blanks>[${SPN}]*)\[REDACTED\]\)?(?=[${SPN}]|$)`, 'y');
const markOpens = {
  '*': new RegExp(String.raw`(?<!\*)\*+(?!\*)(?=[^${pySpace}])`),
  '`': new RegExp(String.raw`(?<!\x60)\x60+(?!\x60)(?=[^${pySpace}])`),
  _: new RegExp(String.raw`(?<![A-Za-z0-9_])_+(?!_)(?=[^${pySpace}])`),
};
const MARK_REACH = 200;  // how far before a name, on its line, the marks that close after it can open: `**The admin password:** v`
const NAME_REACH = 128;
const PLACE_REACH = 64;
const markedLineEnds = /\r\n?|\n/g;
const delimiter = /[<>()[\]{}|\\`$\r\n]|---|\*\/|\/\*/;  // what can open or close something many lines away
const LINES_NEAR = 12;  // how many lines around a change are read again before the whole text
const markedAhead = '*_`"\'\r\n';  // what a name without marks needs after it for this pass to read it; `&`, `!`, `#` and a marker too
const linesBelow = new RegExp(String.raw`(?:[${SP}]*(?:\r\n?|\n)(?:[${SP}]*>)*)+[${SP}]*`, 'y');
const itemBullet = new RegExp(String.raw`${bulletSource}(?:[${SP}]+|(?=[\r\n]|$))`, 'y');
const fence = /(?:```+|~~~+)[^`\r\n]*(?=[\r\n]|$)/y;
const fenceEnd = new RegExp(String.raw`[\r\n][${SP}>]*(?:\x60{3}|~~~)`, 'g');
const blockSign = new RegExp(String.raw`[|>][0-9+-]{0,2}[${SP}]*(?=[\r\n])`, 'y');
// A line under a name that is itself a field (`user: bob`, `**API key:** v`, `KEY = v`, `DB_HOST=x`) is not the value of
// that name. Its words are plain ones: with a digit or mixed case they look more like a secret than like a name.
const fieldWord = '(?:[A-Z]{1,24}|[A-Z]?[a-z]{1,24})';
const fieldBelow = new RegExp(String.raw`[*_\x60"']{0,4}${fieldWord}(?:[_. -]${fieldWord}){0,4}(?:[*_\x60"']{0,4}[ \t]{0,4}(?:::?|\uff1a)(?=[${pySpace}*_\x60]|$)`
  + String.raw`|[*_\x60"']{0,4}[ \t]{1,4}=>?[ \t])|[A-Z]{1,24}(?:_[A-Z]{1,24}){0,4}=(?=[^${pySpace}=])`, 'y');
const fieldHere = new RegExp(String.raw`[*_\x60"']{0,4}(?<name>[A-Za-z_][A-Za-z0-9_.-]{1,63})[*_\x60"']{0,4}[ \t]{0,4}(?:::?(?=[${pySpace}*_\x60]|$)|=(?=[^=]))`, 'y');
const markedQuoted = { '"': /"((?:[^"\\]|\\.){0,4096})"/suy, "'": /'((?:[^'\\]|\\.){0,4096})'/suy };
const markRun = /[*_`]{1,8}/y;
// A word up to a blank, with the strings and the substitutions glued to it. A quote or a backtick that ends the word
// closes something outside.
const markedWord = new RegExp(String.raw`(?:[^${pySpace}"'\x60\\$]+|\\[^\r\n]|\$\([^()\r\n]{0,256}\)|[$\\]|(?!["'\x60]{1,4}[*_]{0,3}[,;.:!?)\]}>]{0,4}(?:[${pySpace}]|$))`
  + String.raw`(?:"[^"\r\n]{0,4096}"|'[^'\r\n]{0,4096}'|\x60[^\x60\r\n]{0,4096}\x60|["'\x60]))+`, 'uy');
const markedText = /[*_`>+&!\u20220-9]/;  // a text without any of these has nothing for this pass
const ASCII_SPACE = ' \t\r\n\f\v';
const markerFollows = ASCII_SPACE + ',;)&}]<>"\'';  // what safePrefix takes after a marker
const markedTail = ',;)]}*`';
const wordEnds = new RegExp(String.raw`[${pySpace},;.:!?)\]}>"'*_\x60]|$`, 'y');
const alphanumeric = /[\p{L}\p{N}]/u;
const startsAlphanumeric = /[\p{L}\p{N}]/uy;
const notPySpace = new RegExp(`[^${pySpace}]`);
const pySpaces = new RegExp(`[${pySpace}]+`);
// After a name that only calls for the entropy of its value: what Markdown puts before it, on the line of the name or on
// the next one with text.
const entropyValueAhead = new RegExp(String.raw`(?:(?=(?<a>[${SPN}>]*))\k<a>(?:\x60{3,}|~{3,})[^\x60\r\n]*[\r\n])?(?=(?<b>[${SPN}>]*))\k<b>`
  + String.raw`(?:(?:${bulletSource}|[|>][0-9+-]{0,2})(?=(?<c>[${SPN}]+))\k<c>)?(?=(?<d>[*_\x60"'(\[<]{0,8}))\k<d>(?=(?<e>[${SP}]*))\k<e>(?<value>[A-Za-z0-9+/_=%-]+)`, 'y');
const authSchemes = new Set(['digest', 'hawk', 'oauth', 'aws4-hmac-sha256', 'basic', 'bearer', 'token', 'negotiate', 'apikey']);
// `` `token`: the value that...``: a word that only joins others, with more text after it, starts a sentence.
const sentenceWords = new Set((
  'a an and any are as at be but by can credential each every followed for from has have how if in is it its may must never no not of '
  + 'on only or our returns same see session should signed stored that the these this those to was we were what when where which while '
  + 'who will with without you your '
  + 'al cada como con credencial cuando de debe del devuelve donde el en es esa ese eso esta estas este esto estos firmada firmado '
  + 'guardada guardado hay la las le les lo los ni nunca o para pero por porque puede que se seguida seguidas seguido seguidos sesi\u00f3n '
  + 'si sin solo son su sus un una unas unos y ya').split(' '));
// `` `token`: string, required``: the type of a field, or whether it can be left out, is not its value.
const typeWord = '(?:string|str|text|integer|int|number|boolean|bool|object|array|uuid|date|datetime|null|none|required|optional|nullable'
  + '|cadena|texto|entero|n[u\\u00fa]mero|booleano|objeto|lista|fecha|nulo|obligatori[oa]|opcional|requerid[oa])';
const typeValue = new RegExp(String.raw`[*_\x60"'(\[<]{0,3}${typeWord}(?=(?<more>(?:[*_\x60"' ,\/|]{1,4}${typeWord})*))\k<more>[*_\x60"')\]>]{0,3}`
  + String.raw`(?=[${SP}]*(?:[,;.:|)\]}]{1,3}(?:[${pySpace}]|$)|[\r\n]|$)|[${SP}]+(?:\(|[\u2013\u2014\-][${SP}]))`, 'iuy');
// Under the title of a procedure (`**Create a token:**`, `How to rotate the token:`) come its steps: a line with three
// plain words or more, and nothing that looks like a value, is text. Any other words before the name are part of it (`New
// password:`), and all its lines are values.
const letter = String.raw`[\p{L}\p{Nl}\p{No}]`;
const lowerLetter = String.raw`(?:(?![A-Z])${letter})`;
const procedure = new RegExp(String.raw`^(?=(?<head>(?:[${SP}>#*_\x60"'(]+|${bulletSource}(?=[${SP}]))*))\k<head>(?:(?:how|steps) to ${letter}+|(?:pasos para|c[o\u00f3]mo) ${letter}+`
  + '|create|creating|generate|generating|rotate|rotating|change|changing|renew|renewing|revoke|revoking|obtain|obtaining|request|requesting'
  + '|crear|creaci[o\\u00f3]n|generar|rotar|cambiar|renovar|revocar|obtener|solicitar|pedir)'
  + String.raw`(?: [*_\x60"']{0,3}${letter}{1,24}){0,5} [*_\x60"']{0,4}$`, 'iu');
const textWord = new RegExp(String.raw`^["'(*_\x60]{0,3}(?:${letter}${lowerLetter}{0,23}|[A-Z]{2,12})(?:['\u2019\-]${lowerLetter}{1,24}){0,3}["')*_\x60,;.:!?]{0,4}$`, 'u');
const fenceLine = /^(?:```|~~~)[a-z]{0,12}$/;
const opaqueSource = String.raw`(?=[^${pySpace}\/]{0,64}?[0-9])(?=[^${pySpace}\/]{0,64}?[A-Za-z])[^${pySpace}\/]{6}|(?=[A-Za-z]{0,64}?[a-z][A-Z])[A-Za-z]{8}`;
const opaqueWord = new RegExp(opaqueSource, 'uy');
const valueWord = new RegExp(  // as above, or shorter, or a number, or with a sign that a word does not have
  opaqueSource + String.raw`|[0-9]{4}|(?=[^${pySpace}\/]{0,64}?[0-9])(?=[^${pySpace}\/]{0,64}?[A-Za-z])[^${pySpace}\/]{5}|[\p{L}\p{N}][$!#%^&*~=+?]{1,8}[\p{L}\p{N}]`
  + String.raw`|(?=[^${pySpace}]{0,64}?[0-9])(?=[^${pySpace}]{0,64}?[a-z])(?=[^${pySpace}]{0,64}?[A-Z])[^${pySpace}]{5}`, 'u');
const blankSet = new Set(MYSQL_BLANKS);

function matchAt(pattern, text, position) {
  pattern.lastIndex = position;
  return pattern.exec(text);
}
const isIn = (characters, character) => character !== undefined && characters.includes(character);
function blanksEnd(text, position, stop = text.length) {
  while (position < stop && blankSet.has(text[position])) position++;
  return position;
}
// The first index of the sorted numbers that is not less than value.
function bisect(numbers, value) {
  let low = 0, high = numbers.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (numbers[middle] < value) low = middle + 1;
    else high = middle;
  }
  return low;
}
// How many characters the piece has, up to 4. An emoji is one or more characters of two units each.
const characters = (text, start, end) => end - start > 7 ? 4 : [...text.slice(start, end)].length;
const safeSpan = (text, start, end) => placeholder(text.slice(start, end));

const markedKinds = new Map();
// Whether the name is that of a secret (true), only calls for the entropy of its value (false) or neither (null).
function markedKind(name) {
  let kind = markedKinds.get(name);
  if (kind === undefined) {
    const plain = name.replace(/^_+/, '').replace(/_+$/, '');
    kind = secretKey(name) || secretKey(plain) || (name.startsWith('__') && secretKey('_' + plain)) ? true  // `_` around `_auth`
      : entropyName.test(plain) ? false : null;
    if (markedKinds.size >= 512) markedKinds.clear();
    markedKinds.set(name, kind);
  }
  return kind;
}

// Where the content of the line starts, after its quote marks (`> `), and its indentation after them. It is not after stop.
function lineContent(text, line, stop = text.length) {
  let quoted = line;
  for (;;) {
    const mark = blanksEnd(text, quoted, stop);
    if (mark >= stop || text[mark] !== '>') break;
    quoted = mark + 1;
  }
  const content = blanksEnd(text, quoted, stop);
  return [content, content - quoted - (line < quoted && quoted < content ? 1 : 0)];  // the blank after a quote mark is part of it
}

// The bounds that the names of the pass share: those of the lines, the fences and the properties of YAML on the lines
// below a name.
class MarkedLines {
  constructor(text) {
    this.text = text;
    this.words = new Finder(new RegExp(yamlWordEnd.source, 'g'), text);
    this.fences = new Finder(new RegExp(fenceEnd.source, 'g'), text);
    this.comment = [0, 0];
    this.runs = [null, null];  // the last run of properties, read without leads and with them
    this.columns = new Map();
    this.title = [-1, false];
    this.breaks = [];
    for (let index = 0; index < text.length; index++) {
      const code = text.charCodeAt(index);
      if (code === 10 || code === 13) this.breaks.push(index);
    }
  }
  lineStart(position) {
    const index = bisect(this.breaks, position);
    return index ? this.breaks[index - 1] + 1 : 0;
  }
  lineEnd(position) {
    return this.breaks[bisect(this.breaks, position)] ?? this.text.length;
  }
  // Where the text after the blanks, the line breaks and the comments at position starts.
  afterGap(position) {
    const { text } = this;
    const gap = at => {
      while (at < text.length && ' \t\r\n'.includes(text[at])) at++;
      return at;
    };
    const content = gap(position);
    if (text[content] === '#' && content && ' \t\r\n'.includes(text[content - 1])) {
      if (!(this.comment[0] <= content && content < this.comment[1])) {
        let end = content;
        while (text[end] === '#') end = gap(this.lineEnd(end));
        this.comment = [content, end];
      }
      return this.comment[1];
    }
    return content;
  }
  // What stands at position (`&` a property, `#` a comment, `-` a dash) and what is before it, on its line and after start.
  place(kind, start, position) {
    const before = this.text.slice(Math.max(start, position - PLACE_REACH), Math.max(start, position));
    return kind + before.slice(Math.max(before.lastIndexOf('\n'), before.lastIndexOf('\r')) + 1);
  }
  // Where the run of anchors and tags from first on starts and ends.
  runAt(first, leads) {
    const kind = leads?.size ? 1 : 0;
    const known = this.runs[kind];
    if (known && known[0] <= first && first < known[1]) return known;
    const { text } = this;
    let end = first;
    while (end < text.length) {
      if (text[end] === '&' || text[end] === '!') {
        const word = this.words.find(end + 1);
        if (!word || !' \t\r\n'.includes(word[0]) || text[word.index - 1] === ';') break;  // `&nbsp;` is an entity of HTML
        end = word.index;
      } else if (!kind || !text.startsWith(MARKER, end)) break;
      else {
        const place = this.place('&', first, end);
        if (end === first || (leads.has(place) && notPySpace.test(place.slice(1)))) end += MARKER.length;  // it follows another one
        else if (leads.has(this.place('#', first, end))) end = this.lineEnd(end);
        else break;
      }
      end = this.afterGap(end);
    }
    return this.runs[kind] = [first, end];
  }
  // What the rules above can take for the value in the run from first to value: a property, a comment or the dash of an item.
  addLeads(first, value, leads) {
    const { text } = this;
    let end = first;
    while (end < value) {
      leads.set(this.place('&', first, end), '&');
      end = this.words.find(end + 1).index;
      const content = blanksEnd(text, end);
      if (text[content] === '#') leads.set(this.place('#', first, content), '#');
      end = this.afterGap(end);
    }
    if (matchAt(itemBullet, text, value)) leads.set(this.place('-', first, value), '-');
  }
  // Where the value of a name is, after the anchors and tags that follow position, if a line ends before it. Otherwise
  // null. In the output of the rules above, a marker can stand for one of them or for a comment (leads).
  properties(position, leads) {
    const { text } = this;
    const first = this.afterGap(position);
    if (text[first] !== '&' && text[first] !== '!'
        && !(leads?.size && text.startsWith(MARKER, first) && leads.has(this.place('&', position, first)))) return null;
    const end = this.runAt(first, leads)[1];
    return first < end && end < text.length && this.lineEnd(position) < end ? end : null;
  }
  // The indentation of the content of the line of position, which is not after it.
  indentation(position) {
    const line = this.lineStart(position);
    const key = this.text[position] === '>' ? -position : line;  // the sign of a block, not a quote mark
    if (!this.columns.has(key)) this.columns.set(key, lineContent(this.text, line, position)[1]);
    return this.columns.get(key);
  }
  // Whether value, on a line below the name at start, can be its value: it is more indented, as in YAML, or an item of a
  // list, or it does not look like a word of the next paragraph.
  below(start, value) {
    if (matchAt(opaqueWord, this.text, value)) return true;
    const head = this.indentation(start), column = this.indentation(value);
    return column > head || (column === head && matchAt(itemBullet, this.text, value) !== null);
  }
  // Whether the line is one of the steps under a title that ends in the name at start (`How to rotate the token:`).
  step(start, first, last) {
    if (!plainLine(this.text, first, last)) return false;
    if (this.title[0] !== start) this.title = [start, titled(this.text, start, this)];
    return this.title[1];
  }
}

// The names that the pass reads: where the name starts, whether it is that of a secret or only calls for the entropy of
// the value, where its value starts, whether its marks are closed, where the value after its properties starts, the marker
// after it, whether a marker can stand for one of its properties. If they are wanted, it adds the leads of the text to leads.
function* markedNames(text, lines, leads, wanted) {
  const marked = text.includes(MARKER);
  let known = null;
  for (const found of text.matchAll(markedName)) {
    let { name, close } = found.groups;
    const { sign } = found.groups;
    const begin = found.index + found[0].length;
    if (begin >= text.length) continue;
    const ahead = text[begin];
    const whole = name.length;
    if (name.endsWith('_')) {
      name = name.replace(/_+$/, '');
      close = '_' + close;
    }
    const underscores = whole - name.length;
    let marks = [...markCharacters].filter(mark => close.includes(mark));
    let marker = null;
    if (marked && (ahead === '[' || ahead === '\r' || ahead === '\n')) {
      const match = matchAt(markerAhead, text, begin);
      if (match) marker = { start: begin + match.groups.blanks.length, end: begin + match[0].length };
    }
    if (!marks.length && !markedAhead.includes(ahead) && !marker && (!'&!#'.includes(ahead) || sign !== ':')) continue;
    name = name.slice(-NAME_REACH);
    if (name.length < 3 || close.length > 8) continue;
    const secret = markedKind(name);
    if (secret === null) continue;
    const start = found.index + whole - name.length - underscores;
    let after = '*_`"\''.includes(ahead) ? matchAt(marksAfter, text, begin) : null;
    if (after && after.groups.marks.includes('`') && sign.endsWith('=')) after = null;  // a code span that ends in `NAME=` names it, without a value
    let value = null;
    let hidden = false;  // whether a marker stands for one of the properties or for a comment after them
    if (sign === ':' && ('&!#\r\n'.includes(ahead) || marker)) {
      value = lines.properties(begin);
      if (marked) {
        const first = lines.afterGap(begin);
        hidden = text.startsWith(MARKER, text[first] === '&' || text[first] === '!' ? lines.runAt(first, null)[1] : first);
      }
      if (value && secret && !lines.below(start, value)) value = null;
    }
    let closed = false;
    if (marks.length || after) {
      let window = text.slice(Math.max(0, start - MARK_REACH), start + name.length - name.replace(/^_+/, '').length + 1);
      window = window.slice(Math.max(window.lastIndexOf('\n'), window.lastIndexOf('\r')) + 1);
      const opened = mark => window.includes(mark) && markOpens[mark].test(window);
      if (after && ![...after.groups.marks.replace(/^["']+|["']+$/g, '')].every(opened)) after = null;
      closed = marks.length > 0 && marks.every(opened);
    }
    const afterEnd = after ? begin + after[0].length : 0;
    if (wanted && value) {
      const run = lines.runs[0];
      const first = lines.afterGap(begin);
      leads.set(lines.place('&', begin, first), '&');
      if (run !== known) {
        known = run;
        lines.addLeads(run[0], value, leads);
      }
    }
    if (wanted && after) {
      const key = text.slice(start, afterEnd - after.groups.marks.length);
      if (!leads.has(key)) leads.set(key, after.groups.marks);
    } else if (wanted && (ahead === '\r' || ahead === '\n')) {
      const below = matchAt(leadBelow, text, begin);
      if (below) {
        const key = text.slice(start, begin + below[0].length - below.groups.lead.length);
        if (!leads.has(key)) leads.set(key, below.groups.lead);
      }
    }
    if (closed || after || value || marker || hidden) {
      yield { start, secret, begin: after ? afterEnd : begin, marked: closed || after !== null, value, marker, hidden };
    }
  }
}

// Where the line of position starts, for a position on a later line than start.
function lineAfter(text, start, position) {
  const span = text.slice(start, position);
  const last = Math.max(span.lastIndexOf('\n'), span.lastIndexOf('\r'));
  return last < 0 ? 0 : start + last + 1;
}

// Whether the line is text: three plain words or more, and no word that looks like a value; or a fence.
function plainLine(text, start, end) {
  const line = text.slice(start, end);
  if (fenceLine.test(line)) return true;
  const words = line.split(pySpaces).filter(Boolean);
  if (words.length <= 2) return false;
  let plain = 0;
  for (const word of words) if (textWord.test(word)) plain++;
  return plain > 2 && !words.some(word => word.length > 64 || valueWord.test(word));
}

// Whether the name at start ends the title of a procedure, as in `How to rotate the token:`.
function titled(text, start, lines) {
  const line = lines.lineStart(start);
  return start - line <= MARK_REACH && procedure.test(text.slice(line, start));
}

const lastOf = bullet => bullet.trim().at(-1);
const nextLine = (text, end) => end + (text.startsWith('\r\n', end) ? 2 : 1);

// The items of a Markdown list whose first item has its content at content: their spans, with their more indented lines.
// An item can be less indented than the first one, down to least.
function markedList(text, content, indent, least, kind, lines, start) {
  const spans = [];
  let skipped = 0;
  let field = null;  // whether the current item is a field, not a value
  for (;;) {
    let end = lines.lineEnd(content);
    if (content < end) {
      field ??= matchAt(fieldBelow, text, content) !== null;
      if (field) skipped++;
      else if (!safeSpan(text, content, end) && !lines.step(start, content, end)) spans.push([content, end]);
    }
    let column;
    for (;;) {
      if (end >= text.length || skipped > 64) return spans;
      [content, column] = lineContent(text, nextLine(text, end));
      end = lines.lineEnd(content);
      if (content < end) break;
    }
    const bullet = matchAt(itemBullet, text, content);
    if (bullet && least <= column && column <= indent && lastOf(bullet[0]) === kind) {
      content += bullet[0].length;
      field = null;
    } else if (column <= indent) return spans;
  }
}

// The lines under lineEnd that are more indented than indent, as one span.
function markedBlock(text, lineEnd, indent, lines) {
  let begin = -1, end = -1;
  while (lineEnd < text.length) {
    const line = nextLine(text, lineEnd);
    if (begin < 0 && matchAt(startsAlphanumeric, text, line)) break;  // without indentation
    const [content, column] = lineContent(text, line);
    lineEnd = lines.lineEnd(content);
    if (content < lineEnd) {
      if (column <= indent) break;
      if (begin < 0) begin = content;
      end = lineEnd;
    }
  }
  return begin < 0 ? [] : [[begin, end]];
}

// Whether only blanks and marks come before the name at start on its line, as in a YAML text.
function startsLine(text, start) {
  const head = text.slice(Math.max(0, start - 72), start).replace(/[*_`"']+$/, '').replace(/[ \t]+$/, '');
  return head ? head.endsWith('\r') || head.endsWith('\n') : start <= 72;
}

// The spans of the value of a secret name with Markdown format, and where the first of them ends, with its quotes or
// marks. lead: what the marker before position stands for; value: where it is after its properties, on a line below.
function markedValue(text, start, position, lead, value, lines) {
  let content = blanksEnd(text, position);
  let below = lead ? !markCharacters.includes(lead[0]) || (lead === '*' && text.slice(start, position).includes('\n')) : false;
  if (content === text.length) return [[], content];
  let item = null, indent = 0, least = null;
  if (below) {
    if (lead !== '>') {
      item = lead.at(-1);
      indent = lineContent(text, lineAfter(text, start, position))[1];
    } else {
      const bullet = matchAt(itemBullet, text, content);
      if (bullet) {
        item = lastOf(bullet[0]);
        indent = content - position;
        content += bullet[0].length;
      }
    }
  } else if (value || text[content] === '\r' || text[content] === '\n') {
    const [head, headIndent] = lineContent(text, lines.lineStart(start));
    const sign = matchAt(notBlank, text, value || content);
    if (sign && matchAt(blockSign, text, sign.index)) {
      const spans = markedBlock(text, lines.lineEnd(sign.index), headIndent, lines);
      if (spans.length) return [spans, spans[0][1]];
    }
    content = value || content + matchAt(linesBelow, text, content)[0].length;
    if (content === text.length) return [[], content];
    below = true;
    indent = lineContent(text, lineAfter(text, start, content))[1];
    const bullet = matchAt(itemBullet, text, content);
    if (bullet) {
      least = headIndent + (matchAt(itemBullet, text, head) ? 1 : 0);
      if (indent < least) return [[], content];  // the next item of the list that the name is in
      item = lastOf(bullet[0]);
      content += bullet[0].length;
    }
  }
  if (item) {
    const spans = markedList(text, content, indent, least ?? indent, item, lines, start);
    return [spans, spans.length ? spans[0][1] : content];
  }
  const fenced = text[content] === '`' || text[content] === '~' ? matchAt(fence, text, content) : null;
  if (fenced) {
    const open = content + fenced[0].length;
    const end = lines.fences.find(open)?.index ?? text.length;
    const under = matchAt(linesBelow, text, open);
    let begin = under ? open + under[0].length : end;
    if (begin >= end || matchAt(fieldBelow, text, begin)) return [[], open];
    if (titled(text, start, lines)) {
      const spans = [];
      while (begin < end) {
        const stop = Math.min(end, lines.lineEnd(begin));
        if (begin < stop && !safeSpan(text, begin, stop) && !plainLine(text, begin, stop)) spans.push([begin, stop]);
        begin = stop < end ? stop + matchAt(linesBelow, text, stop)[0].length : end;
      }
      return [spans, end];
    }
    return [safeSpan(text, begin, end) ? [] : [[begin, end]], end];
  }
  if (!below && matchAt(blockSign, text, content)) {
    const spans = markedBlock(text, lines.lineEnd(content), lineContent(text, lines.lineStart(start))[1], lines);
    return [spans, spans.length ? spans[0][1] : content];
  }
  if (below) {
    if (matchAt(fieldBelow, text, content) || lines.step(start, content, lines.lineEnd(content))) return [[], content];
  } else {
    const field = matchAt(fieldHere, text, content);
    if (field && (secretKey(field.groups.name) || entropyName.test(field.groups.name))) return [[], content];
  }
  let begin, end, outer, found = false;
  for (let turn = 0; turn < 3 && !found; turn++) {
    const first = text[content];
    const types = matchAt(typeValue, text, content);
    if (types) return [[], content + types[0].length];
    const safe = first === '[' || first === '$' ? matchAt(safePrefix, text, content) : null;
    if (safe && !isQuote(text[content + safe[0].length])) return [[], content + safe[0].length];
    begin = -1;
    if (isQuote(first)) {
      const quoted = matchAt(markedQuoted[first], text, content);
      if (quoted) {
        outer = content + quoted[0].length;
        [begin, end] = [content + 1, outer - 1];
      } else {
        begin = content;
        end = outer = lines.lineEnd(content);
      }
    } else if (markCharacters.includes(first)) {
      const run = matchAt(markRun, text, content)[0];
      const limit = Math.min(lines.lineEnd(content), content + WINDOW);
      const closing = text.slice(0, limit).indexOf(run, content + run.length);
      if (closing > 0 && notPySpace.test(text.slice(content + run.length, closing))) {
        [begin, end, outer] = [content + run.length, closing, closing + run.length];
      }
    } else if ((first === '[' || first === '{') && !matchAt(markerOpen, text, content) && !text.startsWith(PRIVATE_MARKER, content)) {
      begin = content;
      end = outer = containerEnd(text, content);
      const glued = matchAt(markedWord, text, end);
      if (glued) end = outer = end + glued[0].length;
    }
    if (begin >= 0 && matchAt(wordEnds, text, outer)) {
      while (begin < end && isIn(ASCII_SPACE, text[begin])) begin++;
      while (begin < end && isIn(ASCII_SPACE, text[end - 1])) end--;
    } else {
      const word = matchAt(markedWord, text, content);
      begin = content;
      end = content + (word ? word[0].length : 1);
      if (first === '&' || first === '!' || (/[0-9]/.test(first) && matchAt(itemBullet, text, content))) {
        const named = matchAt(markedWord, text, blanksEnd(text, end));
        if (named) end = named.index + named[0].length;  // an anchor or a tag of YAML, or a number (`1. v`), and the value
      }
      if (end - begin < 32 && authSchemes.has(text.slice(begin, end).toLowerCase())) end = lines.lineEnd(content);
      if (safeSpan(text, begin, end)) return [[], end];
      while (end > begin && markedTail.includes(text[end - 1])
          && ![MARKER, PRIVATE_MARKER].some(marker => end - marker.length >= begin && text.startsWith(marker, end - marker.length))) end--;
      outer = end;
    }
    if (end > begin && (characters(text, begin, end) > 3 || alphanumeric.test(text.slice(begin, end)))) { found = true; break; }
    // A sign alone (`**password:** - v`, `= v`, `-> v`) is not the value: what follows it is.
    const following = blanksEnd(text, Math.max(end, content + 1));
    if (below || following >= text.length || text[following] === '\r' || text[following] === '\n') return [[], content];
    content = following;
  }
  if (!found) return [[], content];
  if (safeSpan(text, begin, end) || text.slice(begin, end) === PRIVATE_MARKER) return [[], outer];
  if (end - begin < 32 && sentenceWords.has(text.slice(begin, end).toLowerCase())) {
    const more = blanksEnd(text, outer);
    if (more > outer && more < text.length && text[more] !== '\r' && text[more] !== '\n') return [[], outer];
  }
  const spans = [[begin, end]];
  if (startsLine(text, start)) {
    // The lines under it that are more indented go on with the value, unless they hold a list or fields of their own.
    const column = lineContent(text, lines.lineStart(start))[1];
    for (const [first, last] of markedBlock(text, lines.lineEnd(outer), column, lines)) {
      if (!matchAt(itemBullet, text, first) && !matchAt(fieldBelow, text, first) && !safeSpan(text, first, last)) spans.push([first, last]);
    }
  }
  return [spans, outer];
}

// What the names of the pass leave in text, the output of the other rules. leads: those of the text that they read.
function* markedSpans(text, names, leads, lines) {
  if (!leads?.size) leads = null;
  let position = 0;
  const shared = new Map();
  for (const name of names) {
    const { start, secret, marked, hidden } = name;
    let { begin, value } = name;
    if (start < position) continue;
    let lead = name.marker && leads ? leads.get(text.slice(start, name.marker.start)) ?? null : null;
    let marker = -1;  // where the marker that stands for the lead is
    if (hidden && leads) {
      value = lines.properties(begin, leads) || value;
      if (value && secret && !lines.below(start, value)) value = null;
    }
    if (value && leads && text.startsWith(MARKER, value)
        && leads.has(lines.place('-', lines.runAt(lines.afterGap(begin), leads)[0], value))) {
      begin = value + MARKER.length;
      marker = value;
      lead = '-';
      value = null;
    } else if (lead) {
      begin = name.marker.end;
      marker = name.marker.start;
      value = lines.properties(begin, leads);
      if (value && secret && !lines.below(start, value)) value = null;
    } else if (name.marker && !value) continue;  // the value is a marker already
    else if (!marked && !value) continue;
    if (shared.get(secret) === (value || begin)) continue;  // another name of the same line had the same value after its properties
    shared.set(secret, value || begin);
    if (text.startsWith(MARKER, value || begin) && matchAt(safePrefix, text, value || begin)) continue;
    if (!secret) {
      const token = matchAt(entropyValueAhead, text, value || begin);
      if (token && entropySecretScan(token.groups.value)) {
        const end = token.index + token[0].length;
        yield [end - token.groups.value.length, end];
        position = end;
      }
      continue;
    }
    const [spans, end] = markedValue(text, start, begin, lead, value, lines);
    if (marker >= 0 && spans.length && markCharacters.includes(lead[0]) && !/[\r\n]/.test(text.slice(marker, spans[0][0]))
        && (end === text.length || markerFollows.includes(text[end]))) {
      spans[0] = [marker, end];  // the marks after the separator are already a marker: one is enough
    }
    for (const span of spans) {
      yield span;
      position = span[1];
    }
  }
}

// Where the strings of a JSON text are, as they are written ([start, end] with their quotes), or null if it is not one.
function jsonLiterals(text) {
  if (!jsonTextStart.test(text) || parseEmbedded(text) === NOT_JSON) return null;
  const literals = [];
  for (let start = text.indexOf('"'); start >= 0; start = text.indexOf('"', start)) {
    let end = start + 1;
    while (end < text.length && text[end] !== '"') end += text[end] === '\\' ? 2 : 1;
    literals.push([start, end + 1]);
    start = end + 1;
  }
  return literals;
}

// Whether the piece opens or closes nothing: no bracket, no tag, no line, and its quotes in pairs.
function inert(piece) {
  piece = piece.replaceAll(MARKER, '');
  return !delimiter.test(piece) && piece.split('"').length % 2 === 1 && piece.split("'").length % 2 === 1;
}

// A text with its names for the pass, read once, and its leads. The strings of a JSON text are read one by one, decoded,
// and one without a value to hide stays as it is written.
class MarkedText {
  constructor(text, wanted = true, leads = new Map(), depth = 0) {
    this.text = text;
    this.leads = leads;
    this.changed = [];  // where the markers of hide are in its result, for a text that is not JSON
    this.local = true;  // whether what they replaced cannot delimit anything for the rules that read far from it
    this.strings = null;
    const literals = depth < 8 ? jsonLiterals(text) : null;
    if (!literals) {
      this.lines = new MarkedLines(text);
      this.names = [...markedNames(text, this.lines, leads, wanted)];
    } else {
      this.strings = literals.map(([start, end]) => [start, end, new MarkedText(JSON.parse(text.slice(start, end)), wanted, leads, depth + 1)]);
    }
  }
  // The text with the values of its names hidden. leads: those of the text that the rules above read.
  hide(leads) {
    const { text } = this;
    if (!this.strings) {
      if (!this.names.length) return text;
      const spans = [...markedSpans(text, this.names, text.includes(MARKER) ? leads : null, this.lines)];
      let moved = 0;
      this.changed = [];
      this.local = !text.includes('<<') && spans.every(([start, end]) => inert(text.slice(start, end)));
      for (const [start, end] of spans) {
        this.changed.push(start + moved);
        moved += MARKER.length - (end - start);
      }
      return replaceSpans(text, spans);
    }
    let output = '', position = 0;
    for (const [start, end, string] of this.strings) {
      const clean = string.hide(leads);
      if (clean !== string.text) {
        output += text.slice(position, start) + JSON.stringify(clean);
        position = end;
      }
    }
    return output + text.slice(position);
  }
}

// A scan of a text that this scan already produced: its private blocks are gone and must not open the ones of the caller.
function rescan(value, maximum, stabilize) {
  const saved = [unclosedPrivate, privateScope, work];
  privateScope = null;
  work = null;  // each scan of the output has the budget of a text: this pass does not take from the first scan
  try {
    return scanText(value, maximum, 0, undefined, false, stabilize);
  } finally {
    [unclosedPrivate, privateScope, work] = saved;
  }
}

// Whether the other rules leave the lines around the places as they are. False if those lines are most of the text.
function stableNear(text, places, maximum) {
  const chunks = [];
  const lines = [0];
  for (const found of text.matchAll(markedLineEnds)) lines.push(found.index + found[0].length);
  lines.push(text.length);
  for (const place of places) {
    const last = chunks.at(-1);
    if (last && place < last[1]) continue;
    const line = bisect(lines, place + 1) - 1;
    const start = lines[Math.max(0, line - LINES_NEAR)], end = lines[Math.min(line + LINES_NEAR + 1, lines.length - 1)];
    if (last && start <= last[1]) last[1] = end;
    else chunks.push([start, end]);
  }
  if (2 * chunks.reduce((sum, [start, end]) => sum + end - start, 0) > text.length) return false;
  try {
    return !chunks.some(([start, end]) => rescan(text.slice(start, end), maximum, false).redacted);
  } catch (error) {
    if (error instanceof KairosError) return false;
    throw error;
  }
}

// The pass over text, what the other rules made of source, until a scan leaves it as it is.
function redactMarked(text, source, maximum) {
  if (!markedText.test(source)) return text;
  maximum = 2 * maximum + 1000;  // the markers can make it longer than the text that was accepted
  const hidden = (current, before) => {
    const read = new MarkedText(current, current.includes(MARKER));
    if (!current.includes(MARKER) || current === before) return [read.hide(read.leads), read];
    const updated = read.hide(new MarkedText(before).leads);
    return [updated !== current ? updated : read.hide(read.leads), read];  // what a second scan of the output reads
  };
  let [updated, read] = hidden(text, source);
  if (updated === text) return text;
  for (let turn = 0; turn < 3; turn++) {
    const previous = updated;
    if (read.strings || !read.local || !stableNear(previous, read.changed, maximum)) {
      try {
        updated = rescan(previous, maximum, true).value;
      } catch (error) {
        if (!(error instanceof KairosError)) throw error;
        return MARKER;
      }
    }
    text = updated;
    [updated, read] = hidden(text, previous);
    if (updated === text) break;
  }
  return updated;  // after the last turn too: it only has more markers than a text that the other rules leave as it is
}

// scanText, and then the pass of the names with Markdown format over the whole text: over a JSON text at the end, not over
// each of its strings.
function scanMarked(value, maximum, nesting, spend, budgetOnly, extra) {
  const result = scanText(value, maximum, nesting, spend, budgetOnly);
  if (nesting || budgetOnly) return result;
  const updated = redactMarked(extra ? extra(result.value) : result.value, value, maximum);
  return { value: updated, redacted: result.redacted || updated !== result.value };
}

// Every pattern of the module, for the pattern guard of the tests (tests/privacy/pattern-guard.test.mjs).
export const patternsForTests = () => ({
  knownSecretName, passSuffix, keyWhitespace, booleanValue, nameEscapes, camelCase, namePunctuation, placeholderOpen,
  nameInitial, nameCharacter, hex, indexedAssignment, setterCall, shellSet, cmdSet, cmdEnd, lineEndChars, fieldEnd,
  assignmentEnd, pgpass, pgpassHost, pgpassVersion, pgpassPort, pgpassHex, netrc, configSet, opensslPass,
  passwordFlag, mysqlStart, mysqlWord, shellToken, mysqlAssignment, mysqlDuration, blankRun, blankRunAnywhere,
  commandStop, mysqlArgument, mysqlTakesValue, mysqlAnyPassword, dockerEnv, envFetchBlock, substitutionStart,
  substitutionToken, psCommand, psNextCommand, psWord, psGap, psParameter, psPath, psName, bracedEnv, setWord,
  setxOption, setGap, setRest, xmlSetting, xmlCommentsRun, xmlClosing, xmlElement, xmlStartTag, xmlKeyHint,
  xmlKeyValue, xmlAttribute, xmlUnquoted, xmlToken, xmlSpace, notBlank, itemTail, plainWord, dockerWord, dockerTail,
  lineHead, dockerHead, yamlHead, lineValue, heredocStart, yamlItem, yamlLineIndent, yamlProperties,
  yamlWordEnd, yamlBlock, yamlIndent, yamlEmphasis, yamlValueOpeners, wordAfter, asciiWord, awsWord, skWord, unicodeWord, unicodeTokenWord, hexDigit,
  hexPair, curlCommand, entropyName, jsonMarkers, joinedQuote, cutTag, jsonTextStart, quoteStops,
  safePrefix, markerOpen, markedName, marksAfter, leadBelow, markerAhead, markOpens, markedLineEnds, delimiter, linesBelow, itemBullet, fence, fenceEnd,
  blockSign, fieldBelow, fieldHere, markedQuoted, markRun, markedWord, markedText, wordEnds, alphanumeric, startsAlphanumeric, notPySpace, pySpaces,
  entropyValueAhead, typeValue, procedure, textWord, fenceLine, opaqueWord, valueWord,
});
export const sanitizeText = failClosed('refuse', sanitizeTextScan);
export const sanitizePayload = failClosed('refuse', sanitizePayloadScan);
export const validateSerializedCapture = failClosed('refuse', validateSerializedCaptureScan);
export const sanitizeTree = failClosed('refuse', sanitizeTreeScan);
export const entropySecret = failClosed(true, entropySecretScan);
