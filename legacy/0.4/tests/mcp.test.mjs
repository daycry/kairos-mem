import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { setImmediate as flush } from 'node:timers/promises';
import path from 'node:path';
import { keyFileWarnings } from '../lib/files.mjs';
import { randomUUID } from 'node:crypto';
import childProcess from 'node:child_process';
import { Readable, Writable } from 'node:stream';
import { MCPTransport, bridge, MAX_REQUEST, MAX_RESPONSE } from '../lib/mcp.mjs';
import { KairosError } from '../lib/errors.mjs';
import { applyInstall, planInstall, loadInstallation } from '../lib/install.mjs';
import { VERSION } from '../lib/config.mjs';
import { credentialFile, lifecycleConfig } from '../lib/lifecycle-config.mjs';
import { doctor, REQUIRED_TOOLS } from '../lib/mcp.mjs';

function fixture(t) {
  const temp=fs.realpathSync.native(os.tmpdir()),root=path.join(temp,'kairos-mcp-test-'+randomUUID());fs.mkdirSync(root);
  const key=path.join(root,'private.key'),secret='synthetic-kairos-credential-for-fixtures';fs.writeFileSync(key,secret,{mode:0o600});
  t.after(()=>{assert.equal(path.dirname(root),temp);assert.ok(path.basename(root).startsWith('kairos-mcp-test-'));assert.equal(fs.lstatSync(root).isSymbolicLink(),false);fs.rmSync(root,{recursive:true,force:true});});
  return{key,secret};
}
function sink(){let content='';return{value:new Writable({write(chunk,enc,done){content+=chunk.toString();done();}}),get content(){return content;}};}
const message=(id=1,method='tools/list')=>({jsonrpc:'2.0',id,method,params:{}});
const reply=(id,result={})=>new Response(JSON.stringify({jsonrpc:'2.0',id,result}),{headers:{'content-type':'application/json'}});

const limitMessages = JSON.parse(fs.readFileSync(new URL('../../../vendor/kairos/limit-messages.json', import.meta.url), 'utf8'));
const fixedLimit = (code, seconds) => limitMessages[code].replace('{seconds}', seconds);

test('MCP tool limits preserve the exact code and a bounded delay in seconds', async t => {
  const { key } = fixture(t);
  let text;
  const transport = new MCPTransport('http://localhost:5173', key, {
    fetcher: async () => reply(1, { isError: true, content: [{ type: 'text', text }] }),
  });
  assert.deepEqual(Object.keys(limitMessages).sort(), ['quota_exceeded', 'rate_limited', 'too_many_streams']);
  for (const code of Object.keys(limitMessages)) {
    for (const prefix of ['', 'Error executing tool remember: ']) {
      for (const [raw, seconds] of [['17', 17], ['0', 1], ['-2', 1], ['bogus', 1], ['86400', 86400], ['9'.repeat(400), 86401]]) {
        text = prefix + fixedLimit(code, raw);
        await assert.rejects(transport.call(1, 'tools/call', { name: 'remember' }), {
          name: 'KairosError', code, retryAfter: seconds,
        });
      }
    }
  }
});

test('MCP tool error containing a limit message still rejects as an ordinary tool error', async t => {
  const { key } = fixture(t);
  const fixed = fixedLimit('rate_limited', 17);
  for (const text of [`Error executing tool remember: quoted "${fixed}"`, fixed + '\n',
    fixed + ' trailing text', 'Error executing tool search: ' + fixed, fixedLimit('quota_exceeded', 17).replace('[code=quota_exceeded', '[code=rate_limited')]) {
    const transport = new MCPTransport('http://localhost:5173', key, {
      fetcher: async () => reply(1, { isError: true, content: [{ type: 'text', text }] }),
    });
    await assert.rejects(transport.call(1, 'tools/call', { name: 'remember' }), { code: 'mcp_tool_rejected' });
  }
});

test('MCP HTTP 429 uses Retry-After and a known code, with a fallback for proxy responses', async t => {
  const { key } = fixture(t);
  for (const [raw, seconds, code, expectedCode = code ?? 'rate_limited'] of [['17', 17, 'quota_exceeded'], ['4', 4, 'too_many_streams'],
    ['0', 1], ['-1', 1], ['n/a', 1], ['999999', 86401], [undefined, 1],
    ['23', 23, 'capture_not_authorized', 'rate_limited']]) {
    const transport = new MCPTransport('http://localhost:5173', key, {
      fetcher: async () => new Response(code ? JSON.stringify({ error: { code, retry_after: 123 } }) : null,
        { status: 429, headers: raw === undefined ? {} : { 'Retry-After': raw } }),
    });
    await assert.rejects(transport.call(1, 'tools/call', { name: 'remember' }), {
      name: 'KairosError', code: expectedCode, retryAfter: seconds,
    });
  }
});

function platform(t, value) {
  const original = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { ...original, value });
  t.after(() => Object.defineProperty(process, 'platform', original));
}

function clearSyncEnvironment(t) {
  const keys = () => Object.keys(process.env).filter(name => /^(?:OneDrive.*|LOCALAPPDATA|APPDATA)$/i.test(name));
  const original = Object.fromEntries(keys().map(name => [name, process.env[name]]));
  for (const name of keys()) delete process.env[name];
  t.after(() => {
    for (const name of keys()) delete process.env[name];
    Object.assign(process.env, original);
  });
}

function windowsDoctor(t, keyFile, location = () => 'X:\\local-fixture\\private.key') {
  clearSyncEnvironment(t);
  platform(t, 'win32');
  const realpath = fs.realpathSync.native;
  t.mock.method(fs.realpathSync, 'native', name => name === keyFile ? location() : realpath(name));
}

