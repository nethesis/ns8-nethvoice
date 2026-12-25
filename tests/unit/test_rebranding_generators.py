#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

import json
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
NAME = 'L\'Azienda "Voce" \\ </script>'
URL = 'https://cdn.example.org/logo.svg?v=1&x=2'

EVALUATE = '''
const fs = require('fs')
const window = { location: { hostname: 'pbx.example.org', port: '', pathname: '/', protocol: 'https:' } }
eval(fs.readFileSync(process.argv[1], 'utf8'))
console.log(JSON.stringify(typeof customConfig === 'undefined' ? window.CONFIG : customConfig))
'''


def clean_environment(**environment):
    keep = {key: value for key, value in os.environ.items()
            if key in ('PATH', 'HOME', 'LANG', 'LC_ALL', 'TMPDIR')}
    return dict(keep, **environment)


@unittest.skipUnless(shutil.which('node'), 'node is required to evaluate the generated scripts')
class GeneratorTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.dir = Path(directory.name)

    def run_script(self, shell, script, **environment):
        result = subprocess.run([shell, '-c', script], env=clean_environment(**environment),
                                capture_output=True, text=True, timeout=10)
        self.assertEqual(result.returncode, 0, result.stderr)
        return result

    def evaluate(self, path):
        result = subprocess.run(['node', '-e', EVALUATE, str(path)], capture_output=True, text=True, timeout=10)
        self.assertEqual(result.returncode, 0, result.stderr)
        return json.loads(result.stdout)


CTI_ASSETS = {
    'NAVBAR_LOGO_URL': 'navbar_logo.svg',
    'NAVBAR_LOGO_DARK_URL': 'navbar_logo_dark.svg',
    'LOGIN_LOGO_URL': 'login_logo.svg',
    'LOGIN_LOGO_DARK_URL': 'login_logo_dark.svg',
    'FAVICON_URL': 'favicon.ico',
    'LOGIN_BACKGROUND_URL': 'login_background.svg',
}

FAKE_WGET = '''#!/bin/sh
printf "%s\\n" "$@" >> "$(dirname "$0")/wget.log"
while [ $# -gt 0 ]; do
  case "$1" in
    -O) output="$2"; shift ;;
    -*) ;;
    *) url="$1" ;;
  esac
  shift
done
case "$url" in
  *missing*) printf 'partial' > "$output"; exit 1 ;;
  *refused*) exit 4 ;;
esac
[ -e "$(dirname "$0")/public/config/config.production.js" ] && echo "$url" >> "$(dirname "$0")/late.log"
case "$url" in
  *content-type=*) printf '  HTTP/1.1 302 Found\\r\\n  Content-Type: text/html\\r\\n  HTTP/1.1 200 OK\\r\\n  content-type: %s\\r\\n' "${url##*content-type=}" >&2 ;;
esac
printf 'custom %s' "$url" > "$output"
'''

CTI_FILES = {key: key[:-len('_URL')] + '_FILE' for key in CTI_ASSETS}


