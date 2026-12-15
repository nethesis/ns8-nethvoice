#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

import importlib.machinery
import importlib.util
import io
import json
import os
import subprocess
import sys
import types
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest import mock


SCRIPT_PATH = (
    Path(__file__).resolve().parents[2]
    / "imageroot"
    / "actions"
    / "get-recordings-storage"
    / "10read"
)

DISK00 = {"path": "/mnt/disk00", "label": "disk00", "size": 100, "used": 10, "available": 90}
HOME = "/home/nethvoice1"
# Filesystem of the module home: the root disk, unless a test overrides it
ROOT_FS = {"target": "/", "size": 1000, "used": 400, "avail": 600}


# Device number of the disks in the tests: the one of the volume device
# and the one mounted by Podman on the volume mountpoint
DISK_DEV = os.makedev(7, 0)


def load_script(base_paths):
    agent = types.ModuleType("agent")
    volumes = types.ModuleType("agent.volumes")
    # Like the core, ignore HOME_BASEDIR (default /home)
    volumes.get_base_paths = lambda: [bp for bp in base_paths
        if bp["path"] != os.getenv("HOME_BASEDIR", "/home")]
    agent.volumes = volumes
    loader = importlib.machinery.SourceFileLoader("get_recordings_storage", str(SCRIPT_PATH))
    spec = importlib.util.spec_from_loader(loader.name, loader)
    module = importlib.util.module_from_spec(spec)
    # Restore sys.modules after the import, for the other unit tests
    with mock.patch.dict(sys.modules, {"agent": agent, "agent.volumes": volumes}):
        loader.exec_module(module)
    return module


def fake_run(volume, filesystems, volume_path="/home/nethvoice1/.local/share/containers/storage/volumes",
        exists_returncode=None, home=HOME, active_dev=DISK_DEV):
    """Fake subprocess.run: podman volume exists/inspect, podman unshare
    findmnt, podman info, findmnt --target"""
    calls = []
    filesystems = {home: ROOT_FS, **filesystems}
    if exists_returncode is None:
        exists_returncode = 1 if volume is None else 0

    def run(cmd, **kwargs):
        calls.append(cmd)
        if cmd[:3] == ["podman", "volume", "exists"]:
            return subprocess.CompletedProcess(cmd, exists_returncode)
        if cmd[:3] == ["podman", "volume", "inspect"]:
            return subprocess.CompletedProcess(cmd, 0, stdout=json.dumps([volume]))
        if cmd[:3] == ["podman", "unshare", "findmnt"]:
            # active_dev None: not mounted; a string: exit code of a failure
            if active_dev is None:
                return subprocess.CompletedProcess(cmd, 1)
            if isinstance(active_dev, str):
                return subprocess.CompletedProcess(cmd, int(active_dev))
            return subprocess.CompletedProcess(cmd, 0)
        if cmd[:3] == ["podman", "unshare", "stat"]:
            return subprocess.CompletedProcess(cmd, 0, stdout=f"{active_dev}\n")
        if cmd[:2] == ["podman", "info"]:
            return subprocess.CompletedProcess(cmd, 0, stdout=volume_path + "\n")
        if cmd[0] == "findmnt":
            target = cmd[cmd.index("--target") + 1]
            return subprocess.CompletedProcess(cmd, 0, stdout=json.dumps({"filesystems": [filesystems[target]]}))
        raise AssertionError(f"unexpected command {cmd}")

    return run, calls


