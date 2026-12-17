import fs from 'node:fs';
import childProcess from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import { randomUUID, createHash } from 'node:crypto';
import { fail } from './errors.mjs';

export const MAX_FILE = 1024 * 1024;
export const hash = value => createHash('sha256').update(value).digest('hex');
export const jsonBytes = value => Buffer.from(JSON.stringify(value, null, 2) + '\n');
export const sameBytes = (a, b) => a === null || b === null ? a === b : a.equals(b);
export const within = (root, target) => {
  const relative = path.relative(root, target);
  return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
};

export function checked(value, root) {
  if (typeof value !== 'string' || !value || value.includes('\0') || value.split(/[\\/]/).includes('..')) fail('unsafe_path');
  const expanded = value === '~' ? os.homedir() : value.startsWith('~/') || value.startsWith('~\\') ? path.join(os.homedir(), value.slice(2)) : value;
  const target = path.resolve(expanded);
  for (let part = target; ; part = path.dirname(part)) {
    try {
      const info = fs.lstatSync(part);
      if (info.isSymbolicLink()) fail('linked_path'); // includes Windows junctions
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (part === path.dirname(part)) break;
  }
  if (root && !within(root, target)) fail('path_outside_project');
  return target;
}

export function projectRoot(value = '.') {
  const target = checked(value);
  if (!fs.statSync(target).isDirectory()) fail('invalid_project_root');
  return fs.realpathSync.native(target);
}

export function readBytes(value, limit = MAX_FILE, { privateFile = false } = {}) {
  const target = checked(value);
  let fd;
  try {
    fd = fs.openSync(target, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    const info = fs.fstatSync(fd);
    if (!info.isFile() || info.size > limit) fail('invalid_regular_file');
    if (privateFile) requirePrivateMode(info);
    const buffer = Buffer.alloc(limit + 1);
    let count = 0;
    while (count < buffer.length) {
      const size = fs.readSync(fd, buffer, count, buffer.length - count, null);
      if (!size) break;
      count += size;
    }
    if (count > limit) fail('file_too_large');
    return buffer.subarray(0, count);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  } finally { if (fd !== undefined) fs.closeSync(fd); }
}

export function text(bytes) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/, ''); }
  catch { fail('invalid_utf8'); }
}

function requirePrivateMode(info) {
  if (process.platform !== 'win32' && (info.mode & 0o077)) fail('key_file_too_open');
}

export function privateKey(value, root) {
  const target = checked(value);
  if (root && within(root, target)) fail('key_must_be_outside_project');
  const info = fs.statSync(target);
  if (!info.isFile() || info.size < 1 || info.size > 8192) fail('invalid_key_file');
  requirePrivateMode(info);
  return target;
}

export function readKey(value) {
  const bytes = readBytes(value, 8192, { privateFile: true });
  if (!bytes) fail('invalid_key_file');
  const key = text(bytes).trim();
  if (!/^[\x21-\x7e]{16,4096}$/.test(key)) fail('invalid_key_file');
  return key;
}

const SYNC_NAMES = new Set(['my drive', 'mi unidad', 'shared drives', 'unidades compartidas',
  'icloud drive', 'iclouddrive', 'mobile documents']);
const SYNC_PREFIXES = ['onedrive', 'dropbox', 'googledrive', 'google drive'];

function realLocation(filename) {
  try { return fs.realpathSync.native(filename); }
  catch { return filename; }
}

function* syncLocations() {
  for (const name of ['OneDrive', 'OneDriveCommercial', 'OneDriveConsumer']) {
    if (process.env[name]) yield process.env[name];
  }
  if (process.platform !== 'win32') return;
  for (const name of ['LOCALAPPDATA', 'APPDATA']) {
    if (!process.env[name]) continue;
    try {
      const file = path.win32.join(process.env[name], 'Dropbox', 'info.json');
      const accounts = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
      for (const account of Object.values(accounts ?? {})) {
        if (typeof account?.path === 'string') yield account.path;
      }
    } catch { /* Dropbox may be absent or its config unreadable. */ }
  }
}