class CtiEntrypointTest(GeneratorTest):
    def render(self, **environment):
        (self.dir / 'public' / 'config').mkdir(parents=True, exist_ok=True)
        wget = self.dir / 'wget'
        wget.write_text(FAKE_WGET)
        wget.chmod(0o755)
        script = (ROOT / 'nethvoice-cti/entrypoint.sh').read_text()
        script = script.replace('/app/public', str(self.dir / 'public')).replace('/usr/bin/wget', str(wget))
        self.run_script('sh', script, **environment)
        return self.evaluate(self.dir / 'public' / 'config' / 'config.production.js')

    def test_defaults_are_unchanged(self):
        config = self.render()
        self.assertEqual((config['BRAND_NAME'], config['PRODUCT_NAME'], config['COMPANY_NAME'],
                          config['COMPANY_SUBNAME'], config['COMPANY_URL']),
                         ('NethVoice', 'NethVoice CTI', 'Nethesis', 'CTI', 'https://www.nethesis.it/'))
        self.assertEqual(config['NAVBAR_LOGO_URL'], '')
        self.assertNotIn('LOGIN_PEOPLE', config)
        self.assertFalse((self.dir / 'wget.log').exists())

    def test_an_old_login_people_value_is_ignored(self):
        self.assertNotIn('LOGIN_PEOPLE', self.render(LOGIN_PEOPLE='hide'))

    def write_stock_assets(self):
        (self.dir / 'public').mkdir(exist_ok=True)
        for name in CTI_ASSETS.values():
            (self.dir / 'public' / name).write_text('stock')

    def downloads(self):
        return sorted(path.name for path in (self.dir / 'public').iterdir()
                      if path.name.endswith(('.download', '.headers')))

    def test_downloaded_assets_replace_the_stock_files(self):
        self.write_stock_assets()
        urls = {key: f'https://cdn.example.org/{name}' for key, name in CTI_ASSETS.items()}
        config = self.render(**urls)
        for key, name in CTI_ASSETS.items():
            with self.subTest(key=key):
                self.assertEqual(config[key], urls[key])
                self.assertEqual(config[CTI_FILES[key]], f'/{name}')
                self.assertEqual((self.dir / 'public' / name).read_text(), f'custom {urls[key]}')
        self.assertEqual(self.downloads(), [])

    def test_assets_are_saved_with_the_extension_of_their_content_type(self):
        types = {'image/svg+xml': 'svg', 'image/png': 'png', 'image/jpeg': 'jpg', 'IMAGE/JPG': 'jpg',
                 'image/webp': 'webp', 'image/x-icon': 'ico', 'image/vnd.microsoft.icon': 'ico'}
        for content_type, extension in types.items():
            for key, name in CTI_ASSETS.items():
                with self.subTest(content_type=content_type, key=key):
                    shutil.rmtree(self.dir / 'public', ignore_errors=True)
                    self.write_stock_assets()
                    url = f'https://cdn.example.org/brand.svg?content-type={content_type}'
                    config = self.render(**{key: url})
                    saved = name.rsplit('.', 1)[0] + '.' + extension
                    self.assertEqual(config[key], url)
                    self.assertEqual(config[CTI_FILES[key]], f'/{saved}')
                    self.assertEqual((self.dir / 'public' / saved).read_text(), f'custom {url}')
                    if key == 'FAVICON_URL':
                        self.assertEqual((self.dir / 'public' / name).read_text(),
                                         'stock' if extension == 'svg' else f'custom {url}')
                    else:
                        self.assertEqual((self.dir / 'public' / name).exists(), saved == name)
                    self.assertEqual(self.downloads(), [])
                    for other in set(CTI_ASSETS.values()) - {name}:
                        self.assertEqual((self.dir / 'public' / other).read_text(), 'stock')

    def test_without_an_image_content_type_the_url_gives_the_extension(self):
        cases = {'https://cdn.example.org/logo.PNG': 'png', 'https://cdn.example.org/a.b/logo.jpeg?v=2#top': 'jpg',
                 'https://cdn.example.org/logo.webp?content-type=application/octet-stream': 'webp',
                 'https://cdn.example.org/favicon.ico': 'ico', 'https://cdn.example.org/logo.svg?x=a.png': 'svg',
                 'https://cdn.example.org/logo': None, 'https://cdn.example.org/logo.gif': None,
                 'https://cdn.example.org/': None}
        for url, extension in cases.items():
            for key, name in (('LOGIN_LOGO_URL', 'login_logo.svg'), ('FAVICON_URL', 'favicon.ico')):
                with self.subTest(url=url, key=key):
                    shutil.rmtree(self.dir / 'public', ignore_errors=True)
                    self.write_stock_assets()
                    config = self.render(**{key: url})
                    saved = name.rsplit('.', 1)[0] + '.' + extension if extension else name
                    self.assertEqual(config[CTI_FILES[key]], f'/{saved}')
                    self.assertEqual((self.dir / 'public' / saved).read_text(), f'custom {url}')

    def test_no_custom_asset_leaves_the_files_empty(self):
        config = self.render()
        for key in CTI_ASSETS:
            self.assertEqual(config[CTI_FILES[key]], '')

    def test_failed_downloads_clear_the_key(self):
        for reason in ('missing', 'refused'):
            for key, name in CTI_ASSETS.items():
                with self.subTest(reason=reason, key=key):
                    shutil.rmtree(self.dir / 'public', ignore_errors=True)
                    self.write_stock_assets()
                    config = self.render(**{key: f'https://cdn.example.org/{reason}/{name}'})
                    self.assertEqual(config[key], '')
                    self.assertEqual(config[CTI_FILES[key]], '')
                    self.assertEqual(self.downloads(), [])
                    if name == 'favicon.ico':
                        self.assertEqual((self.dir / 'public' / name).read_text(), 'stock')
                    else:
                        self.assertFalse((self.dir / 'public' / name).exists())
                    for other in set(CTI_ASSETS.values()) - {name}:
                        self.assertEqual((self.dir / 'public' / other).read_text(), 'stock')

    def test_one_failed_download_keeps_the_others(self):
        self.write_stock_assets()
        config = self.render(LOGIN_LOGO_URL='https://cdn.example.org/missing/logo.svg',
                             LOGIN_BACKGROUND_URL='https://cdn.example.org/background.svg')
        self.assertEqual(config['LOGIN_LOGO_URL'], '')
        self.assertEqual(config['LOGIN_BACKGROUND_URL'], 'https://cdn.example.org/background.svg')
        self.assertFalse((self.dir / 'public' / 'login_logo.svg').exists())
        self.assertEqual((self.dir / 'public' / 'login_background.svg').read_text(),
                         'custom https://cdn.example.org/background.svg')

    def test_assets_are_downloaded_before_the_configuration_is_written(self):
        self.render(**{key: f'https://cdn.example.org/{name}' for key, name in CTI_ASSETS.items()})
        self.assertEqual(len((self.dir / 'wget.log').read_text().splitlines()), 5 * len(CTI_ASSETS))
        self.assertFalse((self.dir / 'late.log').exists())

    def test_normal_values_are_written_as_before(self):
        self.render(BRAND_NAME='Acme', PRODUCT_NAME='Acme CTI', NAVBAR_LOGO_URL=URL)
        text = (self.dir / 'public' / 'config' / 'config.production.js').read_text()
        self.assertIn("  BRAND_NAME: 'Acme',\n", text)
        self.assertIn("  PRODUCT_NAME: 'Acme CTI',\n", text)
        self.assertIn(f"  NAVBAR_LOGO_URL: '{URL}',\n", text)

    def test_quotes_and_backslashes_are_escaped(self):
        config = self.render(BRAND_NAME=NAME, PRODUCT_NAME=NAME, COMPANY_NAME=NAME, COMPANY_URL=NAME,
                             FAVICON_URL=NAME, NAVBAR_LOGO_URL=NAME, NAVBAR_LOGO_DARK_URL=NAME)
        for key in ('BRAND_NAME', 'PRODUCT_NAME', 'COMPANY_NAME', 'COMPANY_URL', 'FAVICON_URL',
                    'NAVBAR_LOGO_URL', 'NAVBAR_LOGO_DARK_URL'):
            with self.subTest(key=key):
                self.assertEqual(config[key], NAME)

    def test_image_urls_are_passed_to_wget_as_one_argument(self):
        url = 'https://cdn.example.org/my logo.svg?a=1&b=2'
        self.render(NAVBAR_LOGO_URL=url, LOGIN_LOGO_DARK_URL=url, LOGIN_BACKGROUND_URL=url)
        arguments = (self.dir / 'wget.log').read_text().splitlines()
        self.assertEqual(arguments.count(url), 3)
        self.assertEqual(len(arguments), 15)