test('POSIX key modes 0644 and 0640 refuse before sending and 0600 works', async t => {
  const { key, secret } = fixture(t);
  platform(t, 'linux');
  let mode = 0o644;
  const fstat = fs.fstatSync;
  t.mock.method(fs, 'fstatSync', (...args) => {
    const info = fstat(...args);
    info.mode = (info.mode & ~0o777) | mode;
    return info;
  });
  const fetcher = t.mock.fn(async (_url, options) => {
    assert.equal(options.headers.Authorization, 'Bearer ' + secret);
    return reply(1);
  });
  const transport = new MCPTransport('http://127.0.0.1:5173', key, { fetcher });
  for (const unsafe of [0o644, 0o640]) {
    mode = unsafe;
    await assert.rejects(transport.request(message()), { message: 'key_file_too_open' });
    assert.equal(fetcher.mock.callCount(), 0);
  }
  mode = 0o600;
  assert.equal((await transport.request(message())).id, 1);
  assert.equal(fetcher.mock.callCount(), 1);
});

test('HTTP bridge preserves IDs, bearer auth, the fixed MCP endpoint and session/protocol headers',async t=>{
  const f=fixture(t),calls=[];
  const transport=new MCPTransport('http://127.0.0.1:5173',f.key,{fetcher:async(url,options)=>{
    calls.push({url,...options});const request=JSON.parse(options.body);
    return request.method==='initialize'?new Response(JSON.stringify({jsonrpc:'2.0',id:request.id,result:{protocolVersion:'2025-03-26',serverInfo:{name:'fixture'}}}),{headers:{'content-type':'application/json','mcp-session-id':'synthetic-session'}}):reply(request.id,{tools:[]});
  }});
  const initialized=await transport.request(message('init','initialize'));assert.equal(initialized.id,'init');
  const result=await transport.request(message(42));assert.equal(result.id,42);
  assert.equal(calls[0].url,'http://127.0.0.1:5173/mcp/');assert.equal(calls[0].headers.Authorization,'Bearer '+f.secret);
  assert.equal(calls[0].redirect,'manual');assert.equal(calls[1].headers['Mcp-Session-Id'],'synthetic-session');assert.equal(calls[1].headers['MCP-Protocol-Version'],'2025-03-26');
});

test('HTTP notifications remain notifications, without a fabricated request ID or response',async t=>{
  const f=fixture(t);let captured;
  const transport=new MCPTransport('http://localhost:5173',f.key,{fetcher:async(url,options)=>{captured=JSON.parse(options.body);return new Response(null,{status:202});}});
  const result=await transport.request({jsonrpc:'2.0',method:'notifications/initialized'});
  assert.equal(result,null);assert.equal(Object.hasOwn(captured,'id'),false);
});

test('HTTP SSE replies decode multiline data and enforce the exact original ID',async t=>{
  const f=fixture(t);
  const data='event: message\r\ndata: {"jsonrpc":"2.0",\r\ndata: "id":"request", "result":{"tools":[]}}\r\n\r\n';
  const transport=new MCPTransport('http://127.0.0.1:5173',f.key,{fetcher:async()=>new Response(data,{headers:{'content-type':'text/event-stream'}})});
  assert.deepEqual((await transport.request(message('request'))).result,{tools:[]});
  await assert.rejects(transport.request(message('different')),/mcp_response_id_mismatch/);
});

test('redirects and HTTP errors never follow another origin or expose error bodies',async t=>{
  const f=fixture(t);
  for(const status of[302,401,403,500]){
    let calls=0;
    const transport=new MCPTransport('http://localhost:5173',f.key,{fetcher:async()=>{calls++;return new Response('HIDDEN '+f.secret,{status,headers:{location:'https://foreign.example'}});}});
    await assert.rejects(transport.request(message()),error=>error instanceof KairosError&&!error.message.includes(f.secret));assert.equal(calls,1);
  }
});

test('request, response and timeout budgets are bounded and diagnostics are sanitized',async t=>{
  const f=fixture(t);let calls=0;
  const transport=new MCPTransport('http://localhost:5173',f.key,{timeout:15,fetcher:async(url,{signal})=>{calls++;return new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(Error(f.secret)),{once:true}));}});
  await assert.rejects(transport.request({...message(),params:{text:'x'.repeat(MAX_REQUEST)}}),/mcp_request_too_large/);assert.equal(calls,0);
  await assert.rejects(transport.request(message()),/mcp_timeout/);assert.equal(calls,1);
  const huge=new MCPTransport('http://localhost:5173',f.key,{fetcher:async()=>new Response('x'.repeat(MAX_RESPONSE+1))});
  await assert.rejects(huge.request(message()),/mcp_response_too_large/);
});

test('stdio carries JSON-RPC only, preserves concurrent IDs, and emits nothing for notifications',async()=>{
  const out=sink(),err=sink(),calls=[];
  const transport={async request(m){calls.push(m);if(!Object.hasOwn(m,'id'))return null;await new Promise(r=>setTimeout(r,m.id===1?10:0));return{jsonrpc:'2.0',id:m.id,result:{tools:[]}};}};
  const input=Readable.from([JSON.stringify(message(1))+'\n'+JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})+'\n'+JSON.stringify(message(2))+'\n']);
  await bridge({input,output:out.value,errors:err.value,transport});
  const packets=out.content.trim().split('\n').map(line=>JSON.parse(line));assert.deepEqual(packets.map(p=>p.id).sort(),[1,2]);assert.equal(calls.length,3);assert.equal(err.content,'');
});