function synchronizedKey(filename) {
  const pathStyle = process.platform === 'win32' ? path.win32 : path.posix;
  const resolved = realLocation(filename);
  const parts = pathStyle.normalize(resolved).toLowerCase().split(pathStyle.sep);
  if (parts.some((part, index) => SYNC_NAMES.has(part) || SYNC_PREFIXES.some(prefix => part.startsWith(prefix)) ||
      (part === 'library' && parts[index + 1] === 'cloudstorage'))) return true;
  for (const root of syncLocations()) {
    if (!pathStyle.isAbsolute(root)) continue;
    // Keep the configured spelling too, in case the account directory has moved.
    if ([root, realLocation(root)].some(folder => [filename, resolved].some(candidate => {
      const relative = pathStyle.relative(folder.toLowerCase(), candidate.toLowerCase());
      return relative !== '..' && !relative.startsWith('..' + pathStyle.sep) && !pathStyle.isAbsolute(relative);
    }))) return true;
  }
  return false;
}
// T-100 S2-3: the DACL is read as SDDL (`icacls /save`), whose account field is a SID or its SDDL alias in every language of Windows; the listing of icacls prints
// localized names instead.
// Everyone, Authenticated Users, BUILTIN\Users, Anonymous, BUILTIN\Guests, Interactive, Network, All Application Packages (and the restricted ones), the local-account
// groups, This Organization and the Domain Users, Guests and Computers of any domain, by alias and by SID (fix3 of T-100 added the later ones).
const SHARED_SIDS = new Set(['WD', 'S-1-1-0', 'AU', 'S-1-5-11', 'BU', 'S-1-5-32-545', 'AN', 'S-1-5-7', 'BG', 'S-1-5-32-546', 'DU',
  'IU', 'S-1-5-4', 'NU', 'S-1-5-2', 'AC', 'S-1-15-2-1', 'S-1-15-2-2', 'S-1-5-113', 'S-1-5-114', 'S-1-5-15', 'DG', 'DC',
  // fix4 of T-100: LOCAL, the remote interactive logon and the Pre-Windows 2000 compatible access group
  'S-1-2-0', 'S-1-5-14', 'RU', 'S-1-5-32-554']);
const DOMAIN_USERS = /^S-1-5-21-\d+-\d+-\d+-(513|514|515)$/;
const OWNER_RIGHTS = new Set(['OW', 'S-1-3-4']);
const broadSid = sid => SHARED_SIDS.has(sid.toUpperCase()) || DOMAIN_USERS.test(sid.toUpperCase());
const RIGHTS = {
  FA: 0x1f01ff, FR: 0x120089, FW: 0x120116, FX: 0x1200a0, GA: 0x10000000, GX: 0x20000000, GW: 0x40000000, GR: 0x80000000,
  RC: 0x20000, SD: 0x10000, WD: 0x40000, WO: 0x80000, CC: 0x1, DC: 0x2, LC: 0x4, SW: 0x8, RP: 0x10, WP: 0x20, DT: 0x40, LO: 0x80, CR: 0x100,
};
// Read, write or append data, execute, change the ACL or the owner, or any generic right; not SYNCHRONIZE, READ_CONTROL or attributes alone.
const FILE_ACCESS = 0x1 | 0x2 | 0x4 | 0x20 | 0x40000 | 0x80000 | 0xf0000000;

function accessMask(rights) {
  if (/^0x[0-9a-f]+$/i.test(rights)) return Number.parseInt(rights, 16);
  if (!/^(?:[a-z]{2})+$/i.test(rights)) return FILE_ACCESS;  // a field that cannot be read counts as access
  let mask = 0;
  for (const code of rights.toUpperCase().match(/../g)) mask |= RIGHTS[code] ?? FILE_ACCESS;  // an unknown right counts as access
  return mask;
}

// The owner and the DACL of an SDDL. The DACL is null when the SDDL has none or it is null (NO_ACCESS_CONTROL: everyone has every right), and undefined when the SDDL
// cannot be read (fix2 of T-100: both warn, it fails closed). Otherwise its entries, each the list of its fields; a conditional entry (XA, ZA) has a seventh field, in
// parentheses of its own.
function daclOf(sddl) {
  const text = sddl.trim();
  let at = 0, dacl = null, owner = '';
  while (at < text.length) {
    const part = /^([OGDS]):/i.exec(text.slice(at));
    if (!part) return { dacl: undefined, owner };
    at += 2;
    if ('OG'.includes(part[1].toUpperCase())) {
      const sid = /^(?:S-\d+(?:-\d+)+|[A-Z]{2})/i.exec(text.slice(at));  // a SID, or its alias of two letters
      if (!sid) return { dacl: undefined, owner };
      at += sid[0].length;
      if (part[1].toUpperCase() === 'O') owner = sid[0];
      continue;
    }
    const flags = /^(?:NO_ACCESS_CONTROL|AI|AR|P)*/i.exec(text.slice(at))[0];
    at += flags.length;
    const entries = [];
    while (text[at] === '(') {
      let depth = 0, end = at;
      do {
        if (text[end] === '(') depth += 1;
        else if (text[end] === ')') depth -= 1;
        end += 1;
      } while (depth > 0 && end < text.length);
      if (depth !== 0) return { dacl: undefined, owner };
      const fields = text.slice(at + 1, end - 1).split(';').map(field => field.trim());  // the account is the sixth: a condition after it does not move it
      if (fields.length < 6) return { dacl: undefined, owner };
      entries.push(fields);
      at = end;
    }
    if (part[1].toUpperCase() === 'D') dacl = /NO_ACCESS_CONTROL/i.test(flags) ? null : entries;
  }
  return { dacl, owner };
}