class ReportsConfigTest(GeneratorTest):
    def render(self, **environment):
        script = (ROOT / 'reports/ui/config-gen.sh').read_text()
        script = script.replace('/var/www/html/pbx-report', str(self.dir))
        self.run_script('sh', script, **environment)
        return self.evaluate(self.dir / 'config' / 'config.production.js')

    def test_defaults_are_unchanged(self):
        config = self.render(NETHVOICE_HOST='voice.example.org')
        self.assertEqual((config['APP_NAME'], config['BRAND_NAME'], config['LOGIN_LOGO_URL']),
                         ('NethVoice Reports', 'NethVoice Reports', ''))
        self.assertEqual(config['API_ENDPOINT'], 'voice.example.org/pbx-report-api')

    def test_normal_values_are_written_as_before(self):
        self.render(REPORTS_UI_APP_NAME='Acme Reports', REPORTS_UI_LOGIN_LOGO_URL=URL)
        text = (self.dir / 'config' / 'config.production.js').read_text()
        self.assertIn('  APP_NAME: "Acme Reports",\n', text)
        self.assertIn(f'  LOGIN_LOGO_URL: "{URL}",\n', text)

    def test_quotes_and_backslashes_are_escaped(self):
        keys = ('APP_NAME', 'BRAND_NAME', 'HELP_URL', 'COMPANY_NAME', 'LOGIN_LOGO_URL', 'FAVICON_URL',
                'LOGIN_BACKGROUND_URL', 'LOGIN_BACKGROUND_COLOR')
        config = self.render(**{f'REPORTS_UI_{key}': NAME for key in keys})
        for key in keys:
            with self.subTest(key=key):
                self.assertEqual(config[key], NAME)