test('stdio invalid JSON, invalid request and overlong lines recover at the next delimiter',async()=>{
  const out=sink(),err=sink();
  const transport={async request(m){return{jsonrpc:'2.0',id:m.id,result:{ok:true}};}};
  const input=Readable.from(['not-json\n','[]\n',Buffer.alloc(MAX_REQUEST+1,120),'\n',JSON.stringify(message('ok'))+'\n']);
  await bridge({input,output:out.value,errors:err.value,transport});
  const packets=out.content.trim().split('\n').map(JSON.parse);assert.deepEqual(packets.slice(0,3).map(p=>p.id),[null,null,null]);assert.equal(packets[3].id,'ok');assert.ok(packets[0].error);assert.equal(err.content,'kairos: mcp_request_too_large\n');
});

test('stdio never echoes transport exceptions, key material or raw HTTP bodies',async()=>{
  const secret='synthetic-private-credential-never-logged',out=sink(),err=sink();
  const transport={async request(){throw Error('Raw HTTP body Authorization: Bearer '+secret);}};
  await bridge({input:Readable.from([JSON.stringify(message(7))+'\n']),output:out.value,errors:err.value,transport});
  assert.equal(out.content.includes(secret),false);assert.equal(err.content.includes(secret),false);assert.equal(JSON.parse(out.content).id,7);assert.equal(err.content,'kairos: operation_failed\n');
});

test('stdio cancellation preserves notification semantics and cancels the matching call',async()=>{
  const out=sink(),err=sink();
  const transport={async request(m,{signal}){if(m.method==='notifications/cancelled')return null;return new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(new KairosError('mcp_request_cancelled')),{once:true}));}};
  const input=Readable.from([JSON.stringify(message('pending'))+'\n'+JSON.stringify({jsonrpc:'2.0',method:'notifications/cancelled',params:{requestId:'pending'}})+'\n']);
  await bridge({input,output:out.value,errors:err.value,transport});
  const packet=JSON.parse(out.content);assert.equal(packet.id,'pending');assert.equal(packet.error.code,-32800);assert.equal(out.content.trim().split('\n').length,1);
});

// T-21 (CA-08, DC-7): `kairos doctor` keeps what `/v1/auth/me` says of the key (credential.json, without the key), warns under 14 days and tells an expired key from an invalid
// one. An installation in a temporary directory, a simulated server (the injected fetch) and an injected clock: nothing leaves the machine and the real profile is never read.
const DAY_MS = 86400000, NOW = Date.parse('2026-11-27T10:00:00Z');
function installed(t, secret = 'mp_synthetic-credential-for-doctor-tests', capture = 'off') {
  const parent = fs.realpathSync.native(os.tmpdir()), base = path.join(parent, 'kairos-doctor-key-test-' + randomUUID()); fs.mkdirSync(base);
  const root = path.join(base, 'project'); fs.mkdirSync(root);
  const keyFile = path.join(base, 'private.key'); fs.writeFileSync(keyFile, secret, { mode: 0o600 });
  t.after(() => { assert.equal(path.dirname(base), parent); assert.ok(path.basename(base).startsWith('kairos-doctor-key-test-')); fs.rmSync(base, { recursive: true, force: true }); });
  applyInstall(planInstall({ root, keyFile, project: 'alpha', url: 'http://127.0.0.1:5173', clients: ['claude'], openCodeVersion: 2,
    automation: { capture, context: 'off', state_directory: path.join(base, 'private-state') } }));
  const { data } = loadInstallation(root), file = credentialFile(root, data);
  fs.mkdirSync(path.dirname(file), { recursive: true });  // the tests write records of their own there
  return { root, base, keyFile, secret, file };
}

test('doctor finishes within one second when the dispatcher accepts IPC but hangs', async t => {
  const f = installed(t, undefined, 'summary');
  t.mock.method(childProcess, 'execFileSync', () => '');
  const { root, data } = loadInstallation(f.root);
  const config = lifecycleConfig(root, data);
  fs.mkdirSync(config.directory, { recursive: true });
  fs.writeFileSync(path.join(config.directory, 'endpoint.json'), JSON.stringify({
    schema: 2, version: VERSION, pid: process.pid, port: 5173, binding: config.binding, nonce: '0'.repeat(64),
  }));
  const submitted = Promise.withResolvers();
  const request = new EventEmitter();
  request.end = () => submitted.resolve();
  request.destroy = () => {
    request.emit('error', new Error('test dispatcher timed out'));
    request.emit('close');
  };
  const ipc = t.mock.method(http, 'request', () => request);
  t.mock.timers.enable({ apis: ['setTimeout'] });

  const diagnosis = doctor(f.root);
  await Promise.race([submitted.promise, diagnosis.then(() => assert.fail('doctor skipped dispatcher IPC'))]);
  assert.equal(ipc.mock.calls[0].arguments[0].path, '/status');
  t.mock.timers.tick(999);
  const result = await Promise.race([diagnosis, flush()]);
  assert.ok(result, 'doctor waited at least one second for a hung dispatcher');
  assert.equal(result.dispatcher, 'compatible');
});