class GetRecordingsStorageTest(unittest.TestCase):
    def run_script(self, base_paths, volume, filesystems, existing_paths=None, exists_returncode=None,
            mounted_paths=None, home=HOME, active_dev=DISK_DEV):
        module = load_script(base_paths)
        run, calls = fake_run(volume, filesystems, exists_returncode=exists_returncode, home=home,
            active_dev=active_dev)
        exists = (lambda p: p in existing_paths) if existing_paths is not None else (lambda p: True)
        # The base paths are mounted, unless a test overrides them
        if mounted_paths is None:
            mounted_paths = {bp["path"] for bp in base_paths}
        stat = types.SimpleNamespace(st_dev=DISK_DEV)
        environ = {k: v for k, v in os.environ.items() if k != "HOME_BASEDIR"}
        environ["MODULE_ID"] = "nethvoice1"
        out = io.StringIO()
        with mock.patch.object(module.subprocess, "run", run), \
                mock.patch.object(module.os.path, "exists", exists), \
                mock.patch.object(module.os.path, "ismount", lambda p: p in mounted_paths), \
                mock.patch.object(module.os, "stat", lambda p: stat), \
                mock.patch.dict(os.environ, environ, clear=True), \
                mock.patch.object(module.os.path, "expanduser", lambda p: home), \
                redirect_stdout(out):
            module.main()
        return json.loads(out.getvalue()), calls

    def test_volume_on_additional_disk(self):
        volume = {
            "Name": "spool",
            "Mountpoint": "/home/nethvoice1/.local/share/containers/storage/volumes/spool/_data",
            "Options": {"device": "/mnt/disk00/nethvoice1/spool/_data", "type": "bind"},
        }
        filesystems = {
            "/mnt/disk00/nethvoice1/spool/_data": {"target": "/mnt/disk00", "size": 100, "used": 10, "avail": 90},
        }
        output, _ = self.run_script([DISK00], volume, filesystems)
        self.assertEqual(output, {
            "additional_disk": True,
            "path": "/mnt/disk00",
            "label": "disk00",
            "size": 100,
            "used": 10,
            "available": 90,
        })

    def test_volume_on_default_disk(self):
        volume = {
            "Name": "spool",
            "Mountpoint": "/home/nethvoice1/.local/share/containers/storage/volumes/spool/_data",
            "Options": {},
        }
        filesystems = {
            volume["Mountpoint"]: {"target": "/", "size": "1000", "used": "400", "avail": "600"},
        }
        output, _ = self.run_script([DISK00], volume, filesystems)
        self.assertEqual(output, {
            "additional_disk": False,
            "path": "/",
            "label": "",
            "size": 1000,
            "used": 400,
            "available": 600,
        })

    def test_volume_not_created_yet(self):
        volume_path = "/home/nethvoice1/.local/share/containers/storage/volumes"
        filesystems = {
            "/home/nethvoice1/.local/share/containers": {"target": "/home", "size": 50, "used": 5, "avail": 45},
        }
        output, calls = self.run_script(
            [DISK00], None, filesystems,
            existing_paths={"/home/nethvoice1/.local/share/containers", "/home/nethvoice1", "/home", "/"},
        )
        self.assertNotIn(["podman", "volume", "inspect", "spool"], calls)
        self.assertIn(["podman", "info", "--format", "{{.Store.VolumePath}}"], calls)
        self.assertEqual(output["path"], "/home")
        self.assertFalse(output["additional_disk"])
        self.assertNotIn(volume_path, [c[c.index("--target") + 1] for c in calls if c[0] == "findmnt"])

    def test_additional_disk_not_mounted(self):
        volume = {
            "Name": "spool",
            "Mountpoint": "/home/nethvoice1/.local/share/containers/storage/volumes/spool/_data",
            "Options": {"device": "/mnt/disk00/nethvoice1/spool/_data", "type": "bind"},
        }
        with self.assertRaises(SystemExit) as ctx, redirect_stderr(io.StringIO()):
            self.run_script([], volume, {}, existing_paths={"/mnt/disk00", "/mnt", "/"})
        self.assertEqual(ctx.exception.code, 2)

    def test_additional_disk_not_mounted_directory_exists(self):
        # The volume directory exists also on the root disk, under the
        # mount point of the additional disk
        volume = {
            "Name": "spool",
            "Mountpoint": "/home/nethvoice1/.local/share/containers/storage/volumes/spool/_data",
            "Options": {"device": "/mnt/disk00/nethvoice1/spool/_data", "type": "bind"},
        }
        filesystems = {"/mnt/disk00/nethvoice1/spool/_data": ROOT_FS}
        with self.assertRaises(SystemExit) as ctx, redirect_stderr(io.StringIO()):
            self.run_script([], volume, filesystems)
        self.assertEqual(ctx.exception.code, 2)

    def test_bind_volume_outside_base_path_layout(self):
        # A volume not created by the core is reported as before
        volume = {"Name": "spool", "Mountpoint": "/x/_data", "Options": {"device": "/srv/recordings", "type": "bind"}}
        filesystems = {"/srv/recordings": ROOT_FS}
        output, _ = self.run_script([], volume, filesystems)
        self.assertFalse(output["additional_disk"])
        self.assertEqual(output["path"], "/")

    def test_volume_check_failed(self):
        with self.assertRaises(SystemExit) as ctx:
            self.run_script([DISK00], None, {}, exists_returncode=125)
        self.assertNotEqual(ctx.exception.code, 0)

    def test_home_on_own_disk(self):
        # HOME_BASEDIR on its own disk: the action runs without HOME_BASEDIR,
        # so get_base_paths() lists the home disk too
        home_disk = {"path": "/home1", "label": "home1"}
        volume = {"Name": "spool", "Mountpoint": "/home1/nethvoice1/.local/share/containers/storage/volumes/spool/_data", "Options": {}}
        home_fs = {"target": "/home1", "size": 50, "used": 5, "avail": 45}
        filesystems = {HOME: home_fs, volume["Mountpoint"]: home_fs}
        output, _ = self.run_script([home_disk, DISK00], volume, filesystems)
        self.assertFalse(output["additional_disk"])
        self.assertEqual(output["path"], "/home1")
        self.assertEqual(output["label"], "")

    def test_disk_mounted_after_start(self):
        # Podman bound the directory of the underlying disk when the
        # additional disk was not mounted yet
        volume = {
            "Name": "spool",
            "Mountpoint": "/home/nethvoice1/.local/share/containers/storage/volumes/spool/_data",
            "Options": {"device": "/mnt/disk00/nethvoice1/spool/_data", "type": "bind"},
        }
        with self.assertRaises(SystemExit) as ctx, redirect_stderr(io.StringIO()):
            self.run_script([DISK00], volume, {}, active_dev=os.makedev(253, 0))
        self.assertEqual(ctx.exception.code, 3)

    def test_volume_not_mounted_by_podman(self):
        # No running container uses the volume: nothing to compare
        volume = {
            "Name": "spool",
            "Mountpoint": "/home/nethvoice1/.local/share/containers/storage/volumes/spool/_data",
            "Options": {"device": "/mnt/disk00/nethvoice1/spool/_data", "type": "bind"},
        }
        filesystems = {
            "/mnt/disk00/nethvoice1/spool/_data": {"target": "/mnt/disk00", "size": 100, "used": 10, "avail": 90},
        }
        output, _ = self.run_script([DISK00], volume, filesystems, active_dev=None)
        self.assertTrue(output["additional_disk"])

    def test_volume_mount_check_failed(self):
        # A failed check is not like a volume not mounted
        volume = {
            "Name": "spool",
            "Mountpoint": "/home/nethvoice1/.local/share/containers/storage/volumes/spool/_data",
            "Options": {"device": "/mnt/disk00/nethvoice1/spool/_data", "type": "bind"},
        }
        with self.assertRaises(SystemExit) as ctx:
            self.run_script([DISK00], volume, {}, active_dev="125")
        self.assertNotIn(ctx.exception.code, (0, 2, 3))

    def test_custom_home_basedir(self):
        # HOME_BASEDIR=/home1: a disk mounted on /home is an additional disk
        home_disk = {"path": "/home", "label": "data"}
        home1 = "/home1/nethvoice1"
        volume = {
            "Name": "spool",
            "Mountpoint": home1 + "/.local/share/containers/storage/volumes/spool/_data",
            "Options": {"device": "/home/nethvoice1/spool/_data", "type": "bind"},
        }
        filesystems = {
            home1: {"target": "/home1", "size": 50, "used": 5, "avail": 45},
            "/home/nethvoice1/spool/_data": {"target": "/home", "size": 100, "used": 10, "avail": 90},
        }
        output, _ = self.run_script([home_disk, {"path": "/home1", "label": "home1"}], volume, filesystems,
            home=home1)
        self.assertTrue(output["additional_disk"])
        self.assertEqual(output["path"], "/home")
        self.assertEqual(output["label"], "data")

    def test_label_missing_on_additional_disk(self):
        volume = {"Name": "spool", "Mountpoint": "/x/_data", "Options": {"device": "/srv/data/nethvoice1/spool/_data"}}
        filesystems = {
            "/srv/data/nethvoice1/spool/_data": {"target": "/srv/data", "size": 100, "used": 1, "avail": 99},
        }
        output, _ = self.run_script([{"path": "/srv/data", "label": ""}], volume, filesystems)
        self.assertTrue(output["additional_disk"])
        self.assertEqual(output["label"], "")


if __name__ == "__main__":
    unittest.main()
