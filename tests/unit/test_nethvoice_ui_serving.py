# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
ENTRYPOINT = (ROOT / 'freepbx/entrypoint.sh').read_text()
VHOST = (ROOT / 'freepbx/etc/apache2/sites-enabled/000-default.conf').read_text()
UI_CONF = (ROOT / 'freepbx/etc/apache2/conf-available/nethvoice-ui.conf').read_text()
CONTAINERFILE = (ROOT / 'freepbx/Containerfile').read_text()
UI_ROOT = '/var/www/html/freepbx/nethvoice-ui'
INDEX = ROOT / 'freepbx/nethvoice-ui/index.html'
FREEPBX_SERVICE = (ROOT / 'imageroot/systemd/user/freepbx.service').read_text()


def wizard_alias_pattern():
    block = ENTRYPOINT.split('cat > /etc/apache2/sites-available/wizard.conf <<EOF\n', 1)[1].split('\nEOF', 1)[0]
    rendered = subprocess.run(['bash', '-c', f'cat <<EOF\n{block}\nEOF'],
                              capture_output=True, text=True, check=True).stdout.strip()
    directive, pattern, target = rendered.split(' ')
    assert directive == 'AliasMatch'
    return re.compile(pattern), target


class LegacyWizardAliasTest(unittest.TestCase):
    def setUp(self):
        self.pattern, self.target = wizard_alias_pattern()

    def test_legacy_wizard_keeps_its_paths(self):
        for path in ['/index.html', '/scripts/custom.js', '/images/brand.svg', '/pbxx/app.js', '/nethvoice/']:
            with self.subTest(path=path):
                self.assertIsNotNone(self.pattern.match(path))
        self.assertEqual(self.target, '/var/www/html/freepbx/wizard/$1')

    def test_new_ui_and_freepbx_paths_are_left_to_their_own_rules(self):
        for path in ['/pbx', '/pbx/', '/pbx/users/groups', '/pbx/assets/index.js',
                     '/freepbx/rest/users', '/freepbx/admin/config.php']:
            with self.subTest(path=path):
                self.assertIsNone(self.pattern.match(path))


class RestInternalsDeniedTest(unittest.TestCase):
    """Libraries, tools and tests of the REST API are never served as URLs."""

    REST = '/var/www/html/freepbx/rest'

    def denied(self, path):
        for pattern in re.findall(r'<DirectoryMatch "([^"]+)">\s*Require all denied', VHOST):
            if re.search(pattern, path):
                return True
        return False

    def test_libraries_tools_and_tests_are_denied(self):
        for path in ['lib/domainAdminsSync.php', 'lib/csvimport.php', 'lib/libAdmins.php', 'lib/',
                     'lib/agents/x.php', 'tools/README.md', 'test/test.php', 'api-v2/openapi.yaml']:
            with self.subTest(path=path):
                self.assertTrue(self.denied(f'{self.REST}/{path}'))

    def test_the_api_and_the_mac_vendor_map_stay_reachable(self):
        for path in ['index.php', 'openapi.yaml', 'library/x', 'testauth']:
            with self.subTest(path=path):
                self.assertFalse(self.denied(f'{self.REST}/{path}'))
        # fetched by the previous wizard (phoneservice.js)
        self.assertRegex(VHOST, r'<Location "/freepbx/rest/lib/macAddressMap.json">\s*Require all granted')