// T-100 S2-3: the ACL is read as SDDL (`icacls /save`), whose account field is a SID or its SDDL alias in every language of Windows. The listing of icacls (names in
// the language of the system, here German) is never what decides.
// What the tools really write (fix4 of T-100): `icacls /save` writes the name of the file and its DACL, WITHOUT owner or group; the owner comes from Get-Acl of Windows
// PowerShell, whose SDDL has `O:` and `G:`. The fixtures keep both shapes apart so that no test gives `icacls` an owner it never writes.
const POWERSHELL = /\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/i;
const FIXTURE_OWNER = 'S-1-5-21-1-2-3-1001';
function fakeTools(keyFile, dacl, owner = FIXTURE_OWNER) {
  return (command, args, options = {}) => {
    if (POWERSHELL.test(command)) {
      assert.deepEqual(args.slice(0, 3), ['-NoProfile', '-NonInteractive', '-Command']);
      assert.ok(keyFile === undefined || options.env.KAIROS_KEY_FILE === keyFile, 'the path travels in the environment: no quoting, no shell');
      assert.equal(options.shell, undefined);
      const value = typeof owner === 'function' ? owner() : owner;
      if (value instanceof Error) throw value;
      return value === null ? '' : `O:${value}G:SYD:AI(A;;FA;;;SY)\r\n`;
    }
    assert.match(command, /\\System32\\icacls\.exe$/i, 'an absolute path, never a lookup through the current directory');
    assert.ok(keyFile === undefined || args[0] === keyFile);
    assert.equal(args[1], '/save');
    fs.writeFileSync(args[2], `${path.basename(keyFile ?? args[0])}\r\n${typeof dacl === 'function' ? dacl() : dacl}\r\n`, 'utf16le');
    return `${keyFile} Jeder:(I)(RX)\r\n            VORDEFINIERT\\Benutzer:(I)(RX)\r\n`;
  };
}
// icacls with an ACL that grants nothing broad, for the tests that look at something else
function closedAcl(command, args, options) {
  return fakeTools(undefined, 'D:PAI(A;;FA;;;SY)(A;;FA;;;BA)')(command, args, options);
}

function aclTool(t, keyFile, sddl, owner) {
  return t.mock.method(childProcess, 'execFileSync', fakeTools(keyFile, sddl, owner));
}

test('Windows doctor reports shared access without blocking online checks', async t => {
  const f = installed(t);
  windowsDoctor(t, f.keyFile);
  const icacls = aclTool(t, f.keyFile, 'D:AI(A;ID;0x1200a9;;;WD)(A;ID;FA;;;BA)(A;ID;FA;;;SY)');
  const result = await doctor(f.root, { online: true, transport: mcpServer, now: () => NOW });
  assert.equal(icacls.mock.callCount(), 1);
  const saved = icacls.mock.calls[0].arguments[1][2];
  assert.ok(path.basename(path.dirname(saved)).startsWith('kairos-acl-'));
  assert.equal(fs.existsSync(path.dirname(saved)), false, 'the private temporary folder of icacls is removed');
  assert.equal(result.status, 'ready');
  assert.deepEqual(result.warnings, ['key_file_acl_open']);
  assert.equal(JSON.stringify(result).includes(f.secret), false);
});

test('Windows doctor recognises the broad accounts by SID whatever the language', async t => {
  const f = installed(t);
  windowsDoctor(t, f.keyFile);
  let entry;
  const tool = aclTool(t, f.keyFile, () => `D:PAI(A;;FA;;;SY)(A;;FA;;;BA)(A;;FA;;;S-1-5-21-1-2-3-1001)${entry}`);
  const broad = ['(A;;FR;;;WD)', '(A;ID;0x1200a9;;;AU)', '(A;;FA;;;BU)', '(A;;FR;;;AN)', '(A;;0x80000000;;;S-1-1-0)', '(A;;GR;;;s-1-5-11)',
    '(A;;FW;;;S-1-5-32-545)', '(A;;0x1;;;S-1-5-7)', '(A;;WD;;;WD)',
    // fix2 of T-100: Guests and the Domain Users of any domain; the other types of an allowing entry; each right that reads, writes, appends, executes or takes the
    // file on its own; and a right this code does not know, which counts as access
    '(A;;FA;;;BG)', '(A;;FR;;;S-1-5-32-546)', '(A;;FR;;;DU)', '(A;;FR;;;S-1-5-21-1-2-3-513)', '(OA;;FA;;;WD)', '(ZA;;FA;;;WD)', '(XA;;FA;;;WD;(@User.x == "a"))',
    '(A;;CC;;;WD)', '(A;;DC;;;WD)', '(A;;LC;;;WD)', '(A;;WP;;;WD)', '(A;;WO;;;WD)', '(A;;ZZ;;;WD)', '(A;;RCX;;;WD)', '(A;;;;;WD)',
    // fix3 of T-100: Interactive, Network, the application packages, the local-account groups, This Organization and the Domain Guests and Computers
    '(A;;FA;;;IU)', '(A;;FA;;;S-1-5-4)', '(A;;FA;;;NU)', '(A;;FA;;;S-1-5-2)', '(A;;FA;;;AC)', '(A;;FA;;;S-1-15-2-1)', '(A;;FA;;;S-1-15-2-2)', '(A;;FA;;;S-1-5-113)',
    '(A;;FA;;;S-1-5-114)', '(A;;FA;;;S-1-5-15)', '(A;;FR;;;DG)', '(A;;FR;;;DC)', '(A;;FR;;;S-1-5-21-1-2-3-514)', '(A;;FR;;;S-1-5-21-1-2-3-515)',
    // fix4 of T-100: LOCAL, the remote interactive logon and the Pre-Windows 2000 compatible access group
    '(A;;FA;;;S-1-2-0)', '(A;;FA;;;S-1-5-14)', '(A;;FR;;;RU)', '(A;;FR;;;S-1-5-32-554)'];
  for (entry of broad) {
    const result = await doctor(f.root);
    assert.deepEqual(result.warnings, ['key_file_acl_open'], entry);
  }
  const narrow = ['', '(D;;FA;;;WD)', '(A;OICIIO;FA;;;WD)', '(A;;0x100000;;;WD)', '(A;;RC;;;AU)', '(A;;FA;;;S-1-5-21-1-2-3-500)', '(A;;FA;;;S-1-5-21-1-2-3-1513)',
    '(A;;FA;;;S-1-5-21-1-2-3-513-1)', '(A;;ZZ;;;BA)', 'S:AI(AU;SA;FA;;;WD)',
    '(A;;FA;;;S-1-5-21-1-2-3-516)', '(A;;FA;;;S-1-5-5-0-1)', '(A;;FA;;;S-1-15-2-3)'];
  for (entry of narrow) {
    const result = await doctor(f.root);
    assert.equal(result.status, 'configured', entry);
    assert.equal(result.warnings, undefined, entry || 'owner, system and administrators only');
  }
  assert.equal(tool.mock.calls.filter(call => /icacls/i.test(call.arguments[0])).length, broad.length + narrow.length);
});

