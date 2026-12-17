// A simulated Kairos for the CLI tests: GET /v1/auth/me and the MCP at POST /mcp/ (initialize,
// notifications/initialized, tools/call). Each test sets how it answers; every request is recorded.
import { createServer } from 'node:http';
import { once } from 'node:events';

export const SESSION_ID = 'session-test-1';

export const AUTH_ME = {
  actor: { id: 'u1', username: 'ana@example.org', scopes: ['read', 'write'], project_ids: ['my-project'] },
  csrf_token: '',
  key: { id: 'k1', name: 'Kairos Mem', prefix: 'mpo_Test', expires_at: '2027-03-16T10:00:00Z', kind: 'oauth',
    client_name: 'Kairos Mem', project_ids: ['my-project'], scopes: ['read', 'write', 'publish', 'validate'] },
  capabilities: { actions: [], delegate: {}, delegate_keys: {},
    projects: { 'my-project': { permissions: ['read', 'write', 'publish', 'validate'] } },
    features: { version: 1, server_extraction: false, fact_predicates: 1, projects: { 'my-project': { temporal_projection: true } } } },
};

export async function startFakeKairos() {
  const requests = [];
  const state = {
    authMe: () => ({ status: 200, body: AUTH_ME }),
    // (name, args) → {result} | {status, headers, body} | {rpcError} | 'hang' | 'destroy' | {sse: result}
    tool: () => ({ result: { content: [{ type: 'text', text: '{"items": []}' }], structuredContent: { items: [] }, isError: false } }),
    initialize: () => null,
  };
  const sockets = new Set();
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString('utf8');
    let body = null;
    try { body = raw ? JSON.parse(raw) : null; } catch { body = raw; }
    const record = { method: request.method, url: request.url, headers: request.headers, body };
    requests.push(record);
    const send = (status, payload, headers = {}) => {
      response.writeHead(status, { 'Content-Type': 'application/json', ...headers });
      response.end(payload === undefined ? '' : JSON.stringify(payload));
    };
    if (request.method === 'GET' && request.url === '/v1/auth/me') {
      const answer = state.authMe(record);
      return send(answer.status, answer.body, answer.headers);
    }
    if (request.method !== 'POST' || request.url !== '/mcp/') return send(404, { error: { code: 'not_found', message: 'Not found' } });
    if (body?.method === 'initialize') {
      const override = state.initialize(record);
      if (override) return send(override.status, override.body, override.headers);
      return send(200, { jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} },
        serverInfo: { name: 'kairos-mcp', version: 'test' } } }, { 'Mcp-Session-Id': SESSION_ID });
    }
    if (body?.method === 'notifications/initialized') { response.writeHead(202); return response.end(); }
    if (body?.method === 'tools/call') {
      const answer = await state.tool(body.params.name, body.params.arguments, record);
      if (answer === 'hang') return;  // never answers: the client's deadline decides
      if (answer === 'destroy') return request.socket.destroy();
      if (answer.rpcError) return send(200, { jsonrpc: '2.0', id: body.id, error: answer.rpcError });
      if (answer.sse) {
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        return response.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: body.id, result: answer.sse })}\n\n`);
      }
      if (answer.result) return send(200, { jsonrpc: '2.0', id: body.id, result: answer.result });
      return send(answer.status, answer.body, answer.headers);
    }
    return send(400, { jsonrpc: '2.0', id: body?.id ?? null, error: { code: -32601, message: 'Method not found' } });
  });
  server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}`;
  return {
    url, requests, state,
    toolCalls: () => requests.filter(item => item.body?.method === 'tools/call'),
    reset() { requests.length = 0; },
    async close() { for (const socket of sockets) socket.destroy(); server.close(); await once(server, 'close').catch(() => {}); },
  };
}
