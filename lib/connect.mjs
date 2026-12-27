// The connection to Kairos: `fetch` for what kairos-mem needs of it, over node:http, because the `fetch` of
// Node cannot say which address it connects to. The name of the server is resolved once per connection, the
// addresses are checked, and the connection goes to those same addresses: nothing resolves it again.
// It follows no redirects: a 3xx is an answer like any other, and the credential goes to no other server.
import { lookup as systemLookup } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { BlockList, isIP } from 'node:net';
import { pipeline } from 'node:stream';
import { constants, createGunzip } from 'node:zlib';
import { ContractError } from './errors.mjs';

// Never a Kairos: link-local, where the clouds give the credentials of a machine to whoever asks, and the
// addresses that they use for it outside that range (AWS over IPv6, Alibaba, Azure, Oracle). The private
// networks are not here: a Kairos inside a company is the usual case.
const REFUSED = new BlockList();
REFUSED.addSubnet('169.254.0.0', 16, 'ipv4');
REFUSED.addSubnet('fe80::', 10, 'ipv6');
for (const address of ['100.100.100.200', '168.63.129.16', '192.0.0.192']) REFUSED.addAddress(address, 'ipv4');
REFUSED.addAddress('fd00:ec2::254', 'ipv6');
const LOOPBACK = new BlockList();
LOOPBACK.addSubnet('127.0.0.0', 8, 'ipv4');
LOOPBACK.addAddress('::1', 'ipv6');

// The IPv4 address inside an IPv6 one (mapped, compatible, NAT64 and 6to4), or the address as it is.
function plainAddress(address) {
  const bare = address.split('%')[0];  // fe80::1%eth0
  if (isIP(bare) !== 6) return bare;
  const groups = new URL(`http://[${bare}]`).hostname.slice(1, -1).split('::')
    .map(half => half ? half.split(':').map(group => parseInt(group, 16)) : []);
  const all = groups.length === 1 ? groups[0] : [...groups[0], ...Array(8 - groups[0].length - groups[1].length).fill(0), ...groups[1]];
  const ipv4 = at => [all[at] >> 8, all[at] & 255, all[at + 1] >> 8, all[at + 1] & 255].join('.');
  const zero = (from, to) => all.slice(from, to).every(group => group === 0);
  if (zero(0, 5) && all[5] === 0xffff) return ipv4(6);
  if (zero(0, 6) && all[6] !== 0) return ipv4(6);
  if (all[0] === 0x64 && all[1] === 0xff9b && zero(2, 6)) return ipv4(6);
  if (all[0] === 0x2002) return ipv4(1);
  return bare;
}
const within = (list, address) => { const plain = plainAddress(address); return list.check(plain, isIP(plain) === 6 ? 'ipv6' : 'ipv4'); };

const bareHost = url => url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
const isLocalName = host => /^(.+\.)?localhost$/.test(host);

// Why kairos-mem does not connect to `address` for this URL, or null.
function refusal(url, address) {
  const host = bareHost(url);
  if (within(REFUSED, address)) return `${host} is ${host === address ? '' : `at ${address}, `}a link-local or cloud metadata address, not a Kairos server`;
  // Without TLS nothing else says who answers. With it, the certificate does.
  if (url.protocol === 'http:' && isLocalName(host) && !within(LOOPBACK, address)) return `${host} is at ${address}, which is not this computer, and the address is http`;
  return null;
}
// `transient`: nothing left this computer, and the network or the name can change. What waits to go up stays.
const refused = reason => Object.assign(new ContractError('transient', `not connected to Kairos: ${reason}. Nothing was sent; check the address and the DNS`), { addressRefused: true });

// A name can have several addresses: the ones that are refused are left out, and the connection only gets the rest.
export function checkedLookup(url, lookup = systemLookup) {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  return (name, options, callback) => {
    if (name !== host) return lookup(name, options, callback);  // a proxy: it is the one that resolves the name of Kairos
    lookup(name, { ...options, all: true }, (error, found) => {
      if (error) return callback(error);
      const good = found.filter(({ address }) => !refusal(url, address));
      if (!good.length) return callback(found.length ? refused(refusal(url, found[0].address)) : Object.assign(new Error('no address'), { code: 'ENOTFOUND' }));
      if (options.all) callback(null, good);
      else callback(null, good[0].address, good[0].family);
    });
  };
}

// The same idle time as `fetch`: below the 5 s after which some servers close, so no write goes on a closing connection.
const proxyEnv = process.env.NODE_USE_ENV_PROXY === '1' || process.execArgv.includes('--use-env-proxy') ? process.env : undefined;
const agents = {};
const agentFor = protocol => agents[protocol] ??= new (protocol === 'https:' ? https : http).Agent({ keepAlive: true, timeout: 4000, autoSelectFamily: true, proxyEnv });

// Not Readable.toWeb: that of Node 20.12 closes the stream of an HTTP answer twice, and ends the process.
function webStream(readable) {
  readable.on('error', () => {});  // whoever reads gets it from the iterator, also if it came before reading
  const chunks = readable[Symbol.asyncIterator]();
  return new ReadableStream({
    async pull(controller) {
      const { value, done } = await chunks.next();
      if (done) controller.close(); else controller.enqueue(value);
    },
    cancel() { readable.destroy(); },
  }, { highWaterMark: 0 });
}

function toResponse(message, signal) {
  const headers = new Headers();
  for (let i = 0; i < message.rawHeaders.length; i += 2) headers.append(message.rawHeaders[i], message.rawHeaders[i + 1]);
  const { statusCode: status } = message;
  if ([204, 205, 304].includes(status) || headers.get('content-length') === '0') {
    message.resume();  // read to its end, so the connection serves the next request
    return new Response(null, { status, headers });
  }
  const stop = () => message.destroy(signal.reason);
  signal?.addEventListener('abort', stop, { once: true });
  message.once('close', () => signal?.removeEventListener('abort', stop));
  const flush = constants.Z_SYNC_FLUSH;
  const body = /^(x-)?gzip$/i.test(headers.get('content-encoding') ?? '') ? pipeline(message, createGunzip({ flush, finishFlush: flush }), () => {}) : message;
  return new Response(webStream(body), { status, headers });
}

export const fetcherWith = ({ lookup } = {}) => async (address, { method = 'GET', headers = {}, body, signal } = {}) => {
  const url = new URL(address), host = bareHost(url);
  // An address written as such is not resolved, so it is checked here.
  const reason = isIP(host) ? refusal(url, host) : null;
  if (reason) throw refused(reason);
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const request = (url.protocol === 'https:' ? https : http).request(url, { method, agent: agentFor(url.protocol), lookup: checkedLookup(url, lookup),
      headers: { 'User-Agent': 'node', 'Accept-Encoding': 'gzip', ...headers, ...(body === undefined ? {} : { 'Content-Length': Buffer.byteLength(body) }) } });
    const stop = () => request.destroy(signal.reason);
    signal?.addEventListener('abort', stop, { once: true });
    const settled = () => signal?.removeEventListener('abort', stop);
    request.on('error', error => { settled(); reject(error); });
    request.on('response', message => {
      settled();
      try { resolve(toResponse(message, signal)); } catch (error) { message.destroy(); reject(error); }
    });
    request.end(body);
  });
};
export const kairosFetch = fetcherWith();