class NewUiVirtualHostTest(unittest.TestCase):
    def test_bare_path_redirects_to_the_application(self):
        block = UI_CONF.split('<LocationMatch "^/pbx$">', 1)[1].split('</LocationMatch>', 1)[0]
        self.assertIn('%{HTTP:X-Forwarded-Host}/pbx/', block)

    def test_application_is_aliased_with_history_fallback(self):
        self.assertIn(f'Alias /pbx {UI_ROOT}', UI_CONF)
        directory = UI_CONF.split(f'<Directory {UI_ROOT}>', 1)[1].split('</Directory>', 1)[0]
        self.assertIn('FallbackResource /pbx/index.html', directory)
        self.assertIn('Options -Indexes', directory)

    def test_the_application_is_only_in_the_optional_snippet(self):
        for directive in ('Alias /pbx', 'FallbackResource', 'nethvoice-ui>', '/nethvoice/'):
            self.assertNotIn(directive, VHOST)
        self.assertNotIn('/nethvoice/', UI_CONF)
        self.assertIn('Redirect 404 /freepbx/nethvoice-ui\n', VHOST)
        self.assertIn('COPY etc/apache2/conf-available/nethvoice-ui.conf /etc/apache2/conf-available/nethvoice-ui.conf\n',
                      CONTAINERFILE)

    def test_entry_point_and_runtime_config_are_revalidated(self):
        directory = UI_CONF.split(f'<Directory {UI_ROOT}>', 1)[1].split('</Directory>', 1)[0]
        files = directory.split('<FilesMatch "', 1)[1].split('">', 1)[0]
        self.assertIsNotNone(re.match(files, 'index.html'))
        self.assertIsNotNone(re.match(files, 'config.json'))
        self.assertIsNone(re.match(files, 'index-abc123.js'))
        self.assertIn('Cache-Control "no-cache"', directory)


class NewUiImageTest(unittest.TestCase):
    def test_bundle_is_built_from_the_lockfile_and_copied_where_apache_serves_it(self):
        self.assertIn('AS nethvoice-ui-builder', CONTAINERFILE)
        self.assertIn('npm ci', CONTAINERFILE.split('AS nethvoice-ui-builder', 1)[1].split('\nFROM ', 1)[0])
        self.assertIn(f'COPY --from=nethvoice-ui-builder --chown=asterisk:asterisk /build/nethvoice-ui/dist {UI_ROOT}',
                      CONTAINERFILE)

    def test_base_path_matches_the_alias(self):
        vite_config = (ROOT / 'freepbx/nethvoice-ui/vite.config.ts').read_text()
        self.assertIn("const BASE = '/pbx/'", vite_config)


class NewUiToggleTest(unittest.TestCase):
    """The /pbx snippet is enabled at container start only when the
    NethVoice administrator is set."""

    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        (self.root / 'conf-available').mkdir()
        (self.root / 'conf-enabled').mkdir()
        (self.root / 'conf-available/nethvoice-ui.conf').write_text(UI_CONF)
        start = ENTRYPOINT.index('# The new administration interface exists only')
        end = ENTRYPOINT.index('wizard_brand_name="${WIZARD_BRAND_NAME-}"')
        self.block = ENTRYPOINT[start:end].replace('/etc/apache2/', str(self.root) + '/')
        self.assertNotIn('/etc/', self.block)

    def run_block(self, **environment):
        clean = {key: value for key, value in os.environ.items() if not key.startswith('NETHVOICE')}
        result = subprocess.run(['bash', '-euo', 'pipefail', '-c', self.block], env=dict(clean, **environment),
                                capture_output=True, text=True, timeout=10)
        self.assertEqual(result.returncode, 0, result.stderr)
        return self.root / 'conf-enabled/nethvoice-ui.conf'

    def test_disabled_without_administrator(self):
        self.assertFalse(self.run_block().exists())
        self.assertFalse(self.run_block(NETHVOICE_ADMIN_USER='').exists())

    def test_enabled_with_administrator_and_idempotent(self):
        for _ in range(2):
            link = self.run_block(NETHVOICE_ADMIN_USER='Mario.Rossi')
            self.assertTrue(link.is_symlink())
            self.assertEqual(link.read_text(), UI_CONF)
        self.assertFalse(self.run_block().exists())
        self.assertFalse(self.run_block().exists())


