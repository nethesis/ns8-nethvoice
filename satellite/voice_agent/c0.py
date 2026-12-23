"""Call-scoped client for C0's stateless, JSON-only Streamable HTTP MCP endpoint."""
import asyncio
import ipaddress
import json
import re
import socket
from uuid import uuid4, UUID

import aiohttp

from .contract import StrictValidator, VALIDATOR10
from .storage import decrypt_secret

CONFIG = StrictValidator(next(item['properties']['config']
    for item in VALIDATOR10.schema['properties']['tool_bindings']['items']['oneOf']
    if item['properties']['tool_id']['const'] == 'c0.search'))
# Only a new credential in the private connection test can lack a selected space.
SETUP_CONFIG = StrictValidator({**CONFIG.schema, 'required': ['url', 'key_encrypted']})
PROTOCOL = '2025-11-25'
TIMEOUT = 3
MAX_RESPONSE = 1024 * 1024
MAX_OUTPUT = 4096
MAX_RESULTS = 3
LAN_NETWORKS = tuple(map(ipaddress.ip_network, ('10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', 'fc00::/7')))


def _c0_socket(address):
    # Check the resolved address used for the connection, including after DNS changes.
    family, kind, proto, _, endpoint = address
    ip = ipaddress.ip_address(endpoint[0])
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        ip = ip.ipv4_mapped
    public = ip.is_global and not ip.is_multicast and not ip.is_reserved
    if not public and not any(ip in network for network in LAN_NETWORKS):
        raise OSError('invalid_c0_address')
    return socket.socket(family, kind, proto)


def _passages(result):
    if result.get('isError', False) is not False:
        if result.get('_meta', {}).get('c0/error', {}).get('status') in (401, 403):
            raise PermissionError
        raise ValueError
    hits = result['structuredContent']['hits']
    if not isinstance(hits, list):
        raise ValueError
    output = {'passages': []}
    hits = hits[:MAX_RESULTS]
    # Allow for the JSON envelope and the comma and space between passages.
    budget = (MAX_OUTPUT - len(json.dumps(output)) - 2 * len(hits)) // max(1, len(hits))
    for hit in hits:
        kind = hit['kind']
        if kind == 'chunk':
            source = hit['citation']['source_id']
        elif kind == 'wiki_revision':
            source = hit['wiki']['page_id']
        else:
            raise ValueError
        excerpt = hit['excerpt']
        if not isinstance(excerpt, str) or not excerpt.strip() or str(UUID(source)) != source:
            raise ValueError
        # Never pass a reflected personal key through, even in a malicious excerpt.
        excerpt = re.sub(r'c0k_[A-Za-z0-9_-]{43}', '[redacted]', excerpt)
        passage = {'kind': kind, 'source_id': source, 'excerpt': excerpt[:budget]}
        output['passages'].append(passage)
        while len(json.dumps(passage, ensure_ascii=False).encode()) > budget:
            passage['excerpt'] = passage['excerpt'][:len(passage['excerpt']) * 3 // 4]
    return output


class C0Search:
    def __init__(self, config):
        self.config = config
        self.client = None
        self.initialized = False
        self.lock = asyncio.Lock()

    async def close(self):
        if self.client:
            await self.client.close()

    async def _post(self, method, params, *, notification=False):
        body = {'jsonrpc': '2.0', 'method': method, 'params': params}
        if not notification:
            body['id'] = uuid4().hex
        async with self.client.post(self.config['url'] + '/mcp', json=body, allow_redirects=False) as response:
            if response.status in (401, 403):
                raise PermissionError
            if notification and response.status == 202:
                return
            if (notification or response.status != 200 or response.content_type != 'application/json'
                    or 'Mcp-Session-Id' in response.headers):
                raise ValueError
            raw = bytearray()
            async for chunk in response.content.iter_chunked(16384):
                if len(raw) + len(chunk) > MAX_RESPONSE:
                    raise ValueError
                raw.extend(chunk)
            message = json.loads(raw)
            if message['jsonrpc'] != '2.0' or message['id'] != body['id'] or 'error' in message:
                raise ValueError
            return message['result']

    async def _initialize(self, *, setup=False):
        if not (SETUP_CONFIG if setup else CONFIG).is_valid(self.config):
            raise ValueError
        secret = json.loads(decrypt_secret(self.config['key_encrypted']))
        if (secret['url'] != self.config['url'] or secret.get('space_id') != self.config.get('space_id')
                or not re.fullmatch(r'c0k_[A-Za-z0-9_-]{43}', secret['api_key'])):
            raise ValueError
        self.client = aiohttp.ClientSession(connector=aiohttp.TCPConnector(ssl=True, socket_factory=_c0_socket),
            cookie_jar=aiohttp.DummyCookieJar(), headers={'Authorization': 'Bearer ' + secret['api_key'],
            'Accept': 'application/json, text/event-stream'})
        result = await self._post('initialize', {'protocolVersion': PROTOCOL, 'capabilities': {},
            'clientInfo': {'name': 'nethvoice-satellite', 'version': '1'}})
        if result['protocolVersion'] != PROTOCOL or not isinstance(result['capabilities']['tools'], dict):
            raise ValueError
        self.client.headers['MCP-Protocol-Version'] = PROTOCOL
        await self._post('notifications/initialized', {}, notification=True)
        self.initialized = True

    async def test_connection(self):
        try:
            async with asyncio.timeout(TIMEOUT):
                await self._initialize(setup=True)
                resolved = {}
                if 'space_id' not in self.config:
                    # A personal key grants at most 100 spaces. Never guess between them.
                    result = await self._post('tools/call', {'name': 'spaces_list', 'arguments': {'limit': 100}})
                    spaces = result['structuredContent']['spaces']
                    if result.get('isError', False) is not False or not isinstance(spaces, list) or not 1 <= len(spaces) <= 100:
                        return {'ok': False}
                    options = []
                    for space in spaces:
                        identifier, name = space['id'], space['name']
                        if (str(UUID(identifier)) != identifier or not isinstance(name, str) or not name.strip()
                                or len(name) > 128 or not name.isprintable() or 'c0k_' in name):
                            return {'ok': False}
                        options.append({'id': identifier, 'name': name})
                    if len(options) > 1:
                        return {'ok': False, 'spaces': options}
                    resolved = {'spaces': options}
                    self.config = {**self.config, 'space_id': options[0]['id']}
                result = await self.search('Opening hours')
                return {'ok': True, **resolved} if 'passages' in result else {'ok': False}
        except Exception:
            return {'ok': False}

    async def search(self, query):
        try:
            async with asyncio.timeout(TIMEOUT):
                async with self.lock:
                    if not self.initialized:
                        try:
                            await self._initialize()
                        finally:
                            if not self.initialized:
                                await self.close()
                options = {'query': query, 'space_id': self.config['space_id'],
                           'kind': 'all', 'mode': 'auto', 'limit': MAX_RESULTS}
                result = await self._post('tools/call', {'name': 'knowledge_search', 'arguments': {'options': options}})
                return _passages(result)
        except TimeoutError:
            return {'error': 'timeout'}
        except PermissionError:
            return {'error': 'c0_access_denied'}
        except Exception:
            # No upstream messages, headers, response bodies or exception details leave this boundary.
            return {'error': 'tool_unavailable'}
