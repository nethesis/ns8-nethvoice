import asyncio
from pathlib import Path
import runpy
import unittest


class RecallOnBusyTest(unittest.IsolatedAsyncioTestCase):
    async def test_listener_reports_original_read_error(self):
        module = runpy.run_path(str(Path(__file__).resolve().parents[2] / 'freepbx/usr/sbin/recallonbusy'))
        client = module['AMIClient'](dict(host='localhost', port=5038, username='', secret='',
                                          debug=False, check_interval=20))
        client.reader = asyncio.StreamReader()
        client.reader.set_exception(ConnectionResetError('connection reset'))
        with self.assertLogs('recallonbusy', level='ERROR') as logs:
            await client._listen()
        self.assertIn('connection reset', logs.output[0])
