#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

"""Aggregate Asterisk's taskprocessor summary before exporting it."""

import re
import subprocess

from .runner import CheckUnavailable

MAX_BYTES = 1024 * 1024
HEADER = b"Processor Processed In Queue Max Depth Low water High water Low time(us) High time(us)"
WORKER_NAME = re.compile(rb"taskpool/[sd]:(pjsip|stasis)-[0-9a-f]{8}")
METRICS = (
    ("queued_tasks", "Tasks currently queued across processors in the family"),
    ("max_depth", "Largest reported historical queue depth among processors in the family"),
    ("at_high_water", "Processors currently at or above their own high water mark"),
)


def read_summary():
    # Bound output inside the container before podman buffers it. The inner
    # timeout also stops the CLI if the outer podman client exits first.
    result = subprocess.run(
        ["podman", "exec", "freepbx", "bash", "-o", "pipefail", "-c",
         'timeout -s KILL 4 asterisk -nrx "core show taskprocessors" | head -c %d' % (MAX_BYTES + 1)],
        stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=4,
    )
    if result.returncode or len(result.stdout) > MAX_BYTES:
        raise CheckUnavailable("failed to read the bounded Asterisk taskprocessor summary")
    return result.stdout


def collect(active, read=read_summary):
    if not active():
        raise CheckUnavailable("freepbx is not running")
    lines = [line.strip() for line in read().splitlines() if line.strip()]
    if len(lines) < 3 or b" ".join(lines[0].split()) != HEADER:
        raise CheckUnavailable("missing Asterisk taskprocessor summary")
    if lines[-1] != b"%d taskprocessors" % (len(lines) - 2):
        raise CheckUnavailable("incomplete Asterisk taskprocessor summary")

    groups = {}
    for line in lines[1:-1]:
        # Parse from the right because a processor name may contain spaces.
        fields = line.rsplit(None, 7)
        if (len(fields) != 8
                or not all(re.fullmatch(rb"\d{1,20}", field) for field in fields[1:6])
                or not all(re.fullmatch(rb"-?\d{1,20}", field) for field in fields[6:])):
            raise CheckUnavailable("invalid Asterisk taskprocessor row")
        name, _, queued, peak, _, high, _, _ = fields
        family = name.partition(b"/")[0]
        if family not in (b"pjsip", b"stasis"):
            worker = WORKER_NAME.fullmatch(name)
            family = worker.group(1) if worker else b"other"
        values = groups.setdefault(family.decode(), [0, 0, 0])
        depth = int(queued)
        values[0] += depth
        values[1] = max(values[1], int(peak))
        values[2] += depth >= int(high)

    output = []
    for index, (suffix, help_text) in enumerate(METRICS):
        metric = "nethvoice_asterisk_taskprocessor_" + suffix
        output.extend(["# HELP %s %s" % (metric, help_text), "# TYPE %s gauge" % metric])
        for family, values in sorted(groups.items()):
            output.append('%s{family="%s"} %d' % (metric, family, values[index]))
    return "\n".join(output) + "\n"
