"""Standalone Kairos contract check. Vendor with docs/contracts/kairos-mcp.json."""
import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import time
import urllib.parse
import urllib.request
import uuid


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None  # never forward Authorization to a redirect target


def require(condition):
    if not condition:
        raise ValueError('contract mismatch')


def public_tools(tools):
    fields = ('name', 'description', 'inputSchema', 'annotations', 'outputSchema')
    by_name = {tool['name']: {k: tool[k] for k in fields if k in tool} for tool in tools}
    require(len(by_name) == len(tools))
    return list(by_name.values())


def contract():
    here = Path(__file__).resolve().parent
    for folder in (here, here / 'contracts', here / 'docs/contracts', here.parent / 'docs/contracts'):
        path = folder / 'kairos-mcp.json'
        if path.is_file():
            return json.loads(path.read_text(encoding='utf-8'))
    raise FileNotFoundError


def run(args, checks):
    def start(name):
        checks[name] = False

    start('base-url')
    url = urllib.parse.urlsplit(args.base_url)
    require(url.hostname and url.username is None and not url.query and not url.fragment)
    require(url.scheme == 'https' or (url.scheme == 'http' and url.hostname in ('localhost', '127.0.0.1', '::1')))
    checks['base-url'] = True
    start('credential-file')
    token = args.credential_file.read_text(encoding='ascii').strip()
    require(token and not any(c.isspace() for c in token))
    checks['credential-file'] = True
    opener = urllib.request.build_opener(NoRedirect)
    base = args.base_url.rstrip('/')
    project = args.project
    serial = 0

    def request(path, body=None):
        headers = {'Authorization': 'Bearer ' + token, 'Accept': 'application/json, text/event-stream'}
        if body is not None:
            headers['Content-Type'] = 'application/json'
        req = urllib.request.Request(base + path, None if body is None else json.dumps(body).encode(), headers)
        with opener.open(req, timeout=30) as response:
            return json.load(response)

    def rpc(method, params):
        nonlocal serial
        serial += 1
        reply = request('/mcp/', {'jsonrpc': '2.0', 'id': serial, 'method': method, 'params': params})
        require(reply['jsonrpc'] == '2.0' and reply['id'] == serial and 'error' not in reply)
        return reply['result']

    def call(name, **arguments):
        result = rpc('tools/call', {'name': name, 'arguments': arguments})
        require(not result.get('isError'))
        for block in result.get('content', []):
            if block['type'] == 'text':
                return json.loads(block['text'])
        data = result['structuredContent']
        return json.loads(data['result']) if isinstance(data.get('result'), str) else data

    start('/v1/auth/me')
    me = request('/v1/auth/me')
    require(me['actor']['id'] and me['key']['project_ids'] == [project] and sorted(me['key']['scopes']) == ['read', 'write'])
    checks['/v1/auth/me'] = True
    start('capabilities')
    caps = me['capabilities']
    require(caps['features']['observation_state'] is True and list(caps['projects']) == [project]
            and sorted(caps['projects'][project]['permissions']) == ['read', 'write'])
    checks['capabilities'] = True

    start('initialize')
    info = rpc('initialize', {'protocolVersion': '2025-03-26', 'capabilities': {},
                              'clientInfo': {'name': 'kairos-it', 'version': '1'}})
    require('tools' in info['capabilities'])
    checks['initialize'] = True
    start('tools/list')
    require(public_tools(rpc('tools/list', {})['tools']) == public_tools(contract()['tools']))
    checks['tools/list'] = True

    start('remember')
    item, event = str(uuid.uuid4()), str(uuid.uuid4())
    marker = 'kairosit' + uuid.uuid4().hex[:12]
    content = 'Synthetic contract observation ' + marker
    receipt = call('remember', event={
        'project_id': project, 'session_id': 'it-' + item, 'agent_id': 'kairos-it',
        'item_id': item, 'event_id': event, 'version': 1, 'event_type': 'note', 'generate': False,
        'occurred_at': datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'),
        'payload': {'title': marker, 'content': content, 'source': {'uri': 'fixture://kairos-it'}},
    })
    require(receipt['status'] == 'accepted' and receipt['event_id'] == event and receipt['item_id'] == item)
    checks['remember'] = True
    start('event_status')
    deadline = time.monotonic() + 90
    while True:
        status = call('event_status', project_id=project, event_id=event)
        require(status['receipt']['event_id'] == event and status['receipt']['item_id'] == item)
        if status['complete'] is True:
            break
        require(status['complete'] is False and status['receipt']['status'] != 'superseded'
                and time.monotonic() < deadline and not any(j['state'] == 'failed' for j in status['jobs']))
        time.sleep(2)
    checks['event_status'] = True

    for name in ('search', 'context'):
        start(name)
        result = call(name, project_ids=[project], q=marker)
        require(any(hit['item_id'] == item and hit['project_id'] == project for hit in result['items']))
        if name == 'context':
            require(marker in result['context'])
        checks[name] = True
    for include in (False, True):
        name = 'get_observations/' + ('content' if include else 'state')
        start(name)
        result = call('get_observations', project_id=project, ids=[item], include_state=True, include_content=include)
        state, = result['states']
        require(state['id'] == item and state['state'] == 'live' and state['version'] == 1)
        if include:
            observation, = result['items']
            require(observation['id'] == item and observation['content'] == content)
        else:
            require(result['items'] == [] and 'content' not in state)
        checks[name] = True


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument('--base-url', required=True)
    parser.add_argument('--credential-file', required=True, type=Path)
    parser.add_argument('--project', required=True)
    args = parser.parse_args()
    checks = {}
    try:
        run(args, checks)
    except Exception:  # server responses and transport errors can echo the bearer
        print(json.dumps({'checks': checks, 'failed': next(reversed(checks))}))
        return 1
    print(json.dumps({'checks': checks}))
    print(f'OK {len(checks)} comprobaciones')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
