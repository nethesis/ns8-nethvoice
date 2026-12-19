"""Regression checks for PBX update isolation and safe service restarts."""
import os
from pathlib import Path
import subprocess
import sys

import pytest


ROOT = Path(__file__).resolve().parents[2]


def test_agent_install_failure_does_not_skip_core_updates(tmp_path):
    empty = tmp_path / 'empty.php'
    empty.write_text('<?php')
    source = (ROOT / 'freepbx/initdb.d/update.php').read_text()
    source = source.replace("include_once '/etc/freepbx_db.conf';", '')
    for name in ('Schema', 'RuntimeAccounts'):
        source = source.replace(f"'/var/www/html/freepbx/rest/lib/agents/{name}.php'", repr(str(empty)))
    source = source.replace("'/var/www/html/freepbx/rest/lib/libParamUrls.php'",
                            repr(str(ROOT / 'freepbx/var/www/html/freepbx/rest/lib/libParamUrls.php')))
    update = tmp_path / 'update.php'
    update.write_text(source)
    driver = tmp_path / 'driver.php'
    driver.write_text('''<?php
namespace NethVoice\\Agents {
    class Schema { public static function install($db) { throw new \\RuntimeException('synthetic_agent_failure'); } }
    class RuntimeAccounts { public static function install() {} }
}
namespace {
    class Statement {
        public function execute($args=[]) { return true; }
        public function fetchColumn() { return 0; }
        public function fetchAll($mode) { return []; }
        public function fetch($mode) { return false; }
        public function rowCount() { return 0; }
        public function closeCursor() { return true; }
    }
    class Database {
        public array $queries=[];
        public function prepare($sql) { $this->queries[]=$sql; return new Statement(); }
        public function query($sql) { return $this->prepare($sql); }
        public function exec($sql) { $this->queries[]=$sql; return 0; }
    }
    $db=new Database();
    include __DIR__.'/update.php';
    assert(count(array_filter($db->queries,fn($sql)=>str_contains($sql,'required_tables')))===1);
    echo 'all core updates completed';
}
''')
    result = subprocess.run(['php', '-d', 'zend.assertions=1', '-d', 'assert.exception=1', str(driver)],
                            capture_output=True, text=True)
    assert result.returncode == 0, result.stderr
    assert 'all core updates completed' in result.stdout
    assert 'Agents\\Schema::install' not in source and 'Agents\\RuntimeAccounts::install' not in source


@pytest.mark.parametrize('mode,status', [('busy_then_idle', 0), ('unavailable', 1), ('invalid', 1)])
def test_wait_only_never_restarts_services_or_assumes_failed_queries_are_idle(tmp_path, mode, status):
    stub = tmp_path / 'podman'
    stub.write_text(f'''#!{sys.executable}
import os
from pathlib import Path
mode=os.environ['TEST_MODE']
if mode=='unavailable':
    raise SystemExit(1)
if mode=='invalid':
    print('unknown active calls')
else:
    counter=Path(os.environ['TEST_COUNTER'])
    count=int(counter.read_text()) if counter.exists() else 0
    counter.write_text(str(count+1))
    print(str(1 if count==0 else 0)+' active calls')
''')
    stub.chmod(0o755)
    (tmp_path / 'sleep').write_text('#!/bin/sh\nexit 0\n')
    (tmp_path / 'sleep').chmod(0o755)
    (tmp_path / 'systemctl').write_text('#!/bin/sh\ntouch "$TEST_RESTARTED"\n')
    (tmp_path / 'systemctl').chmod(0o755)
    env = dict(os.environ, PATH=str(tmp_path) + os.pathsep + os.environ['PATH'],
               TEST_COUNTER=str(tmp_path / 'attempts'), TEST_RESTARTED=str(tmp_path / 'restarted'), TEST_MODE=mode)
    result = subprocess.run(['bash', str(ROOT / 'imageroot/bin/restart-services-when-convenient'), '--wait-only'],
                            env=env, capture_output=True, text=True, timeout=5)
    assert result.returncode == status, result.stderr
    assert not (tmp_path / 'restarted').exists()


def test_agents_library_is_not_served_over_http():
    import re
    config = (ROOT / 'freepbx/etc/apache2/sites-enabled/000-default.conf').read_text()
    blocks = re.findall(r'<DirectoryMatch "([^"]+)">\s*Require all denied\s*</DirectoryMatch>', config)
    agents = [re.compile(block) for block in blocks if 'lib/agents' in block]
    assert len(agents) == 1
    denied = agents[0]
    for path in ('/var/www/html/freepbx/rest/lib/agents', '/var/www/html/freepbx/rest/lib/agents/',
                 '/var/www/html/freepbx/rest/lib/agents/contracts/', '/var/www/html/freepbx/rest/lib/agents/schema'):
        assert denied.search(path), path
    for path in ('/var/www/html/freepbx/rest/lib/agentsx/', '/var/www/html/freepbx/rest/'):
        assert not denied.search(path), path
    # The whole REST library is denied too; the REST entry point stays reachable
    assert any(re.search(block, '/var/www/html/freepbx/rest/lib/') for block in blocks)
    for path in ('/var/www/html/freepbx/rest/', '/var/www/html/freepbx/rest'):
        assert not any(re.search(block, path) for block in blocks), path
    library = ROOT / 'freepbx/var/www/html/freepbx/rest/lib/agents'
    assert (library / 'contracts').is_dir() and (library / 'schema').is_dir()
