# SPDX-License-Identifier: GPL-3.0-or-later
"""Check that both voice-agent locks agree and match requirements-agent.in."""

import re
from pathlib import Path

INPUT = "requirements-agent.in"


def pins(path):
    """Return the exact pins of path and the names that uv annotated as
    coming from requirements-agent.in."""
    versions = {}
    direct = set()
    current = None
    for raw in path.read_text().splitlines():
        line, _, comment = raw.partition("#")
        line = line.rstrip().removesuffix("\\").strip()
        if line and not re.fullmatch(r"--hash=sha256:[a-f0-9]{64}", line):
            match = re.fullmatch(r"([a-zA-Z0-9_.-]+)==([^\s;]+)", line)
            if not match:
                raise ValueError(f"{path.name}: expected an exact pin")
            name, version = match.groups()
            name = re.sub(r"[-_.]+", "-", name).lower()
            if name in versions:
                raise ValueError(f"{path.name}: duplicate pin for {name}")
            versions[name] = version
            current = name
        # uv annotates in split style (comment lines after the pin) or in
        # line style (on the pin line, sources separated by commas).
        if current and re.search(rf"(^|[\s,])-r {re.escape(INPUT)}(,|$)", comment.strip()):
            direct.add(current)
    return versions, direct


directory = Path(__file__).resolve().parents[1]
input_pins, _ = pins(directory / INPUT)
problems = []
locks = {}
for lock in ("requirements-agent.lock", "requirements-agent.hashes.txt"):
    versions, direct = pins(directory / lock)
    locks[lock] = versions
    stale = sorted(
        f"{name}=={version}"
        for name, version in input_pins.items()
        if versions.get(name) != version
    )
    if stale:
        problems.append(f"{lock} does not lock {', '.join(stale)}")
    if direct != set(input_pins):
        changed = sorted(direct ^ set(input_pins))
        problems.append(f"{lock} has other direct requirements than {INPUT}: {', '.join(changed)}")
if not input_pins:
    problems.append(f"{INPUT} has no pins")
if locks["requirements-agent.lock"] != locks["requirements-agent.hashes.txt"]:
    problems.append("the two locks pin different versions")
if problems:
    raise SystemExit(
        "Satellite agent locks are out of date: "
        + "; ".join(problems)
        + ". Regenerate both as described in satellite/README.md."
    )