// fix3 of T-100: the owner of a file has READ_CONTROL and WRITE_DAC implicitly, unless the DACL has an entry for Owner Rights (OW), and WRITE_DAC is the right to give
// anyone anything. So a broad owner counts as broad access, and an entry for OW then speaks for the owner: only what it allows counts.
// fix4 of T-100: `icacls /save` writes the DACL only, so the owner is passed apart (the SDDL of Get-Acl has it); an OW entry that only the children inherit (IO) does not
// restrict the file itself.
const inheritOnly = flags => (flags.toUpperCase().match(/../g) ?? []).includes('IO');
function sharedAccess(sddl, ownerSid = '') {
  const { dacl, owner: own } = daclOf(sddl);
  if (!dacl) return true;
  const owner = ownerSid || own;
  const broadOwner = owner !== '' && broadSid(owner);
  if (broadOwner && !dacl.some(fields => OWNER_RIGHTS.has(fields[5].toUpperCase()) && !inheritOnly(fields[1]))) return true;
  return dacl.some(([type, flags, rights, , , sid]) =>
    ['A', 'OA', 'XA', 'ZA'].includes(type.toUpperCase()) && !inheritOnly(flags) &&
    (broadSid(sid) || broadOwner && OWNER_RIGHTS.has(sid.toUpperCase())) && (accessMask(rights) & FILE_ACCESS) !== 0);
}

// fix4 of T-100: the owner, as the SID or alias that Get-Acl writes in the `O:` of its SDDL. The path goes in the environment, so nothing needs quoting and no shell runs.
// Throws when it cannot be read (the caller warns `key_file_acl_unknown`).
function ownerOf(filename) {
  const powershell = path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const sddl = childProcess.execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', '(Get-Acl -LiteralPath $env:KAIROS_KEY_FILE).Sddl'], {
    stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, timeout: 10000, encoding: 'utf8', env: { ...process.env, KAIROS_KEY_FILE: filename },
  });
  const owner = /^\s*O:(S-\d+(?:-\d+)+|[A-Z]{2})/i.exec(String(sddl));
  if (!owner) throw new Error('owner unreadable');
  return owner[1];
}

export function keyFileWarnings(filename) {
  const warnings = synchronizedKey(filename) ? ['key_file_synced'] : [];
  if (process.platform !== 'win32') return warnings;
  let folder;
  try {
    // icacls by its absolute path; it writes the name of the file and then its SDDL, in UTF-16, to a file of a private temporary folder.
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'kairos-acl-'));
    const saved = path.join(folder, 'acl');
    const icacls = path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'icacls.exe');
    childProcess.execFileSync(icacls, [filename, '/save', saved, '/q'], {
      stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true, timeout: 2500,
    });
    const dacl = fs.readFileSync(saved, 'utf16le').split(/\r?\n/).slice(1).join('\n');
    // The owner is only asked (PowerShell takes about 2 s to start) when the DACL alone has not warned already.
    if (sharedAccess(dacl) || sharedAccess(dacl, ownerOf(filename))) warnings.push('key_file_acl_open');
  } catch {
    // The synchronized-folder check also works without icacls, but the ACL stays unchecked: say so (fix3 of T-100) instead of staying silent.
    warnings.push('key_file_acl_unknown');
  } finally {
    if (folder) fs.rmSync(folder, { recursive: true, force: true });
  }
  return warnings;
}

export function atomicWrite(value, content) {
  const target = checked(value);
  checked(path.dirname(target));
  fs.mkdirSync(path.dirname(target), { recursive: true, mode: process.platform === 'win32' ? 0o777 : 0o700 });
  checked(target);
  const temporary = path.join(path.dirname(target), '.kairos-' + randomUUID());
  let fd;
  try {
    fd = fs.openSync(temporary, 'wx', 0o600);
    fs.writeFileSync(fd, content);
    fs.fsyncSync(fd);
    fs.closeSync(fd); fd = undefined;
    checked(target);
    fs.renameSync(temporary, target);
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    try { fs.unlinkSync(temporary); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}

export function withLock(root, operation, { unlock = false } = {}) {
  const directory = checked(path.join(root, '.kairos'), root);
  fs.mkdirSync(directory, { recursive: true, mode: process.platform === 'win32' ? 0o777 : 0o700 });
  const target = checked(path.join(directory, 'install.lock'), root);
  if (unlock) {
    const old = readBytes(target, 8192);
    if (old) {
      let record;
      try { record = JSON.parse(text(old)); } catch { fail('invalid_installation_lock'); }
      if (!Number.isSafeInteger(record.pid) || record.pid < 1 || typeof record.nonce !== 'string') fail('invalid_installation_lock');
      let alive = true;
      try { process.kill(record.pid, 0); } catch (error) { if (error.code === 'ESRCH') alive = false; }
      if (alive) fail('installation_busy');
      if (!sameBytes(readBytes(target, 8192), old)) fail('installation_lock_changed');
      fs.unlinkSync(target); // explicit stale-lock recovery; never an active owner's lock
    }
  }
  const own = jsonBytes({ pid: process.pid, nonce: randomUUID() });
  let fd;
  try { fd = fs.openSync(target, 'wx', 0o600); }
  catch (error) { if (error.code === 'EEXIST') fail('installation_busy'); throw error; }
  try {
    fs.writeFileSync(fd, own); fs.fsyncSync(fd);
    return operation();
  } finally {
    fs.closeSync(fd);
    if (sameBytes(readBytes(target, 8192), own)) fs.unlinkSync(target);
  }
}