test('Windows doctor warns of a null DACL and of an ACL it cannot read', async t => {
  // fix2 of T-100: a null DACL (NO_ACCESS_CONTROL, or no D: at all) gives every right to everyone; an SDDL that cannot be read fails closed
  const f = installed(t);
  windowsDoctor(t, f.keyFile);
  let sddl;
  const tool = aclTool(t, f.keyFile, () => sddl);
  const open = ['D:NO_ACCESS_CONTROL', 'D:PAINO_ACCESS_CONTROL', '', 'S:AI(AU;SA;FA;;;WD)', 'D:garbage', 'D:PAI(A;;FA;;;SY)garbage', 'D:PAI(A;;FA;;;SY',
    'D:PAI(A;;FA)', '(A;;FA;;;SY)', 'X:(A;;FA;;;SY)'];
  for (sddl of open) {
    const result = await doctor(f.root);
    assert.deepEqual(result.warnings, ['key_file_acl_open'], JSON.stringify(sddl));
  }
  const closed = ['D:', 'D:PAI(A;;FA;;;SY)(A;;FA;;;BA)S:AI(AU;SA;FA;;;WD)', 'O:BAG:SYD:PAI(A;;FA;;;SY)', 'D:(XA;;FA;;;BA;(@User.x == "a"))(A;;FA;;;SY)'];
  for (sddl of closed) {
    const result = await doctor(f.root);
    assert.equal(result.warnings, undefined, sddl);
  }
  assert.equal(tool.mock.calls.filter(call => /icacls/i.test(call.arguments[0])).length, open.length + closed.length);
});

test('Windows doctor treats a broad owner without a restrictive Owner Rights entry as broad access', async t => {
  // C5 of fix3 and fix4 of T-100: the owner has WRITE_DAC implicitly, so a broad owner can give anyone anything; an entry for OW takes that implicit right away.
  // The DACL is what `icacls /save` writes (no `O:`); the owner is what Get-Acl writes.
  const f = installed(t);
  windowsDoctor(t, f.keyFile);
  let dacl, owner;
  const tool = aclTool(t, f.keyFile, () => dacl, () => owner);
  const open = [['BU', 'D:PAI(A;;FA;;;SY)(A;;FA;;;BA)'], ['WD', 'D:PAI(A;;FA;;;SY)'], ['DU', 'D:PAI(A;;FA;;;SY)'], ['S-1-5-11', 'D:PAI(A;;FA;;;SY)'],
    ['S-1-5-21-1-2-3-513', 'D:PAI(A;;FA;;;SY)'], ['AU', 'D:PAI(A;;FA;;;SY)(D;;FA;;;OW)(A;;FA;;;OW)'], ['BU', 'D:PAI(A;;FA;;;SY)(A;;FA;;;OW)'],
    ['BU', 'D:PAI(A;;FR;;;S-1-3-4)'], ['BU', 'D:PAI(A;;FA;;;SY)(A;;RC;;;OW)(A;;FA;;;OW)'],
    // an entry of Owner Rights that only the children inherit does not restrict this file
    ['BU', 'D:PAI(A;;FA;;;SY)(A;OICIIO;RC;;;OW)'], ['BU', 'D:PAI(A;;FA;;;SY)(D;OICIIO;FA;;;OW)'],
    ['S-1-2-0', 'D:PAI(A;;FA;;;SY)'], ['RU', 'D:PAI(A;;FA;;;SY)']];
  for ([owner, dacl] of open) {
    const result = await doctor(f.root);
    assert.deepEqual(result.warnings, ['key_file_acl_open'], owner + ' ' + dacl);
  }
  const closed = [['BA', 'D:PAI(A;;FA;;;SY)'], ['SY', 'D:PAI(A;;FA;;;SY)'], ['S-1-5-21-1-2-3-1001', 'D:PAI(A;;FA;;;SY)'], ['BU', 'D:PAI(A;;FA;;;SY)(A;;RC;;;OW)'],
    ['BU', 'D:PAI(A;;FA;;;SY)(D;;FA;;;OW)'], ['WD', 'D:PAI(A;;FA;;;SY)(A;;RC;;;S-1-3-4)'], ['BA', 'D:PAI(A;;FA;;;SY)(A;;FR;;;OW)'],
    ['S-1-12-1-2668043864-1296782172-4161543576-1783985376', 'D:AI(A;ID;FA;;;SY)']];
  for ([owner, dacl] of closed) {
    const result = await doctor(f.root);
    assert.equal(result.warnings, undefined, owner + ' ' + dacl);
  }
  assert.equal(tool.mock.callCount(), 2 * (open.length + closed.length), 'icacls and PowerShell for each: none of the DACLs is open without the owner');
});

