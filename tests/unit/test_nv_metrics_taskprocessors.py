#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "imageroot" / "pypkg"))
from nvmetrics import taskprocessors  # noqa: E402

HEADER = b"Processor       Processed  In Queue   Max Depth   Low water  High water  Low time(us) High time(us)"
PRIVATE = b"private-fixture"
ROWS = [
    b"pjsip/" + PRIVATE + b"     50 4 20 3 4   -1 22",
    b"pjsip/distributor          30 5 10 5 10  61 85",
    b"taskpool/s:pjsip-00000001   23 3 21 2 3   -1 -1",
    b"taskpool/d:pjsip-00000002   42 1  5 2 3   -1 -1",
    b"stasis/m:bridge            70 0  3 4 7   12 48",
    b"taskpool/s:stasis-00000003  20 2  4 2 4   -1 -1",
    b"taskpool/d:stasis-00000004  31 4  9 2 4   -1 -1",
    b"taskpool/s:pjsip-extra-00000005 12 2  5 1 2 -1 -1",
    b"other with spaces         100 8  8 3 5   17 42",
]
SUMMARY = b"\n".join([HEADER, *ROWS, b"", b"9 taskprocessors", b""])


class TaskprocessorTest(unittest.TestCase):
    def test_partial_or_malformed_data(self):
        for raw in (b"", HEADER + b"\n0 taskprocessors", SUMMARY.replace(b"9 taskprocessors", b"10 taskprocessors"),
                    SUMMARY.replace(b"4 20", b"z 20"), SUMMARY.replace(b"Low water", b"bad")):
            with self.subTest(raw=raw), self.assertRaises(taskprocessors.CheckUnavailable) as failure:
                taskprocessors.collect(lambda: True, lambda: raw)
            self.assertNotIn(PRIVATE.decode(), str(failure.exception))

    def test_stopped_freepbx_skips_read(self):
        with self.assertRaises(taskprocessors.CheckUnavailable):
            taskprocessors.collect(lambda: False, lambda: self.fail("unexpected CLI call"))

    def test_timeout_and_byte_limit(self):
        with patch.object(taskprocessors.subprocess, "run", side_effect=subprocess.TimeoutExpired("podman", 4)) as run:
            with self.assertRaises(subprocess.TimeoutExpired):
                taskprocessors.read_summary()
            self.assertEqual(run.call_args.kwargs["timeout"], 4)
        oversized = subprocess.CompletedProcess("podman", 0, stdout=b"x" * (taskprocessors.MAX_BYTES + 1))
        with patch.object(taskprocessors.subprocess, "run", return_value=oversized):
            with self.assertRaises(taskprocessors.CheckUnavailable):
                taskprocessors.read_summary()

    def test_export_entrypoint(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            env = {"PATH": tmp + os.pathsep + os.defpath, "FIXTURES": tmp, "HOME": tmp}
            systemctl = directory / "systemctl"
            systemctl.write_text("#!/bin/sh\necho 'Id=freepbx.service\nLoadState=loaded\nActiveState=active'\n")
            systemctl.chmod(0o755)
            podman = directory / "podman"
            podman.write_text("""#!/bin/sh
case "$*" in
    "exec freepbx bash "*) shift 2; exec "$@";;
    *) exit 1;;
esac
""")
            podman.chmod(0o755)
            asterisk = directory / "asterisk"
            asterisk.write_text("""#!/bin/sh
[ "$#" = 2 ] && [ "$1" = -nrx ] && [ "$2" = "core show taskprocessors" ] || exit 1
echo read >> "$FIXTURES/reads"
cat "$FIXTURES/summary"
""")
            asterisk.chmod(0o755)
            for raw, up in ((SUMMARY, 1), (SUMMARY.replace(b"4 20", b"? 20"), 0)):
                (directory / "summary").write_bytes(raw)
                result = subprocess.run([sys.executable, ROOT / "imageroot/bin/export-metrics"],
                                        env=env, cwd=tmp, capture_output=True, timeout=8, check=True)
                self.assertNotIn(PRIVATE, result.stdout + result.stderr)
                status = b'nethvoice_exporter_collector_up{collector="taskprocessors"} %d' % up
                self.assertIn(status, result.stdout)
                self.assertIn(b'nethvoice_exporter_collector_up{collector="systemd"} 1', result.stdout)
                samples = [line for line in result.stdout.splitlines()
                           if line.startswith(b"nethvoice_asterisk_taskprocessor_")]
                self.assertEqual(len(samples), 9 * up)
                if up:
                    for family, values in ((b"pjsip", (13, 21, 2)), (b"stasis", (6, 9, 1)), (b"other", (10, 8, 2))):
                        for suffix, value in zip((b"queued_tasks", b"max_depth", b"at_high_water"), values):
                            self.assertIn(b'nethvoice_asterisk_taskprocessor_%s{family="%s"} %d' %
                                          (suffix, family, value), samples)
            self.assertEqual((directory / "reads").read_text().splitlines(), ["read", "read"])