class LegacyWizardNewInterfaceFlagTest(unittest.TestCase):
    def render(self, **environment):
        start = ENTRYPOINT.index('cat > /var/www/html/freepbx/wizard/scripts/custom.js <<EOF')
        end = ENTRYPOINT.index('\nEOF\n', start) + len('\nEOF\n')
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        script = ENTRYPOINT[start:end].replace('/var/www/html/freepbx/wizard/scripts/', directory.name + '/')
        clean = {key: value for key, value in os.environ.items() if not key.startswith('NETHVOICE')}
        prelude = 'js_string() { printf "%s" "\'$1\'"; }\n'
        result = subprocess.run(['bash', '-euo', 'pipefail', '-c', prelude + script],
                                env=dict(clean, NETHVOICESECRETKEY='key', wizard_brand_name='', **environment),
                                capture_output=True, text=True, timeout=10)
        self.assertEqual(result.returncode, 0, result.stderr)
        return (Path(directory.name) / 'custom.js').read_text()

    def test_flag_is_a_javascript_boolean(self):
        self.assertIn('  NEW_INTERFACE_ENABLED: false\n', self.render())
        self.assertIn('  NEW_INTERFACE_ENABLED: false\n', self.render(NETHVOICE_ADMIN_USER=''))
        self.assertIn('  NEW_INTERFACE_ENABLED: true\n', self.render(NETHVOICE_ADMIN_USER="O'Brien </script>"))
        self.assertNotIn('Brien', self.render(NETHVOICE_ADMIN_USER="O'Brien"))

    def test_the_wizard_links_the_new_interface_only_when_enabled(self):
        wizard = ROOT / 'freepbx/wizard-ui/app'
        self.assertIn('<li class="new-interface-item" ng-if="showNewInterfaceLink()">', (wizard / 'index.html').read_text())
        self.assertIn('<a href="/pbx/" class="btn btn-primary btn-sm new-interface-btn" id="new-interface">', (wizard / 'index.html').read_text())
        init = (wizard / 'scripts/controllers/init.js').read_text()
        self.assertIn('customConfig.NEW_INTERFACE_ENABLED === true', init)


