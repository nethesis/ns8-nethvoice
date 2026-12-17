"""Measure the production GPT-Live audio bridge with two local WebSocket peers."""
import argparse
import asyncio
import base64
import json
import math
import os
import time
import uuid
from contextlib import AsyncExitStack
from pathlib import Path

import aiohttp
from aiohttp import web
from aiohttp.test_utils import TestServer

from voice_agent.media import AsteriskWebSocketMedia, AudioBridge, FRAME_BYTES, FRAME_SECONDS
from voice_agent.providers.live_primary import OpenAILiveWebSocketSession


PROFILE = {
    'model': 'gpt-live-1.1', 'voice': 'marin', 'greeting': 'Hello.', 'language': 'en',
    'options': {'backend_model': 'gpt-6-luna', 'backend_instructions': 'Synthetic call.',
                'reasoning_effort': 'medium', 'verbosity': 'low', 'service_tier': 'default',
                'max_output_tokens': 2048},
}
FRAME = b'\x80' * FRAME_BYTES
DELTA = {'type': 'session.output_audio.delta', 'delta': base64.b64encode(FRAME).decode()}


async def measure(calls, seconds, stall_one):
    ids = [str(uuid.uuid4()) for _ in range(calls)]
    stats = {key: {'input_frames': 0, 'output_frames': 0, 'failures': []} for key in ids}
    started, finished = asyncio.Event(), asyncio.Event()

    async def stream(ws, is_provider):
        await started.wait()
        deadline = time.monotonic()
        while not finished.is_set():
            if is_provider:
                await ws.send_json(DELTA)
            else:
                await ws.send_bytes(FRAME)
            deadline += FRAME_SECONDS
            await asyncio.sleep(max(0, deadline - time.monotonic()))

    async def peer(request):
        key = request.match_info['key']
        is_provider = request.match_info['peer'] == 'live'
        ws = web.WebSocketResponse()
        await ws.prepare(request)
        if is_provider:
            assert (await ws.receive_json())['type'] == 'session.start'
            await ws.send_json({'type': 'session.started', 'session': {'id': key}})
        else:
            await ws.send_json({'event': 'MEDIA_START', 'connection_id': key, 'channel_id': key,
                                'format': 'ulaw', 'optimal_frame_size': FRAME_BYTES})
        producer = asyncio.create_task(stream(ws, is_provider))
        try:
            async for message in ws:
                if message.type == aiohttp.WSMsgType.BINARY:
                    stats[key]['output_frames'] += 1
                elif message.type == aiohttp.WSMsgType.TEXT:
                    command = json.loads(message.data)
                    if command.get('type') == 'session.input_audio.append':
                        stats[key]['input_frames'] += 1
                    elif command.get('type') == 'session.close':
                        await ws.send_json({'type': 'session.closed'})
                    elif command.get('command') == 'GET_STATUS':
                        queue = 10 if stall_one and key == ids[0] else 0
                        await ws.send_json({'event': 'STATUS', 'queue_length': queue})
        finally:
            producer.cancel()
            await asyncio.gather(producer, return_exceptions=True)
        return ws

    app = web.Application()
    app.router.add_get('/{peer}/{key}', peer)
    bridges = []
    lag = []
    async with AsyncExitStack() as stack:
        server = await stack.enter_async_context(TestServer(app, host='127.0.0.1'))
        client = await stack.enter_async_context(aiohttp.ClientSession())
        url = str(server.make_url('')).rstrip('/')
        for key in ids:
            media = AsteriskWebSocketMedia(key, key)
            stack.push_async_callback(media.close)
            await media.connect(client, url)
            provider = OpenAILiveWebSocketSession({'api_key': 'synthetic'}, session=client)
            provider.ws_base = url + '/live/' + key
            stack.push_async_callback(provider.close)
            await provider.start(PROFILE, [])
            bridge = AudioBridge(media, provider, stats[key]['failures'].append)
            stack.push_async_callback(bridge.stop)
            bridges.append(bridge)
            media.enable_input()
        for bridge in bridges:
            bridge.start()
        wall = time.monotonic()
        cpu = time.process_time()
        started.set()
        try:
            deadline = wall
            while deadline < wall + seconds:
                deadline += FRAME_SECONDS
                await asyncio.sleep(max(0, deadline - time.monotonic()))
                lag.append(1000 * (time.monotonic() - deadline))
        finally:
            finished.set()
        cpu = 100 * (time.process_time() - cpu) / (time.monotonic() - wall)
        for key, bridge in zip(ids, bridges):
            # One frame may be in flight between dequeue and completed send at the boundary.
            received = bridge.media.input_bytes // FRAME_BYTES
            queued = bridge.media.input.pending_bytes // FRAME_BYTES
            stats[key].update(received_input_frames=received, synthetic_silence_frames=bridge.input_silence_frames,
                              trimmed_input_frames_min=max(0, received - queued - bridge.input_real_frames - 1),
                              skipped_output_frames=bridge.output_skipped_frames, max_input_gap_ms=bridge.max_input_gap_ms)
    return {'calls': calls, 'seconds': seconds, 'stall_first_call': stall_one,
            'process_cpu_pct_one_core': round(cpu, 2), 'available_cpus': len(os.sched_getaffinity(0)),
            'loop_lag_p95_ms': round(sorted(lag)[math.ceil(.95 * len(lag)) - 1], 2),
            'loop_lag_max_ms': round(max(lag), 2), 'peers': list(stats.values())}


async def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--calls', type=int, nargs='+', choices=range(1, 5), default=[1, 2, 3, 4])
    parser.add_argument('--seconds', type=int, choices=range(3, 301), default=15, metavar='3..300')
    parser.add_argument('--stall-one', action='store_true', help='Emulate one persistently backed-up Asterisk output queue')
    args = parser.parse_args()
    healthy = True
    for calls in args.calls:
        result = await measure(calls, args.seconds, args.stall_one)
        # Sample the Linux process after both peers and all client sessions have closed.
        status = Path('/proc/self/status').read_text().splitlines()
        result['rss_after_kib'] = int(next(line.split()[1] for line in status if line.startswith('VmRSS:')))
        result['fds_after'] = len(os.listdir('/proc/self/fd'))
        print(json.dumps(result), flush=True)
        for index, peer in enumerate(result['peers']):
            expected = ['media_backpressure'] if args.stall_one and index == 0 else []
            if not peer['input_frames'] or not peer['output_frames'] or peer['failures'] != expected:
                healthy = False
    return 0 if healthy else 1


if __name__ == '__main__':
    raise SystemExit(asyncio.run(main()))