@unittest.skipUnless(shutil.which('php'), 'php is required to render the wizard configuration')
class LegacyWizardConfigTest(GeneratorTest):
    def render(self, **environment):
        entrypoint = (ROOT / 'freepbx/entrypoint.sh').read_text()
        start = entrypoint.index('wizard_brand_name="${WIZARD_BRAND_NAME-}"')
        end = entrypoint.index('cat > /var/www/html/freepbx/rest/config.inc.php')
        shutil.copy(ROOT / 'freepbx/nethvoice-ui/index.html', self.dir / 'index.html')
        (self.dir / 'wizard' / 'scripts').mkdir(parents=True)
        script = (entrypoint[start:end]
                  .replace('/var/www/html/freepbx/nethvoice-ui', str(self.dir))
                  .replace('/var/www/html/freepbx/wizard', str(self.dir / 'wizard')))
        self.run_script('bash', script, NETHVOICESECRETKEY='wizard-secret', **environment)
        return self.evaluate(self.dir / 'wizard' / 'scripts' / 'custom.js')

    def test_defaults_are_unchanged(self):
        config = self.render()
        self.assertEqual(config['BRAND_NAME'], 'NethVoice')
        for key in ('NAVBAR_LOGO_URL', 'LOGIN_LOGO_URL', 'FAVICON_URL', 'LOGIN_BACKGROUND_URL'):
            self.assertEqual(config[key], '')

    def test_urls_render_the_same_value(self):
        config = self.render(WIZARD_LOGIN_LOGO_URL=URL, WIZARD_FAVICON_URL=URL, WIZARD_LOGIN_BACKGROUND_URL=URL)
        for key in ('NAVBAR_LOGO_URL', 'LOGIN_LOGO_URL', 'FAVICON_URL', 'LOGIN_BACKGROUND_URL'):
            with self.subTest(key=key):
                self.assertEqual(config[key], URL)

    def test_quotes_in_urls_are_escaped(self):
        config = self.render(WIZARD_BRAND_NAME=NAME, WIZARD_LOGIN_LOGO_URL=NAME, WIZARD_FAVICON_URL=NAME,
                             WIZARD_LOGIN_BACKGROUND_URL=NAME)
        for key in ('BRAND_NAME', 'NAVBAR_LOGO_URL', 'LOGIN_LOGO_URL', 'FAVICON_URL', 'LOGIN_BACKGROUND_URL'):
            with self.subTest(key=key):
                self.assertEqual(config[key], NAME)
        self.assertEqual(config['SECRET_KEY'], 'wizard-secret')

    def test_names_starting_with_a_dash_are_values_not_options(self):
        self.assertEqual(self.render(WIZARD_BRAND_NAME='-h')['BRAND_NAME'], '-h')