test('Windows doctor reads the owner from the SDDL of Get-Acl and only when the DACL has not warned already', async t => {
  // fix4 of T-100: `icacls /save` has no `O:`; the real shape of both outputs is used, and the PowerShell start (about 2 s) is not paid for a DACL that is open already
  const f = installed(t);
  windowsDoctor(t, f.keyFile);
  const tool = aclTool(t, f.keyFile, 'D:AI(A;ID;0x1301bf;;;S-1-5-21-1-2-3-1001)(A;ID;FA;;;SY)(A;ID;FA;;;BA)', 'WD');
  assert.deepEqual((await doctor(f.root)).warnings, ['key_file_acl_open'], 'a broad owner that icacls never reports');
  const calls = tool.mock.calls.map(call => path.win32.basename(call.arguments[0]).toLowerCase());
  assert.deepEqual(calls, ['icacls.exe', 'powershell.exe']);
  const query = tool.mock.calls[1].arguments;
  assert.equal(query[2].encoding, 'utf8');
  assert.ok(!query[1].join(' ').includes(f.keyFile), 'the path of the key is not in the command line');
  assert.ok(query[2].timeout >= 5000);
  tool.mock.restore();
  const open = aclTool(t, f.keyFile, 'D:PAI(A;;FR;;;WD)(A;;FA;;;SY)', 'BA');
  assert.deepEqual((await doctor(f.root)).warnings, ['key_file_acl_open']);
  assert.deepEqual(open.mock.calls.map(call => path.win32.basename(call.arguments[0]).toLowerCase()), ['icacls.exe'], 'no PowerShell for an open DACL');
});

test('Windows doctor warns that the ACL is unknown when it cannot read the owner', async t => {
  // fix4 of T-100: no owner means the implicit WRITE_DAC is unchecked, so it fails closed
  const f = installed(t);
  windowsDoctor(t, f.keyFile);
  let owner;
  const bad = [Object.assign(Error('spawnSync powershell.exe ETIMEDOUT'), { code: 'ETIMEDOUT' }), Object.assign(Error('Command failed'), { status: 1 }), null];
  const tool = aclTool(t, f.keyFile, 'D:PAI(A;;FA;;;SY)', () => owner);
  for (owner of bad) {
    const result = await doctor(f.root);
    assert.deepEqual(result.warnings, ['key_file_acl_unknown'], String(owner));
    assert.equal(result.status, 'configured');
  }
  owner = 'BA';
  assert.equal((await doctor(f.root)).warnings, undefined);
  assert.equal(tool.mock.callCount(), 2 * (bad.length + 1));
});

test('Windows doctor warns that the ACL is unknown when icacls fails, times out or writes nothing', async t => {
  // C4 of fix3 of T-100: it used to say nothing
  const f = installed(t);
  windowsDoctor(t, f.keyFile);
  const failures = {
    'non-zero exit': () => { throw Object.assign(Error('Command failed'), { status: 5 }); },
    'time out': () => { throw Object.assign(Error('spawnSync icacls.exe ETIMEDOUT'), { code: 'ETIMEDOUT' }); },
    'no file written': () => '',
  };
  for (const [why, behaviour] of Object.entries(failures)) {
    const tool = t.mock.method(childProcess, 'execFileSync', behaviour);
    const result = await doctor(f.root);
    assert.deepEqual(result.warnings, ['key_file_acl_unknown'], why);
    assert.equal(result.status, 'configured', why + ': a warning, never a failure');
    assert.equal(JSON.stringify(result).includes(f.secret), false);
    tool.mock.restore();
  }
  const systemRoot = process.env.SystemRoot;  // fix4 of T-100: restored, not deleted: PowerShell does not start without it
  process.env.SystemRoot = 'Z:\\no\\such';
  try {
    const odd = t.mock.method(childProcess, 'execFileSync', command => { throw Object.assign(Error('ENOENT ' + command), { code: 'ENOENT' }); });
    assert.deepEqual((await doctor(f.root)).warnings, ['key_file_acl_unknown'], 'an odd SystemRoot');
    odd.mock.restore();
  } finally { if (systemRoot === undefined) delete process.env.SystemRoot; else process.env.SystemRoot = systemRoot; }
});

