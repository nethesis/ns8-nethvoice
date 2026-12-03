# SPDX-License-Identifier: GPL-3.0-or-later
"""Check that both voice-agent locks agree and carry every requirements-agent.in pin."""

import re
from pathlib import Path


def pins(path):
    versions = {}
    for raw in path.read_text().splitlines():
        line = raw.partition("#")[0].rstrip().removesuffix("\\").strip()
        if not line or re.fullmatch(r"--hash=sha256:[a-f0-9]{64}", line):
            continue
        match = re.fullmatch(r"([a-zA-Z0-9_.-]+)==([^\s;]+)", line)
        if not match:
            raise ValueError(f"{path.name}: expected an exact pin")
        name, version = match.groups()
        name = re.sub(r"[-_.]+", "-", name).lower()
        if name in versions:
            raise ValueError(f"{path.name}: duplicate pin for {name}")
        versions[name] = version
    return versions


directory = Path(__file__).resolve().parents[1]
input_pins = pins(directory / "requirements-agent.in")
version_pins = pins(directory / "requirements-agent.lock")
artifact_pins = pins(directory / "requirements-agent.hashes.txt")
stale = sorted(
    f"{name}=={version}"
    for name, version in input_pins.items()
    if version_pins.get(name) != version or artifact_pins.get(name) != version
)
if not input_pins or not version_pins or version_pins != artifact_pins or stale:
    detail = f" Not locked: {', '.join(stale)}." if stale else ""
    raise SystemExit("Satellite agent locks disagree with requirements-agent.in or with each other." + detail + " Regenerate both as described in satellite/README.md.")