class VoicemailBrandingTest(GeneratorTest):
    STOCK = ('[general]\nemailsubject=FreePBX Voicemail Notification\nfromstring=FreePBX Phone System\n'
             'emailbody=see http://AMPWEBADDRESS/ucp\npagersubject=PBX Voicemail Notification\n')

    def render(self, conf_text=STOCK, **environment):
        entrypoint = (ROOT / 'freepbx/entrypoint.sh').read_text()
        start = entrypoint.index('# customize voicemail branding')
        end = entrypoint.index('# translate FREEPBX_LOG_LEVEL')
        conf = self.dir / 'voicemail.conf'
        if conf_text is not None:
            conf.write_text(conf_text)
        script = entrypoint[start:end].replace('/etc/asterisk/voicemail.conf*', str(conf))
        script = 'cd ' + str(self.dir) + '\n' + script.replace('/etc/asterisk/voicemail.brand',
                                                                str(self.dir / 'voicemail.brand'))
        environment.setdefault('NETHCTI_UI_HOST', 'cti.example.org')
        self.run_script('bash', script, **environment)
        return conf.read_text()

    def branded(self, subject, sender):
        return (f'[general]\nemailsubject={subject} Voicemail Notification\nfromstring={sender} Phone System\n'
                'emailbody=see https://cti.example.org/history\npagersubject=PBX Voicemail Notification\n')

    def test_stock_values_take_the_brand(self):
        self.assertEqual(self.render(BRAND_NAME='Acme'), self.branded('Acme', 'Acme'))
        self.assertEqual(self.render(), self.branded('NethVoice', 'NethVoice'))

    def test_a_new_brand_replaces_the_previous_one(self):
        self.render(BRAND_NAME='Acme')
        self.assertEqual(self.render(None, BRAND_NAME='Beta Voice'), self.branded('Beta Voice', 'Beta Voice'))
        self.assertEqual(self.render(None, BRAND_NAME='NethVoice'), self.branded('NethVoice', 'NethVoice'))

    def test_values_branded_by_older_versions_take_the_brand(self):
        older = self.STOCK.replace('FreePBX', 'NethVoice')
        self.assertEqual(self.render(older, BRAND_NAME='Acme'), self.branded('Acme', 'Acme'))

    def test_values_changed_by_the_administrator_are_kept(self):
        custom = self.STOCK.replace('FreePBX Voicemail Notification', 'New message for ${VM_NAME}')
        custom = custom.replace('FreePBX Phone System', 'Front desk')
        self.render(custom, BRAND_NAME='Acme')
        conf = self.render(None, BRAND_NAME='Beta')
        self.assertIn('emailsubject=New message for ${VM_NAME}\n', conf)
        self.assertIn('fromstring=Front desk\n', conf)

    def test_special_characters_are_written_literally(self):
        name = "L'Azienda & Co / R&D \\ \\1 $1"
        self.assertEqual(self.render(BRAND_NAME=name), self.branded(name, name))
        self.assertEqual(self.render(None, BRAND_NAME='Acme'), self.branded('Acme', 'Acme'))

    def test_a_brand_name_cannot_add_comments_or_settings(self):
        conf = self.render(BRAND_NAME='Acme; Voice\nattach=no\r')
        self.assertEqual(conf, self.branded('Acme\\; Voiceattach=no', 'Acme\\; Voiceattach=no'))
        self.assertEqual(self.render(None, BRAND_NAME='Acme'), self.branded('Acme', 'Acme'))

    def test_a_brand_name_cannot_run_commands(self):
        for name in ('x/;e touch pwned;#', 'x/\ne touch pwned\n#', 'x/e', '$(touch pwned)', '`touch pwned`'):
            with self.subTest(name=name):
                self.render(BRAND_NAME=name, NETHCTI_UI_HOST='cti.example.org/;e touch pwned;#')
                self.assertFalse((self.dir / 'pwned').exists())

if __name__ == '__main__':
    unittest.main()