test('Windows doctor detects named and configured sync roots when the ACL command fails', async t => {
  const f = installed(t);
  let resolved = 'X:\\OneDrive - Fixture\\private.key';
  windowsDoctor(t, f.keyFile, () => resolved);
  const icacls = t.mock.method(childProcess, 'execFileSync', () => { throw Error('ACL fixture failure'); });
  for (const variable of [null, 'OneDrive', 'OneDriveCommercial']) {
    if (variable) {
      process.env[variable] = 'X:\\relocated';
      resolved = 'x:\\RELOCATED\\private.key';
    }
    const result = await doctor(f.root);
    assert.equal(result.status, 'configured');
    assert.deepEqual(result.warnings, ['key_file_synced', 'key_file_acl_unknown'], variable ?? 'named path');
    assert.equal(JSON.stringify(result).includes(f.secret), false);
    if (variable) delete process.env[variable];
  }
  assert.equal(icacls.mock.callCount(), 3);
});
test('doctor expands Windows short paths and detects synchronized locations', { timeout: 5000 }, t => {
  clearSyncEnvironment(t);
  platform(t, 'win32');
  t.mock.method(childProcess, 'execFileSync', closedAcl);
  const forms = [
    'Library/CloudStorage/Other', 'OneDrive', 'OneDrive - X', 'OneDrive-X', 'Dropbox',
    'Dropbox (X)', 'Dropbox-X', 'GoogleDrive-X', 'Google Drive-X', 'My Drive', 'Mi unidad',
    'Shared drives', 'Unidades compartidas', 'iCloud Drive', 'iCloudDrive', 'Mobile Documents',
  ];
  const original = fs.realpathSync.native;
  let resolved;
  const mocked = t.mock.method(fs.realpathSync, 'native', name => {
    if (name === 'X:/SYNCR~1/key' || name === 'X:/short/key') return resolved;
    return original(name);
  });
  const observed = [];
  try {
    for (const form of forms) {
      resolved = 'X:/' + form.toUpperCase() + '/key';
      observed.push([form, keyFileWarnings('X:/SYNCR~1/key')]);
    }
    const originalRead = fs.readFileSync;
    const read = t.mock.method(fs, 'readFileSync', (file, ...args) =>
      file === path.win32.join('X:/profile', 'Dropbox', 'info.json')
        ? JSON.stringify({ business: { path: 'X:/relocated' } }) : originalRead(file, ...args));
    try {
      for (const variable of ['OneDrive', 'OneDriveCommercial', 'OneDriveConsumer', 'LOCALAPPDATA', 'APPDATA']) {
        process.env[variable] = variable.endsWith('APPDATA') ? 'X:/profile' : 'X:/relocated';
        resolved = 'x:/RELOCATED/key';
        observed.push([variable, keyFileWarnings('X:/short/key')]);
        delete process.env[variable];
      }
    } finally { read.mock.restore(); }
  } finally { mocked.mock.restore(); }
  for (const [location, warnings] of observed) assert.deepEqual(warnings, ['key_file_synced'], location);
});

test('doctor checks the resolved spelling of a configured synchronization root', t => {
  clearSyncEnvironment(t);
  platform(t, 'win32');
  t.mock.method(childProcess, 'execFileSync', closedAcl);
  process.env.OneDrive = 'X:/account-alias';
  const realpath = fs.realpathSync.native;
  const mocked = t.mock.method(fs.realpathSync, 'native', filename => {
    if (filename === 'X:/account-alias') return 'X:/relocated';
    if (filename === 'X:/relocated/private.key') return filename;
    return realpath(filename);
  });
  const warnings = keyFileWarnings('X:/relocated/private.key');
  mocked.mock.restore();
  assert.deepEqual(warnings, ['key_file_synced']);
});

test('macOS doctor detects CloudStorage and configured sync roots', t => {
  clearSyncEnvironment(t);
  platform(t, 'darwin');
  assert.deepEqual(keyFileWarnings('/fixture/Library/CloudStorage/Other/key'), ['key_file_synced']);
  process.env.OneDriveConsumer = '/fixture/Relocated';
  assert.deepEqual(keyFileWarnings('/fixture/relocated/key'), ['key_file_synced']);
});

test('install and doctor reject an open POSIX key by error code', async t => {
  const f = installed(t);
  const originalStat = fs.statSync, originalFstat = fs.fstatSync;
  // Unit-test the POSIX branch even when this suite runs on Windows.
  platform(t, 'linux');
  let pathMode = 0o100644;
  t.mock.method(fs, 'statSync', (target, ...args) => {
    const stat = originalStat(target, ...args);
    if (target === f.keyFile) stat.mode = pathMode;
    return stat;
  });
  t.mock.method(fs, 'fstatSync', (fd, ...args) => {
    const stat = originalFstat(fd, ...args);
    stat.mode = 0o100644;
    return stat;
  });
  const denied = error => error instanceof KairosError && error.code === 'key_file_too_open';
  assert.throws(() => planInstall({ root: f.root, keyFile: f.keyFile, project: 'alpha',
    url: 'http://127.0.0.1:5173', clients: ['claude'] }), denied);
  // The key appears private at installation validation, then opens with a broader mode.
  pathMode = 0o100600;
  assert.doesNotThrow(() => loadInstallation(f.root));
  await assert.rejects(doctor(f.root), denied);
});

const mcpServer = { async request() { return null; }, async call(id, method) {
  if (method === 'tools/list') return { tools: [...REQUIRED_TOOLS].map(name => ({ name })) };
  if (method === 'tools/call') return { structuredContent: { projects: [{ id: 'alpha' }] } };
  return { serverInfo: { name: 'fixture' } };
} };
function identityServer(answer) {
  const calls = [];
  const fetcher = async (url, options) => {
    calls.push({ url, authorization: options.headers.Authorization, method: options.method, redirect: options.redirect });
    const { status, key } = answer();
    return status === 200 ? new Response(JSON.stringify({ actor: { id: 'u1', scopes: ['read'], project_ids: ['alpha'] }, csrf_token: '', key }), { headers: { 'content-type': 'application/json' } })
      : new Response(JSON.stringify({ error: { code: 'unauthorized', message: 'Authentication required' } }), { status });
  };
  return { fetcher, calls };
}
const seenKey = (secret, expires) => ({ id: 'k-1', name: 'laptop', prefix: secret.slice(0, 10), expires_at: expires === null ? null : new Date(expires).toISOString().replace('.000Z', '+00:00') });
const record = (prefix, expires, keyID = 'k-1') => JSON.stringify({ key_id: keyID, prefix, expires_at: expires === null ? null : new Date(expires).toISOString(), checked_at: new Date(NOW - DAY_MS).toISOString() });