@unittest.skipUnless(shutil.which('php'), 'php is required to render the runtime configuration')
class RuntimeConfigTest(unittest.TestCase):
    def render(self, **environment):
        start = ENTRYPOINT.index('wizard_brand_name="${WIZARD_BRAND_NAME-}"')
        end = ENTRYPOINT.index('# Write wizard and restapi configuration')
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        output = Path(directory.name) / 'config.json'
        self.index = Path(directory.name) / 'index.html'
        shutil.copy(INDEX, self.index)
        script = ENTRYPOINT[start:end].replace(UI_ROOT, directory.name)
        clean = {key: value for key, value in os.environ.items()
                 if not key.startswith(('WIZARD_', 'BRAND_', 'NETHCTI_')) and not key.endswith('_URL')
                 and key not in ('NETHVOICE_HOST', 'NETHVOICE_UI_NAME', 'TIMEZONE')}
        result = subprocess.run(['bash', '-euo', 'pipefail', '-c', script],
                                env=dict(clean, NETHVOICESECRETKEY='do-not-leak', **environment),
                                capture_output=True, text=True, timeout=10)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stderr, '')
        return output.read_text()

    def test_defaults(self):
        config = json.loads(self.render())
        self.assertEqual(config['BRAND_NAME'], 'NethVoice')
        self.assertEqual(config['NAVBAR_LOGO_URL'], '')
        self.assertTrue(config['BRAND_DOCS'].startswith('https://'))
        self.assertEqual(config['HOSTNAME'], '')
        self.assertEqual(config['INSTANCE_NAME'], '')
        self.assertEqual(config['LOGO_LIGHT_URL'], '')
        self.assertEqual(config['CTI_PRODUCT_NAME'], 'NethVoice CTI')
        self.assertEqual(config['TIMEZONE'], '')
        self.assertEqual(sorted(config), ['BRAND_DOCS', 'BRAND_NAME', 'BRAND_SITE', 'CTI_PRODUCT_NAME',
                                          'FAVICON_URL', 'HOSTNAME', 'INSTANCE_NAME', 'LOGIN_BACKGROUND_URL',
                                          'LOGIN_LOGO_URL', 'LOGO_LIGHT_URL', 'NAVBAR_LOGO_URL', 'TIMEZONE'])

    def test_hostname_comes_from_the_nethvoice_host(self):
        config = json.loads(self.render(NETHVOICE_HOST='voice.example.org'))
        self.assertEqual(config['HOSTNAME'], 'voice.example.org')

    def test_instance_name_comes_from_the_ui_name(self):
        config = json.loads(self.render(NETHVOICE_UI_NAME='Milan "office"'))
        self.assertEqual(config['INSTANCE_NAME'], 'Milan "office"')

    def test_time_zone_comes_from_the_module_configuration(self):
        config = json.loads(self.render(TIMEZONE='Europe/Rome'))
        self.assertEqual(config['TIMEZONE'], 'Europe/Rome')

    def test_freepbx_container_receives_the_module_time_zone(self):
        self.assertIn('    --env=TIMEZONE \\\n', FREEPBX_SERVICE)

    def test_rebranding_values_are_json_encoded(self):
        name = 'Acme "Voice" </script><b>'
        config = json.loads(self.render(WIZARD_BRAND_NAME=name,
                                        WIZARD_LOGIN_LOGO_URL='https://cdn.example.org/logo.svg',
                                        FAVICON_URL='https://cdn.example.org/favicon.ico'))
        self.assertEqual(config['BRAND_NAME'], name)
        self.assertEqual(config['LOGIN_LOGO_URL'], 'https://cdn.example.org/logo.svg')
        self.assertEqual(config['NAVBAR_LOGO_URL'], 'https://cdn.example.org/logo.svg')
        self.assertEqual(config['FAVICON_URL'], 'https://cdn.example.org/favicon.ico')

    def test_light_background_logo_is_published_beside_the_single_logo(self):
        config = json.loads(self.render(WIZARD_LOGIN_LOGO_URL='https://cdn.example.org/on-dark.svg',
                                        WIZARD_LOGO_LIGHT_URL='https://cdn.example.org/on-light.svg'))
        self.assertEqual(config['NAVBAR_LOGO_URL'], 'https://cdn.example.org/on-dark.svg')
        self.assertEqual(config['LOGIN_LOGO_URL'], 'https://cdn.example.org/on-dark.svg')
        self.assertEqual(config['LOGO_LIGHT_URL'], 'https://cdn.example.org/on-light.svg')

    def test_cti_product_name_comes_from_the_cti_configuration(self):
        name = "L'Azienda \"Voce\""
        self.assertEqual(json.loads(self.render(NETHCTI_UI_PRODUCT_NAME=name))['CTI_PRODUCT_NAME'], name)
        self.assertEqual(json.loads(self.render(NETHCTI_UI_PRODUCT_NAME=''))['CTI_PRODUCT_NAME'], 'NethVoice CTI')

    def test_entry_page_is_left_as_built_without_rebranding(self):
        self.render()
        self.assertEqual(self.index.read_text(), INDEX.read_text())

    def test_entry_page_shows_the_brand_before_the_runtime_configuration_loads(self):
        self.render(WIZARD_BRAND_NAME='L\'Azienda "Voce" </title><script>',
                    WIZARD_FAVICON_URL='https://cdn.example.org/favicon.ico?v=1&x=2')
        html = self.index.read_text()
        self.assertIn('<title>L&#039;Azienda &quot;Voce&quot; &lt;/title&gt;&lt;script&gt;</title>', html)
        self.assertIn('<link rel="icon" href="https://cdn.example.org/favicon.ico?v=1&amp;x=2" sizes="32x32" />', html)
        self.assertEqual(html.count('<script'), INDEX.read_text().count('<script'))

    def test_entry_page_keeps_the_default_favicon_for_unsafe_urls(self):
        for favicon in ('javascript:alert(1)', 'https://cdn.example.org/a"onload="x', '/local/favicon.ico'):
            with self.subTest(favicon=favicon):
                self.render(WIZARD_BRAND_NAME='Acme', WIZARD_FAVICON_URL=favicon)
                self.assertIn('<link rel="icon" href="/pbx/favicon.ico" sizes="32x32" />',
                              self.index.read_text())

    def test_entry_page_writes_dollar_and_backslash_sequences_literally(self):
        self.render(WIZARD_BRAND_NAME='Acme $0 \\1 ${1}', WIZARD_FAVICON_URL='https://cdn.example.org/f$0.ico')
        html = self.index.read_text()
        self.assertIn('<title>Acme $0 \\1 ${1}</title>', html)
        self.assertIn('<link rel="icon" href="https://cdn.example.org/f$0.ico" sizes="32x32" />', html)

    def test_shared_secret_is_never_published(self):
        self.assertNotIn('do-not-leak', self.render())


if __name__ == '__main__':
    unittest.main()
