# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
from html.parser import HTMLParser
import os
from pathlib import Path
import subprocess
import tempfile
import time
import unittest

ROOT = Path(__file__).resolve().parents[2]


class FreepbxInitTest(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        (self.root / 'custom').mkdir()
        self.calls = self.root / 'calls'
        stub = self.root / 'stub'
        stub.write_text('''#!/bin/bash
echo "$(basename "$0") $*" >> "$TEST_CALLS"
case "$(basename "$0")" in
asterisk) echo 'Asterisk 22';;
fwconsole)
    if [[ "$*" == 'userman --syncall '* && -n "${TEST_SYNC_GATE:-}" ]]; then
        touch "$TEST_SYNC_GATE.entered"
        until test -f "$TEST_SYNC_GATE"; do /bin/sleep 0.05; done
    fi;;
su)
    if test -f "$TEST_READY"; then exit "${TEST_POST_SYNC_RELOAD_EXIT:-0}"; fi
    exit "${TEST_RELOAD_EXIT:-0}";;
curl)
    if [[ "$*" == *'/admin/reload/profiles' ]]; then exit "${TEST_MIDDLEWARE_EXIT:-0}"; fi
    count_file="$TEST_CALLS.curl-count"
    count=0
    if test -f "$count_file"; then read -r count < "$count_file"; fi
    echo "$((++count))" > "$count_file"
    if [[ "${TEST_TANCREDI_DOWN:-0}" == 1 ]]; then printf 000; exit 7; fi
    if ((count <= ${TEST_TANCREDI_FAILURES:-0})); then printf 503; else printf 403; fi;;
php)
    if [[ "${*: -2}" == 'ma list' ]]; then
        [[ "$*" == *'FreePBX::View()->setLanguage("en_US")'* ]] || exit 2
        list_count_file="$TEST_CALLS.list-count"
        list_count=0
        if test -f "$list_count_file"; then read -r list_count < "$list_count_file"; fi
        echo "$((++list_count))" > "$list_count_file"
        if ((list_count <= ${TEST_MODULE_LIST_FAILURES:-0})); then
            echo 'Whoops\\Exception\\ErrorException: Undefined property: FreePBX::$Config'
            exit 255
        fi
        printf '%s\\n' "${TEST_MODULE_LIST-'| core | 17.0 | Disabled |'}"
        exit "${TEST_MODULE_LIST_EXIT:-0}"
    fi
    if [[ "$*" == *'SELECT id FROM devices WHERE tech = ?'* ]]; then
        printf '%s' "${TEST_LEGACY_EXTENSIONS:-}"
        exit 0
    fi
    if [[ "$*" == *phonesRpsResetHelper* && -n "${TEST_RPS_GATE:-}" ]]; then
        touch "$TEST_RPS_GATE.entered"
        until test -f "$TEST_RPS_GATE"; do /bin/sleep 0.05; done
    fi
    cat >/dev/null;;
esac
if [[ "$(basename "$0") $*" == "${TEST_FAILURE:-}" ]]; then exit 1; fi
''')
        stub.chmod(0o755)
        for name in ['asterisk', 'fwconsole', 'su', 'php', 'ionice', 'sleep', 'chmod', 'curl']:
            (self.root / name).symlink_to(stub)
        script = (ROOT / 'freepbx/freepbx_init.sh').read_text()
        script = script.replace('/usr/sbin/asterisk', str(self.root / 'asterisk'))
        script = script.replace('/freepbx_custom_modules', str(self.root / 'custom'))
        helper = '/var/www/html/freepbx/rest/lib/middlewareProfilesReloadHelper.sh'
        script = script.replace(helper, str(ROOT / 'freepbx' / helper.lstrip('/')))
        self.middleware_env = {'NETHVOICE_MIDDLEWARE_PORT': '20038',
                               'NETHVOICE_MIDDLEWARE_SUPER_ADMIN_TOKEN': 'test-token'}
        self.ready = self.root / 'freepbx-ready'
        script = script.replace('/var/run/nethvoice/freepbx-ready', str(self.ready))
        script = script.replace('/var/run/nethvoice/freepbx-failed', str(self.root / 'freepbx-failed'))
        self.script = self.root / 'init.sh'
        # Wait for background stubs so their logs are complete.
        self.script.write_text(script + '\nwait\n')

    def run_init(self, **extra):
        result = subprocess.run(['bash', str(self.script)],
                                env=dict(os.environ, PATH=str(self.root) + ':' + os.environ['PATH'],
                                         TEST_CALLS=str(self.calls), TEST_READY=str(self.ready),
                                         TANCREDIPORT='20001', **self.middleware_env, **extra),
                                capture_output=True, text=True, timeout=20)
        return result, self.calls.read_text()

    def test_installs_modules_then_reloads_without_restarting_asterisk(self):
        result, calls = self.run_init(TEST_LEGACY_EXTENSIONS='1201,1202')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertLess(calls.index('fwconsole moduleadmin --skipchown install core'), calls.index('su asterisk'))
        trunk_conversion = calls.index('php /convert-legacy-sip-trunks.php')
        extension_conversion = calls.index('fwconsole convert2pjsip --range 1201,1202')
        self.assertLess(calls.index('fwconsole moduleadmin --skipchown install core'), trunk_conversion)
        self.assertLess(trunk_conversion, extension_conversion)
        self.assertLess(extension_conversion, calls.index('fwconsole userman --syncall'))
        self.assertLess(extension_conversion, calls.index('su asterisk'))
        self.assertNotIn('core restart', calls)
        self.assertNotIn('HTTPTLSBINDADDRESS', calls)
        self.assertTrue(self.ready.exists())

    def test_skips_extension_conversion_when_no_legacy_devices_remain(self):
        result, calls = self.run_init()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertNotIn('fwconsole convert2pjsip', calls)
        self.assertTrue(self.ready.exists())

    def test_selects_modules_using_exact_names_and_full_status(self):
        result, calls = self.run_init(TEST_MODULE_LIST="""| Module | Version | Status |
| framework | 17.0 | Enabled |
| core | 17.0 | Disabled; Pending upgrade to 17.1 |
| pm2 | | Not Installed (Locally available) |
| queues-extra | | Disabled |
| nethhotel | 1.0 | Enabled |""")
        self.assertEqual(result.returncode, 0, result.stderr)
        installs = [line.split()[-1] for line in calls.splitlines()
                    if line.startswith('fwconsole moduleadmin --skipchown install ')]
        self.assertEqual(installs, ['pm2', 'core'])
        self.assertIn('Removing obsolete module nethhotel', result.stdout)
        self.assertTrue(self.ready.exists())

    def test_uninstalls_broken_endpointman_before_reload(self):
        result, calls = self.run_init(TEST_MODULE_LIST='| endpointman | 13.0 | Broken |')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertLess(calls.index('fwconsole moduleadmin uninstall endpointman'),
                        calls.index('su asterisk'))
        self.assertNotIn('installing module endpointman', result.stdout.lower())

    def test_installs_hotel_module_once_when_enabled(self):
        result, calls = self.run_init(NETHVOICE_HOTEL='True',
                                      TEST_MODULE_LIST='| nethhotel | | Not Installed (Locally available) |')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(calls.count('fwconsole moduleadmin --skipchown install nethhotel'), 1)
        self.assertNotIn('Removing obsolete module nethhotel', result.stdout)

    def test_module_listing_is_retried_once(self):
        # A bootstrap that deletes a deprecated setting dies once; the
        # second listing gives the inventory, so enabled modules are skipped
        # and obsolete ones are still removed.
        result, calls = self.run_init(TEST_MODULE_LIST_FAILURES='1',
                                      TEST_MODULE_LIST="""| framework | 17.0 | Enabled |
| nethhotel | 1.0 | Enabled |""")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertNotIn('Could not list the FreePBX modules', result.stderr)
        self.assertNotIn('fwconsole moduleadmin --skipchown install framework', calls)
        self.assertIn('Removing obsolete module nethhotel', result.stdout)
        self.assertTrue(self.ready.exists())

    def test_failed_module_listing_installs_every_module(self):
        # Without an inventory, install every module and remove the obsolete
        # ones, as before the listing became fatal.
        result, calls = self.run_init(TEST_MODULE_LIST_FAILURES='2',
                                      TEST_MODULE_LIST='| framework | 17.0 | Enabled |')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(calls.count(' -- ma list'), 2)
        self.assertIn('Could not list the FreePBX modules', result.stderr)
        self.assertIn('fwconsole moduleadmin --skipchown install framework', calls)
        self.assertIn('fwconsole moduleadmin --skipchown install core', calls)
        self.assertIn('Removing obsolete module nethhotel', result.stdout)
        self.assertTrue(self.ready.exists())
        self.assertFalse((self.root / 'freepbx-failed').exists())

    def test_failed_reload_stops_remaining_initialization(self):
        result, calls = self.run_init(TEST_RELOAD_EXIT='1')
        self.assertEqual(result.returncode, 1)
        self.assertNotIn('fwconsole userman --syncall', calls)
        self.assertNotIn('phonesRpsResetHelper', calls)
        self.assertNotIn('core restart', calls)
        self.assertFalse(self.ready.exists())
        self.assertTrue((self.root / "freepbx-failed").exists())

    def test_module_install_failure_stops_initialization(self):
        result, calls = self.run_init(TEST_FAILURE='fwconsole moduleadmin --skipchown install core')
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertNotIn('su asterisk', calls)
        self.assertNotIn('fwconsole userman --syncall', calls)
        self.assertNotIn('phonesRpsResetHelper', calls)
        self.assertNotIn('slow_database_updates.php', calls)
        self.assertFalse(self.ready.exists())
        self.assertTrue((self.root / 'freepbx-failed').exists())

    def test_failed_sync_preserves_readiness_and_skips_second_reload(self):
        result, calls = self.run_init(TEST_FAILURE='fwconsole userman --syncall --force --lock-timeout=60 --verbose')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('FreePBX user sync failed (exit 1)', result.stderr)
        self.assertEqual(calls.count('su asterisk'), 1)
        self.assertNotIn('/admin/reload/profiles', calls)
        self.assertTrue(self.ready.exists())
        self.assertFalse((self.root / 'freepbx-failed').exists())

    def test_failed_post_sync_reload_preserves_readiness(self):
        result, calls = self.run_init(TEST_POST_SYNC_RELOAD_EXIT='7')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('FreePBX post-sync reload failed (exit 7)', result.stderr)
        self.assertEqual(calls.count('su asterisk'), 2)
        self.assertNotIn('/admin/reload/profiles', calls)
        self.assertTrue(self.ready.exists())
        self.assertFalse((self.root / 'freepbx-failed').exists())

    def test_failed_middleware_refresh_preserves_readiness(self):
        result, calls = self.run_init(TEST_MIDDLEWARE_EXIT='22')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('FreePBX post-sync middleware refresh failed (exit 22)', result.stderr)
        self.assertIn('/admin/reload/profiles', calls)
        self.assertTrue(self.ready.exists())
        self.assertFalse((self.root / 'freepbx-failed').exists())

    def test_optional_step_failures_do_not_skip_final_initialization(self):
        for command in ['ionice -c2 -n7 nice -n 10 fwconsole chown --module=framework',
                        'php /convert-legacy-sip-trunks.php',
                        'fwconsole convert2pjsip --range 1201',
                        'php /var/www/html/freepbx/rest/lib/phonesRpsResetHelper.php --host-changed']:
            with self.subTest(command=command):
                self.calls.unlink(missing_ok=True)
                result, calls = self.run_init(TEST_FAILURE=command, TEST_LEGACY_EXTENSIONS='1201')
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertIn(command, calls)
                self.assertIn('fwconsole userman --syncall --force --lock-timeout=60 --verbose', calls)
                self.assertIn('su asterisk', calls)
                self.assertIn('phonesRpsResetHelper', calls)
                self.assertIn('slow_database_updates.php', calls)
                self.assertTrue(self.ready.exists())

    def test_rps_waits_for_tancredi(self):
        result, calls = self.run_init(TEST_TANCREDI_FAILURES='2')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(calls.count('/tancredi/api/v1/phones'), 3)
        self.assertIn('http://127.0.0.1:20001/tancredi/api/v1/phones', calls)
        self.assertLess(calls.rindex('/tancredi/api/v1/phones'), calls.index('phonesRpsResetHelper'))
        self.assertTrue(self.ready.exists())

    def test_tancredi_timeout_preserves_freepbx_readiness(self):
        result, calls = self.run_init(TEST_TANCREDI_DOWN='1')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(calls.count('/tancredi/api/v1/phones'), 30)
        self.assertNotIn('phonesRpsResetHelper', calls)
        self.assertIn('timed out waiting for Tancredi', result.stderr)
        self.assertTrue(self.ready.exists())
        self.assertFalse((self.root / 'freepbx-failed').exists())

    def check_background_job(self, gate_variable):
        # Run the production script without the test harness's final wait.
        self.script.write_text(self.script.read_text().removesuffix('\nwait\n'))
        gate = self.root / 'release'
        with subprocess.Popen(
                ['bash', str(self.script)], stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                env=dict(os.environ, PATH=str(self.root) + ':' + os.environ['PATH'],
                         TEST_CALLS=str(self.calls), TEST_READY=str(self.ready),
                         TANCREDIPORT='20001', **self.middleware_env, **{gate_variable: str(gate)})) as process:
            try:
                self.assertEqual(process.wait(timeout=10), 0)
                deadline = time.monotonic() + 5
                while not gate.with_suffix('.entered').exists() and time.monotonic() < deadline:
                    time.sleep(0.05)
                self.assertTrue(gate.with_suffix('.entered').exists())
                self.assertTrue(self.ready.exists())
                self.assertFalse((self.root / 'freepbx-failed').exists())
                blocked_calls = self.calls.read_text()
            finally:
                gate.touch()
                if process.poll() is None:
                    process.kill()
                # Background jobs inherit stdout. EOF means they have finished.
                process.communicate(timeout=5)
        return blocked_calls

    def test_blocked_rps_does_not_hold_up_initialization(self):
        self.check_background_job('TEST_RPS_GATE')

    def test_blocked_sync_reloads_after_initialization(self):
        blocked_calls = self.check_background_job('TEST_SYNC_GATE')
        self.assertEqual(blocked_calls.count('su asterisk'), 1)
        self.assertNotIn('/admin/reload/profiles', blocked_calls)
        self.assertLess(blocked_calls.index('su asterisk'), blocked_calls.index('fwconsole userman'))
        calls = self.calls.read_text()
        self.assertEqual(calls.count('fwconsole userman'), 1)
        self.assertEqual(calls.count('su asterisk'), 2)
        self.assertLess(calls.rindex('su asterisk'), calls.index('/admin/reload/profiles'))

    def test_wizard_refresh_waits_once_and_reloads_after_sync(self):
        helper = ROOT / 'freepbx/var/www/html/freepbx/rest/lib/middlewareProfilesReloadHelper.sh'
        script = self.root / helper.name
        script.write_text(helper.read_text().replace('/var/run/nethvoice/', str(self.root) + '/'))
        gate = self.root / 'sync-gate'
        env = dict(os.environ, PATH=str(self.root) + ':' + os.environ['PATH'],
                   TEST_CALLS=str(self.calls), TEST_SYNC_GATE=str(gate), **self.middleware_env)
        command = ['bash', str(script), '--sync-users']

        with subprocess.Popen(command, env=env) as refresh:
            try:
                deadline = time.monotonic() + 5
                while not gate.with_suffix('.entered').exists() and time.monotonic() < deadline:
                    time.sleep(0.05)
                self.assertTrue(gate.with_suffix('.entered').exists())

                subprocess.run(command, env=env, timeout=3)
                calls = self.calls.read_text()
                self.assertEqual(calls.count('fwconsole userman --syncall'), 1)
                self.assertIn('fwconsole userman --syncall --force --lock-timeout=60', calls)
                self.assertNotIn('/admin/reload/profiles', calls)
            finally:
                gate.touch()
            self.assertEqual(refresh.wait(timeout=5), 0)

        self.assertEqual(self.calls.read_text().count('/admin/reload/profiles'), 1)
        subprocess.run(command, env=env, timeout=5, check=True)
        self.assertEqual(self.calls.read_text().count('/admin/reload/profiles'), 2)


if __name__ == '__main__':
    unittest.main()


class FreepbxAdminBrandingTest(unittest.TestCase):
    def render(self, environment):
        source = (ROOT / 'freepbx/freepbx_init.sh').read_text()
        section = source[source.index('freepbx_admin_brand_name='):source.index('php /apply-instance-bindings.php ||')]
        with tempfile.TemporaryDirectory() as directory:
            database = Path(directory, 'db.php')
            database.write_text('''<?php
class Statement { public function __construct(private string $file) {}
    public function execute(array $values) { file_put_contents($this->file, $values[':keyword'] . '=' . $values[':value'] . "\\n", FILE_APPEND); } }
$db = new class(getenv('TEST_SETTINGS')) { public function __construct(private string $file) {}
    public function prepare($sql) { return new Statement($this->file); } };
''')
            settings = Path(directory, 'settings')
            section = section.replace('/etc/freepbx_db.conf', str(database))
            env = {key: value for key, value in os.environ.items()
                   if not key.startswith(('WIZARD_', 'BRAND_', 'LOGIN_', 'FAVICON_', 'FREEPBX_ADMIN_'))}
            env.update(environment, TEST_SETTINGS=str(settings))
            result = subprocess.run(['bash', '-eu', '-c', section], env=env, capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            return dict(line.split('=', 1) for line in settings.read_text().splitlines())

    def test_custom_urls_are_written(self):
        settings = self.render({'FREEPBX_ADMIN_LOGO_URL': 'https://example.test/logo.svg',
                                'FREEPBX_ADMIN_FAVICON_URL': 'https://example.test/favicon.png'})
        self.assertEqual(settings['BRAND_IMAGE_TANGO_LEFT'], 'https://example.test/logo.svg')
        self.assertEqual(settings['BRAND_IMAGE_FAVICON'], 'https://example.test/favicon.png')

    def test_empty_urls_restore_the_image_defaults(self):
        settings = self.render({'FREEPBX_ADMIN_LOGO_URL': '', 'FREEPBX_ADMIN_FAVICON_URL': ''})
        self.assertEqual(settings['BRAND_IMAGE_TANGO_LEFT'], 'brand/nethvoice.png')
        self.assertEqual(settings['BRAND_IMAGE_FAVICON'], 'brand/nethvoice.ico')

    def admin_pages(self, settings):
        return {
            'menu': '<a class="navbar-brand" href="#"><img src="' + settings['BRAND_IMAGE_TANGO_LEFT'] + '" alt="'
                    + settings['BRAND_FREEPBX_ALT_LEFT'] + '" title="' + settings['BRAND_FREEPBX_ALT_LEFT']
                    + '" id="MENU_BRAND_IMAGE_TANGO_LEFT" /></a>',
            'header': '<html><head><title>' + settings['BRAND_TITLE'] + '</title><link rel="shortcut icon" href="'
                      + settings['BRAND_IMAGE_FAVICON'] + '"></head>',
            'footer': '<p>' + settings['DASHBOARD_FREEPBX_BRAND'] + ' requires a new browser</p><script>\n'
                      '    console.log(("%c%s"), "color: green; font-size: large","'
                      + settings['DASHBOARD_FREEPBX_BRAND'] + '");\n'
                      '    console.log(("Thankyou for using %s"),"' + settings['DASHBOARD_FREEPBX_BRAND'] + '");\n'
                      '</script>',
        }

    def parse(self, page):
        parser = AdminPageParser()
        parser.feed(page)
        parser.close()
        return parser

    def assert_safe_admin_pages(self, brand, logo='https://example.test/logo.svg'):
        settings = self.render({'WIZARD_BRAND_NAME': brand, 'FREEPBX_ADMIN_LOGO_URL': logo,
                                'FREEPBX_ADMIN_FAVICON_URL': logo})
        pages = self.admin_pages(settings)
        menu = self.parse(pages['menu'])
        self.assertEqual(menu.tags, ['a', 'img'])
        self.assertEqual(menu.attributes[1], {'src': logo, 'alt': brand, 'title': brand,
                                              'id': 'MENU_BRAND_IMAGE_TANGO_LEFT'})
        header = self.parse(pages['header'])
        self.assertEqual(header.tags, ['html', 'head', 'title', 'link'])
        self.assertEqual(header.text['title'], brand + ' Administration')
        self.assertEqual(header.attributes[3]['href'], logo)
        footer = self.parse(pages['footer'])
        self.assertEqual(footer.tags, ['p', 'script'])
        self.assertEqual(footer.text['p'], brand + ' requires a new browser')
        script = footer.text['script']
        value = settings['DASHBOARD_FREEPBX_BRAND']
        self.assertEqual(script.count('"'), 10)
        for character in '"\\<>\n\r':
            self.assertNotIn(character, value)
        self.assertIn('"' + value + '"', script)
        return settings

    def test_brand_name_cannot_inject_markup_or_script(self):
        for brand in ('Acme" onerror="alert(1)', "Acme' onerror='alert(1)", 'Acme</title><script>alert(1)</script>',
                      'Acme");alert(1);//', 'Acme</script><script>alert(1)</script>', 'Acme\\");alert(1);//'):
            with self.subTest(brand=brand):
                self.assert_safe_admin_pages(brand)

    def test_logo_url_cannot_break_out_of_its_attribute(self):
        self.assert_safe_admin_pages('Acme', 'https://example.test/logo.svg?a=1&b="2" onerror="alert(1)')

    def test_common_brand_names_render_unchanged(self):
        for brand in ("D'Angelo & Figli", 'Società Telefonica Àèìòù', 'R&D "Voce" Srl', 'NethVoice'):
            with self.subTest(brand=brand):
                settings = self.assert_safe_admin_pages(brand)
                self.assertEqual(settings['DASHBOARD_FREEPBX_BRAND'], brand.replace('"', '&quot;'))

    def test_brand_name_without_a_value_falls_back_to_nethvoice(self):
        settings = self.render({})
        self.assertEqual(settings['BRAND_TITLE'], 'NethVoice Administration')
        self.assertEqual(settings['DASHBOARD_FREEPBX_BRAND'], 'NethVoice')
        self.assertEqual(settings['BRAND_FREEPBX_ALT_LEFT'], 'NethVoice')


class AdminPageParser(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.tags = []
        self.attributes = []
        self.text = {}
        self.current = None

    def handle_starttag(self, tag, attrs):
        self.tags.append(tag)
        self.attributes.append(dict(attrs))
        self.current = tag

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)

    def handle_endtag(self, tag):
        self.current = None

    def handle_data(self, data):
        if self.current:
            self.text[self.current] = self.text.get(self.current, '') + data
