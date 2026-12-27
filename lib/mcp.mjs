// One MCP tools/call over Streamable HTTP: initialize, notifications/initialized, tools/call,
// all inside the consumer's deadline (--timeout-ms). The result goes out unchanged.
import { readFileSync } from 'node:fs';
import { ContractError } from './errors.mjs';
import { kairosFetch } from './net.mjs';
import { MAX_RESPONSE, httpError, networkError, readBody } from './http.mjs';
import { scrubMessage } from './secrets.mjs';
import { VERSION } from './version.mjs';

export const PROTOCOL_VERSION = '2025-06-18';
// Tools that write (vendored from Kairos; vendor/kairos/SOURCE.json). A cut after sending one of
// these is `uncertain`; for any other tool it is `transient`.
export const WRITE_TOOLS = new Set(JSON.parse(readFileSync(new URL('../vendor/kairos/mcp-write-tools.json', import.meta.url), 'utf8')));

// In-band limits: the MCP facade turns some 429s into a tool error with this fixed suffix.
const LIMIT = / \[code=(rate_limited|quota_exceeded|too_many_streams) retry_after=(\d+)\]$/;

function packetsOf(raw, contentType) {
  if (contentType.startsWith('text/event-stream')) {
    return raw.replaceAll('\r\n', '\n').split('\n\n')
      .map(event => event.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n'))
      .filter(Boolean).map(data => JSON.parse(data));
  }
  return [JSON.parse(raw)];
}

export class MCPClient {
  constructor(credential, { fetcher = kairosFetch, deadline }) {
    this.endpoint = `${credential.resource}/mcp/`;
    this.credential = credential;
    this.fetcher = fetcher;
    this.deadline = deadline;
    this.session = null;
    this.protocol = null;
    this.nextID = 1;
  }

  remaining() {
    const left = this.deadline - Date.now();
    if (left <= 0) throw new ContractError('transient', 'The deadline passed before the request could be sent');
    return left;
  }

  // `write`: a failure after this request may have left the machine is `uncertain`.
  async post(message, { write = false } = {}) {
    const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${this.credential.token}` };
    if (this.session) headers['Mcp-Session-Id'] = this.session;
    if (this.protocol) headers['MCP-Protocol-Version'] = this.protocol;
    const signal = AbortSignal.timeout(this.remaining());
    let response;
    try { response = await this.fetcher(this.endpoint, { method: 'POST', headers, body: JSON.stringify(message), redirect: 'manual', signal }); }
    catch (error) { throw networkError(error, { sent: true, write }); }
    if (response.status < 200 || response.status >= 300) throw await httpError(response, { write });
    if (!Object.hasOwn(message, 'id')) { await response.body?.cancel?.().catch(() => {}); return { response, packet: null }; }
    let raw;
    try { raw = await readBody(response, MAX_RESPONSE); }
    catch (error) {
      if (error.tooLarge) throw new ContractError(write ? 'uncertain' : 'rejected', 'The answer of Kairos is larger than 2 MiB', { httpStatus: response.status });
      throw networkError(error, { sent: true, write });
    }
    let packet;
    try { packet = packetsOf(raw, response.headers.get('content-type') || '').find(item => item?.jsonrpc === '2.0' && item.id === message.id); }
    catch { packet = undefined; }
    if (!packet || (!Object.hasOwn(packet, 'result') && !Object.hasOwn(packet, 'error'))) {
      throw write
        ? new ContractError('uncertain', 'Kairos accepted the write but its answer could not be read: reconcile with event_status before retrying', { httpStatus: response.status })
        : new ContractError('transient', 'Kairos sent an answer that could not be read', { httpStatus: response.status });
    }
    return { response, packet };
  }

  async initialize() {
    const { response, packet } = await this.post({ jsonrpc: '2.0', id: this.nextID++, method: 'initialize',
      params: { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'kairos-mem', version: VERSION } } });
    if (packet.error) throw new ContractError('rejected', 'Kairos refused to open an MCP session', { httpStatus: response.status, serverCode: rpcCode(packet.error) });
    const session = response.headers.get('mcp-session-id');
    if (session && /^[\x21-\x7e]{1,400}$/.test(session)) this.session = session;
    const version = packet.result?.protocolVersion;
    if (typeof version === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(version)) this.protocol = version;
    await this.post({ jsonrpc: '2.0', method: 'notifications/initialized' });
  }

  async callTool(name, args) {
    const write = WRITE_TOOLS.has(name);
    const { response, packet } = await this.post({ jsonrpc: '2.0', id: this.nextID++, method: 'tools/call', params: { name, arguments: args } }, { write });
    if (packet.error) {
      throw new ContractError('rejected', `Kairos refused the call to ${name}: ${sanitize(packet.error.message, this.credential.token)}`,
        { httpStatus: response.status, serverCode: rpcCode(packet.error) });
    }
    const result = packet.result;
    if (!result || typeof result !== 'object' || !Array.isArray(result.content)) {
      throw write
        ? new ContractError('uncertain', 'Kairos answered the write without a tool result: reconcile with event_status before retrying', { httpStatus: response.status })
        : new ContractError('transient', 'Kairos answered without a tool result', { httpStatus: response.status });
    }
    if (result.isError === true && result.content.length === 1 && typeof result.content[0]?.text === 'string') {
      const limit = LIMIT.exec(result.content[0].text);
      if (limit) throw new ContractError('transient', 'Rate limited by the server', { serverCode: limit[1], retryAfter: Math.min(3600, Number(limit[2])) });
    }
    return { ...result, isError: result.isError === true };
  }
}

const rpcCode = error => typeof error?.data?.code === 'string' ? error.data.code : undefined;
const sanitize = (message, token) => scrubMessage(message ?? 'error', [token], '[REDACTED]').replace(/[\r\n\t]+/g, ' ').slice(0, 300);