test('doctor --online keeps the expiry of the key and warns when it expires in less than 14 days', async t => {
  const f = installed(t);
  for (const [days, warned] of [[13.9, true], [14.1, false], [null, false]]) {
    const server = identityServer(() => ({ status: 200, key: seenKey(f.secret, days === null ? null : NOW + days * DAY_MS) }));
    const result = await doctor(f.root, { online: true, transport: mcpServer, fetcher: server.fetcher, now: () => NOW });
    assert.equal(server.calls.length, 1);
    assert.deepEqual(server.calls[0], { url: 'http://127.0.0.1:5173/v1/auth/me', authorization: 'Bearer ' + f.secret, method: 'GET', redirect: 'manual' });
    assert.equal(result.key.id, 'k-1');
    assert.deepEqual(result.warnings, warned ? ['key_expires_soon'] : undefined, String(days));
    assert.equal(result.status, warned ? 'degraded' : 'ready', String(days));
    if (days === null) assert.equal(result.key.expires_at, null);
    const stored = JSON.parse(fs.readFileSync(f.file, 'utf8'));
    assert.deepEqual(Object.keys(stored).sort(), ['checked_at', 'expires_at', 'key_id', 'prefix']);
    assert.equal(stored.checked_at, new Date(NOW).toISOString());
  }
  // without network the record kept by the last check still warns, on the clock of this run
  fs.writeFileSync(f.file, record(f.secret.slice(0, 10), NOW + 20 * DAY_MS));
  assert.equal((await doctor(f.root, { now: () => NOW })).warnings, undefined);
  const later = await doctor(f.root, { now: () => NOW + 7 * DAY_MS });
  assert.deepEqual(later.warnings, ['key_expires_soon']); assert.equal(later.key.expires_in_days, 13); assert.equal(later.status, 'degraded');
  assert.deepEqual((await doctor(f.root, { now: () => NOW + 21 * DAY_MS })).warnings, ['key_expired']);
});

test('a 401 is key_expired only when the record of this key says it already expired, and key_invalid otherwise', async t => {
  const f = installed(t), refused = identityServer(() => ({ status: 401 }));
  const run = () => doctor(f.root, { online: true, transport: mcpServer, fetcher: refused.fetcher, now: () => NOW });
  await assert.rejects(run(), error => error instanceof KairosError && error.code === 'key_invalid', 'no record');
  for (const [expires, code] of [[NOW - 1000, 'key_expired'], [NOW + DAY_MS, 'key_invalid'], [null, 'key_invalid']]) {
    fs.writeFileSync(f.file, record(f.secret.slice(0, 10), expires));
    await assert.rejects(run(), error => error instanceof KairosError && error.code === code && !error.message.includes(f.secret), String(expires));
  }
  // the server answers the same 401 in every case: the record tells them apart, and a 401 writes nothing
  assert.equal(JSON.parse(fs.readFileSync(f.file, 'utf8')).expires_at, null);
});

test('another key file does not inherit the expiry of the previous key', async t => {
  const f = installed(t);
  fs.writeFileSync(f.file, record('mp_previou', NOW - 1000, 'k-old'));
  const offline = await doctor(f.root, { now: () => NOW });
  assert.equal(offline.key, undefined); assert.equal(offline.warnings, undefined);
  await assert.rejects(doctor(f.root, { online: true, transport: mcpServer, fetcher: identityServer(() => ({ status: 401 })).fetcher, now: () => NOW }),
    error => error.code === 'key_invalid', 'an expired record of ANOTHER key does not make this one expired');
  // an answer about another key (another prefix) is not kept either
  const result = await doctor(f.root, { online: true, transport: mcpServer, fetcher: identityServer(() => ({ status: 200, key: seenKey('mp_otherkey-value', NOW + DAY_MS) })).fetcher, now: () => NOW });
  assert.equal(result.key, undefined); assert.equal(JSON.parse(fs.readFileSync(f.file, 'utf8')).key_id, 'k-old');
});

test('neither the messages nor credential.json hold the key, and a server without the field or out of reach changes nothing', async t => {
  const f = installed(t);
  const result = await doctor(f.root, { online: true, transport: mcpServer, fetcher: identityServer(() => ({ status: 200, key: seenKey(f.secret, NOW + 3 * DAY_MS) })).fetcher, now: () => NOW });
  const stored = fs.readFileSync(f.file, 'utf8');
  assert.equal(stored.includes(f.secret), false); assert.equal(JSON.stringify(result).includes(f.secret), false);
  assert.equal(JSON.parse(stored).prefix, f.secret.slice(0, 10));
  if (process.platform !== 'win32') assert.equal(fs.statSync(f.file).mode & 0o777, 0o600);
  for (const answer of [() => ({ status: 200, key: undefined }), () => ({ status: 503 }), () => { throw new Error('offline ' + f.secret); }]) {
    const fetcher = async () => { const { status, key } = answer(); return new Response(JSON.stringify({ actor: {}, key }), { status }); };
    const again = await doctor(f.root, { online: true, transport: mcpServer, fetcher, now: () => NOW });
    assert.equal(again.key.id, 'k-1', 'the record of the last accepted check stays'); assert.deepEqual(again.warnings, ['key_expires_soon']);
  }
  // a transport injected without a fetch of its own (the other doctor tests) makes no request for the key
  assert.equal((await doctor(f.root, { online: true, transport: mcpServer, now: () => NOW })).network_checked, true);
});
