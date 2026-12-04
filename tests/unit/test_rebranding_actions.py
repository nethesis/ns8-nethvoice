#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

import io
import json
import os
import re
import sys
import tempfile
import types
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest import mock

from event_test_utils import load_script

ACTIONS = Path(__file__).resolve().parents[2] / 'imageroot' / 'actions'
SUBSCRIPTION = {'provider': 'nsent', 'system_id': 'NETH-0000-1111-2222', 'auth_token': 'my_public.secret',
                'collect_url': 'https://collect.example.org/collect/api/systems'}
REQUEST = {
    'rebranding_brand_name': "L'Azienda \"Voce\"",
    'rebranding_navbar_logo_url': '',
    'rebranding_navbar_logo_dark_url': '',
    'rebranding_login_logo_url': 'https://cdn.example.org/logo.svg',
    'rebranding_login_logo_dark_url': '',
    'rebranding_favicon_url': '',
    'rebranding_login_background_url': '',
    'rebranding_wizard_login_logo_url': 'https://cdn.example.org/logo-dark-background.svg',
    'rebranding_wizard_logo_light_url': 'https://cdn.example.org/logo-light-background.svg',
}


class FakeRedis:
    def hgetall(self, key):
        return dict(SUBSCRIPTION) if key == 'cluster/subscription' else {}


class FakeAgent(types.ModuleType):
    def __init__(self):
        super().__init__('agent')
        self.env = {}
        self.statuses = []
        self.helpers = []

    def redis_connect(self, privileged=False):
        return FakeRedis()

    def set_env(self, name, value):
        self.env[name] = value

    def set_status(self, status):
        self.statuses.append(status)

    def run_helper(self, *args):
        self.helpers.append(' '.join(args))
        return mock.Mock()


def fake_status(**status):
    module = types.ModuleType('rebranding_status')
    module.subscriptions = []

    def check(subscription):
        module.subscriptions.append(subscription)
        return dict({'active': False, 'cached': False, 'check_failed': False, 'checked_at': ''}, **status)

    module.check = check
    return module


def run_action(path, status, request=None, environment=None):
    agent = FakeAgent()
    helper = fake_status(**status)
    stdout = io.StringIO()
    exit_code = 0
    with mock.patch('sys.stdin', io.StringIO(json.dumps(request or {}))), \
            mock.patch.dict(os.environ, environment or {}), redirect_stdout(stdout):
        try:
            load_script(path.name, path, {'agent': agent, 'rebranding_status': helper})
        except SystemExit as error:
            exit_code = error.code
    return agent, helper, stdout.getvalue(), exit_code


class GetRebrandingTest(unittest.TestCase):
    path = ACTIONS / 'get-rebranding' / '10read'

    def test_reports_the_status_from_the_shared_check(self):
        _, helper, output, code = run_action(self.path, {'active': True, 'checked_at': '2026-11-20T09:00:00Z'})
        config = json.loads(output)

        self.assertEqual(code, 0)
        self.assertEqual(helper.subscriptions, [SUBSCRIPTION])
        self.assertIs(config['rebranding_active'], True)
        self.assertIs(config['rebranding_cached'], False)
        self.assertIs(config['rebranding_check_failed'], False)
        self.assertEqual(config['rebranding_checked_at'], '2026-11-20T09:00:00Z')

    def test_reports_a_cached_status(self):
        _, _, output, _ = run_action(self.path, {'active': True, 'cached': True, 'check_failed': True,
                                                 'checked_at': '2026-11-19T08:00:00Z'})
        config = json.loads(output)
        self.assertEqual((config['rebranding_active'], config['rebranding_cached'],
                          config['rebranding_check_failed']), (True, True, True))

    def test_reports_the_light_background_logo(self):
        _, _, output, _ = run_action(self.path, {'active': True},
                                     environment={'WIZARD_LOGO_LIGHT_URL': 'https://cdn.example.org/light.svg'})
        self.assertEqual(json.loads(output)['rebranding_wizard_logo_light_url'], 'https://cdn.example.org/light.svg')

    def test_does_not_report_the_login_people_option(self):
        _, _, output, _ = run_action(self.path, {'active': True}, environment={'LOGIN_PEOPLE': 'hide'})
        self.assertNotIn('rebranding_login_people', json.loads(output))

    def test_output_matches_the_schema(self):
        import jsonschema
        schema = json.loads((ACTIONS / 'get-rebranding' / 'validate-output.json').read_text())
        _, _, output, _ = run_action(self.path, {'active': True})
        config = json.loads(output)
        jsonschema.validate(config, schema)
        self.assertEqual(sorted(set(config) - set(schema['properties'])), [])


class SetRebrandingTest(unittest.TestCase):
    path = ACTIONS / 'set-rebranding' / '10setenvs'

    def test_inactive_rebranding_fails_validation_without_writing(self):
        agent, _, output, code = run_action(self.path, {'active': False}, REQUEST)

        self.assertEqual(code, 2)
        self.assertEqual(agent.statuses, ['validation-failed'])
        self.assertEqual(json.loads(output), [{'field': 'rebranding_active', 'parameter': 'rebranding_active',
                                               'value': False, 'error': 'rebranding_not_active'}])
        self.assertEqual(agent.env, {})
        self.assertEqual(agent.helpers, [])

    def test_unverifiable_rebranding_fails_validation_with_its_own_error(self):
        agent, _, output, code = run_action(self.path, {'active': False, 'check_failed': True}, REQUEST)

        self.assertEqual(code, 2)
        self.assertEqual(json.loads(output)[0]['error'], 'rebranding_check_failed')
        self.assertEqual(agent.env, {})

    def test_cached_active_status_allows_saving(self):
        agent, _, _, code = run_action(self.path, {'active': True, 'cached': True, 'check_failed': True}, REQUEST)
        self.assertEqual(code, 0)
        self.assertEqual(agent.env['BRAND_NAME'], REQUEST['rebranding_brand_name'])

    def test_active_rebranding_writes_the_environment_and_restarts(self):
        agent, _, output, code = run_action(self.path, {'active': True}, REQUEST)

        self.assertEqual(code, 0)
        self.assertEqual(output, '')
        self.assertEqual(agent.statuses, [])
        self.assertEqual(agent.env['BRAND_NAME'], REQUEST['rebranding_brand_name'])
        self.assertEqual(agent.env['NETHCTI_UI_PRODUCT_NAME'], REQUEST['rebranding_brand_name'])
        self.assertEqual(agent.env['WIZARD_LOGIN_LOGO_URL'], 'https://cdn.example.org/logo-dark-background.svg')
        self.assertEqual(agent.env['WIZARD_LOGO_LIGHT_URL'], 'https://cdn.example.org/logo-light-background.svg')
        self.assertEqual(agent.helpers, ['systemctl --user try-restart nethcti-ui.service',
                                         'systemctl --user try-restart reports-ui.service',
                                         'systemctl --user try-restart freepbx.service'])

    def test_saving_the_values_read_restores_the_default_names(self):
        defaults = {'BRAND_NAME': 'NethVoice', 'WIZARD_BRAND_NAME': 'NethVoice',
                    'NETHCTI_UI_PRODUCT_NAME': 'NethVoice CTI', 'REPORTS_UI_APP_NAME': 'NethVoice Reports',
                    'REPORTS_UI_BRAND_NAME': 'NethVoice'}
        _, _, output, _ = run_action(GetRebrandingTest.path, {'active': True}, environment=defaults)
        request = {key: value for key, value in json.loads(output).items()
                   if not key.startswith(('rebranding_active', 'rebranding_cached', 'rebranding_check'))}

        agent, _, _, code = run_action(self.path, {'active': True}, request, environment=defaults)

        self.assertEqual(code, 0)
        self.assertEqual({key: agent.env[key] for key in defaults}, defaults)

    def test_blank_or_default_names_restore_the_default_of_each_variable(self):
        for name in ('', ' ', 'NethVoice', 'NethVoice CTI', 'NethVoice Reports'):
            with self.subTest(name=name):
                agent, _, _, _ = run_action(self.path, {'active': True}, dict(
                    REQUEST, rebranding_brand_name=name, rebranding_wizard_brand_name=name,
                    rebranding_reports_brand_name=name))
                self.assertEqual(agent.env['BRAND_NAME'], 'NethVoice')
                self.assertEqual(agent.env['WIZARD_BRAND_NAME'], 'NethVoice')
                self.assertEqual(agent.env['NETHCTI_UI_PRODUCT_NAME'], 'NethVoice CTI')
                self.assertEqual(agent.env['REPORTS_UI_APP_NAME'], 'NethVoice Reports')
                self.assertEqual(agent.env['REPORTS_UI_BRAND_NAME'], 'NethVoice')

    def test_a_custom_name_is_written_to_every_variable(self):
        agent, _, _, _ = run_action(self.path, {'active': True}, dict(
            REQUEST, rebranding_wizard_brand_name='Acme Voice', rebranding_reports_brand_name='Acme Voice'))
        self.assertEqual(agent.env['WIZARD_BRAND_NAME'], 'Acme Voice')
        self.assertEqual(agent.env['REPORTS_UI_APP_NAME'], 'Acme Voice')
        self.assertEqual(agent.env['REPORTS_UI_BRAND_NAME'], 'Acme Voice')

    def test_missing_names_keep_the_wizard_name_and_use_the_defaults(self):
        request = {key: value for key, value in REQUEST.items() if key != 'rebranding_brand_name'}
        agent, _, _, _ = run_action(self.path, {'active': True}, request,
                                    environment={'WIZARD_BRAND_NAME': 'Acme Voice'})
        self.assertEqual(agent.env['BRAND_NAME'], 'NethVoice')
        self.assertEqual(agent.env['NETHCTI_UI_PRODUCT_NAME'], 'NethVoice CTI')
        self.assertEqual(agent.env['WIZARD_BRAND_NAME'], 'Acme Voice')
        self.assertEqual(agent.env['REPORTS_UI_APP_NAME'], 'NethVoice Reports')

    def test_an_old_login_people_field_is_ignored(self):
        agent, _, _, code = run_action(self.path, {'active': True}, dict(REQUEST, rebranding_login_people='hide'))
        self.assertEqual(code, 0)
        self.assertNotIn('LOGIN_PEOPLE', agent.env)

    def test_missing_light_background_logo_keeps_the_current_value(self):
        request = {key: value for key, value in REQUEST.items() if key != 'rebranding_wizard_logo_light_url'}
        agent, _, _, _ = run_action(self.path, {'active': True}, request,
                                    environment={'WIZARD_LOGO_LIGHT_URL': 'https://cdn.example.org/current.svg'})
        self.assertEqual(agent.env['WIZARD_LOGO_LIGHT_URL'], 'https://cdn.example.org/current.svg')


def page_request(environment, **changes):
    _, _, output, _ = run_action(GetRebrandingTest.path, {'active': True}, environment=environment)
    request = {key: value for key, value in json.loads(output).items()
               if not key.startswith(('rebranding_active', 'rebranding_cached', 'rebranding_check'))}
    return dict(request, **changes)


class InactiveRebrandingResetTest(unittest.TestCase):
    path = ACTIONS / 'set-rebranding' / '10setenvs'

    def test_a_stock_save_resets_every_variable_when_rebranding_is_not_active(self):
        for status in ({'active': False}, {'active': False, 'check_failed': True}):
            for request in (page_request({}), dict(page_request({}), rebranding_brand_name='',
                                                   rebranding_wizard_brand_name='',
                                                   rebranding_reports_brand_name='')):
                with self.subTest(status=status, request=request['rebranding_brand_name']):
                    agent, _, output, code = run_action(self.path, status, request, environment=CUSTOM_APP_ENV)
                    self.assertEqual((code, output, agent.statuses), (0, '', []))
                    self.assertEqual(agent.env, STOCK_APP_ENV)
                    self.assertEqual(len(agent.helpers), 3)

    def test_the_reset_also_clears_values_missing_from_the_request(self):
        request = {key: '' for key in REQUEST}
        agent, _, _, code = run_action(self.path, {'active': False}, request, environment=CUSTOM_APP_ENV)
        self.assertEqual(code, 0)
        self.assertEqual(agent.env, STOCK_APP_ENV)

    def test_any_custom_value_is_refused_when_rebranding_is_not_active(self):
        stock = page_request({})
        for field in stock:
            value = 'https://cdn.example.org/custom.svg' if field.endswith('_url') else 'Acme Voice'
            with self.subTest(field=field):
                agent, _, output, code = run_action(self.path, {'active': False}, dict(stock, **{field: value}),
                                                    environment=CUSTOM_ENV)
                self.assertEqual(code, 2)
                self.assertEqual(json.loads(output)[0]['error'], 'rebranding_not_active')
                self.assertEqual((agent.env, agent.helpers), ({}, []))


class LegacyRebrandingUrlTest(unittest.TestCase):
    path = ACTIONS / 'set-rebranding' / '10setenvs'

    def setUp(self):
        import jsonschema
        schema = json.loads((ACTIONS / 'set-rebranding' / 'validate-input.json').read_text())
        self.validator = jsonschema.Draft7Validator(schema)

    def test_get_rebranding_returns_the_stored_legacy_values(self):
        _, _, output, _ = run_action(GetRebrandingTest.path, {'active': True}, environment=LEGACY_ENV)
        config = json.loads(output)
        self.assertEqual(config['rebranding_login_logo_url'], LEGACY_ENV['LOGIN_LOGO_URL'])
        self.assertEqual(config['rebranding_wizard_login_logo_url'], LEGACY_ENV['LOGIN_LOGO_URL'])
        self.assertEqual(config['rebranding_favicon_url'], LEGACY_ENV['FAVICON_URL'])
        self.assertEqual(config['rebranding_reports_favicon_url'], LEGACY_ENV['REPORTS_UI_FAVICON_URL'])
        import jsonschema
        jsonschema.validate(config, json.loads((ACTIONS / 'get-rebranding' / 'validate-output.json').read_text()))

    def test_resending_unchanged_legacy_values_saves_the_other_changes(self):
        request = page_request(LEGACY_ENV, rebranding_brand_name='Acme Voice',
                               rebranding_navbar_logo_url='https://cdn.example.org/navbar.svg')
        self.assertEqual(list(self.validator.iter_errors(request)), [])
        agent, _, output, code = run_action(self.path, {'active': True}, request, environment=LEGACY_ENV)
        self.assertEqual((code, output), (0, ''))
        self.assertEqual(agent.env['BRAND_NAME'], 'Acme Voice')
        self.assertEqual(agent.env['NAVBAR_LOGO_URL'], 'https://cdn.example.org/navbar.svg')
        self.assertEqual(agent.env['LOGIN_LOGO_URL'], LEGACY_ENV['LOGIN_LOGO_URL'])
        self.assertEqual(agent.env['WIZARD_LOGIN_LOGO_URL'], LEGACY_ENV['LOGIN_LOGO_URL'])
        self.assertEqual(agent.env['FAVICON_URL'], LEGACY_ENV['FAVICON_URL'])
        self.assertEqual(agent.env['REPORTS_UI_FAVICON_URL'], LEGACY_ENV['REPORTS_UI_FAVICON_URL'])

    def test_legacy_values_can_be_cleared(self):
        request = page_request(LEGACY_ENV, rebranding_login_logo_url='', rebranding_wizard_login_logo_url='',
                               rebranding_freepbx_admin_logo_url='', rebranding_favicon_url='',
                               rebranding_wizard_favicon_url='', rebranding_freepbx_admin_favicon_url='',
                               rebranding_reports_favicon_url='')
        agent, _, _, code = run_action(self.path, {'active': True}, request, environment=LEGACY_ENV)
        self.assertEqual(code, 0)
        for name in ('LOGIN_LOGO_URL', 'WIZARD_LOGIN_LOGO_URL', 'FAVICON_URL', 'REPORTS_UI_FAVICON_URL'):
            self.assertEqual(agent.env[name], '')

    def test_new_invalid_urls_are_refused_without_writing(self):
        url_fields = sorted(key for key in self.validator.schema['properties'] if key.endswith('_url'))
        self.assertIn('rebranding_wizard_logo_light_url', url_fields)
        self.assertIn('rebranding_nethlink_company_url', url_fields)
        for value in ('javascript:alert(1)', 'ftp://cdn.example.org/logo.svg', "https://cdn.example.org/a'b.svg",
                      'https://cdn.example.org/$HOME.svg', 'https://cdn.example.org/a\\b.svg',
                      'https://cdn.example.org/a"b.svg', 'https://cdn.example.org/a b.svg',
                      'https://cdn.example.org/<b>.svg', '//cdn.example.org/logo.svg', '/branding/other.svg',
                      'data:image/svg+xml;base64,PHN2Zy8+', 'https://', 'https://' + 'a' * 2048,
                      'https://cdn.example.org/logo.svg\n'):
            for field in url_fields:
                with self.subTest(value=value[:40], field=field):
                    agent, _, output, code = run_action(self.path, {'active': True},
                                                        page_request(LEGACY_ENV, **{field: value}),
                                                        environment=LEGACY_ENV)
                    self.assertEqual(code, 2)
                    self.assertEqual(agent.statuses, ['validation-failed'])
                    self.assertEqual(json.loads(output), [{'field': field, 'parameter': field, 'value': value,
                                                           'error': 'invalid_url'}])
                    self.assertEqual((agent.env, agent.helpers), ({}, []))

    def test_plain_http_urls_are_saved_in_every_field(self):
        url_fields = sorted(key for key in self.validator.schema['properties'] if key.endswith('_url'))
        for value in ('http://cdn.example.org/logo.svg', 'https://cdn.example.org/a/logo.svg?v=2&x=%20#top'):
            with self.subTest(value=value):
                agent, _, _, code = run_action(self.path, {'active': True},
                                               page_request({}, **{field: value for field in url_fields}))
                self.assertEqual(code, 0)
                self.assertEqual(agent.env['LOGIN_LOGO_DARK_URL'], value)
                self.assertEqual(agent.env['NETHCTI_COMPANY_URL'], value)


CUSTOM_URL = 'https://cdn.example.org/acme.svg'
STOCK_ENV = {
    'BRAND_NAME': 'NethVoice', 'NETHCTI_UI_PRODUCT_NAME': 'NethVoice CTI', 'WIZARD_BRAND_NAME': 'NethVoice',
    'REPORTS_UI_APP_NAME': 'NethVoice Reports', 'REPORTS_UI_BRAND_NAME': 'NethVoice',
    'NAVBAR_LOGO_URL': '', 'NAVBAR_LOGO_DARK_URL': '', 'LOGIN_LOGO_URL': '', 'LOGIN_LOGO_DARK_URL': '',
    'FAVICON_URL': '', 'LOGIN_BACKGROUND_URL': '', 'WIZARD_LOGIN_LOGO_URL': '', 'WIZARD_LOGO_LIGHT_URL': '',
    'WIZARD_FAVICON_URL': '', 'WIZARD_LOGIN_BACKGROUND_URL': '', 'FREEPBX_ADMIN_LOGO_URL': '',
    'FREEPBX_ADMIN_FAVICON_URL': '', 'REPORTS_UI_LOGIN_LOGO_URL': '', 'REPORTS_UI_FAVICON_URL': '',
    'REPORTS_UI_LOGIN_BACKGROUND_URL': '',
    'NETHCTI_UI_COMPANY_NAME': 'Nethesis', 'NETHCTI_COMPANY_NAME': 'Nethesis',
    'NETHCTI_UI_COMPANY_URL': 'https://www.nethesis.it/', 'NETHCTI_COMPANY_URL': 'https://www.nethesis.it/',
}
CUSTOM_ENV = {key: (CUSTOM_URL if key.endswith('_URL') else 'Acme Voice') for key in STOCK_ENV}
CUSTOM_APP_ENV = dict(CUSTOM_ENV, NETHCTI_UI_MOBILE_APP_REBRANDING='true')
STOCK_APP_ENV = dict(STOCK_ENV, NETHCTI_UI_MOBILE_APP_REBRANDING='false')
LEGACY_ENV = {
    'LOGIN_LOGO_URL': '/branding/logo.svg',
    'FAVICON_URL': 'data:image/png;base64,' + 'iVBORw0KGgo' * 300,
    'REPORTS_UI_FAVICON_URL': "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg'/>",
}


class SetRebrandingSchemaTest(unittest.TestCase):
    def setUp(self):
        import jsonschema
        schema = json.loads((ACTIONS / 'set-rebranding' / 'validate-input.json').read_text())
        self.validator = jsonschema.Draft7Validator(schema)
        self.example = schema['examples'][0]

    def errors(self, **changes):
        return sorted(error.path[0] for error in self.validator.iter_errors(dict(self.example, **changes)))

    def test_example_and_empty_values_are_valid(self):
        self.assertEqual(self.errors(), [])
        self.assertEqual(self.errors(rebranding_navbar_logo_url='', rebranding_brand_name=''), [])

    def test_names_accept_quotes_and_symbols_inside(self):
        self.assertEqual(self.errors(rebranding_brand_name="L'Azienda \"Voce\" & Co. $1",
                                     rebranding_nethlink_company_name='O\u2019Brien Telecom (R&D) 100%'), [])

    def test_names_reject_what_breaks_the_environment_file(self):
        names = ['rebranding_brand_name', 'rebranding_nethlink_company_name', 'rebranding_reports_brand_name',
                 'rebranding_wizard_brand_name']
        for value in ('"Voice', "'Acme", 'Acme \\ Voice'):
            with self.subTest(value=value):
                self.assertEqual(self.errors(**{name: value for name in names}), names)

    def test_names_reject_angle_brackets(self):
        names = ['rebranding_brand_name', 'rebranding_nethlink_company_name', 'rebranding_reports_brand_name',
                 'rebranding_wizard_brand_name']
        for value in ('<b>Acme', 'Acme</script>', 'Acme > Voice', 'Acme" onerror="alert(1)<'):
            with self.subTest(value=value):
                self.assertEqual(self.errors(**{name: value for name in names}), names)

    def test_names_reject_control_characters_and_long_values(self):
        self.assertEqual(self.errors(rebranding_brand_name='Acme\tVoice'), ['rebranding_brand_name'])
        self.assertEqual(self.errors(rebranding_wizard_brand_name='Acme\x7fVoice'), ['rebranding_wizard_brand_name'])
        self.assertEqual(self.errors(rebranding_reports_brand_name='A' * 65), ['rebranding_reports_brand_name'])
        self.assertEqual(self.errors(rebranding_brand_name='A' * 64), [])

    def test_an_old_login_people_field_is_still_accepted(self):
        for value in ('show', 'hide', ''):
            with self.subTest(value=value):
                self.assertEqual(self.errors(rebranding_login_people=value), [])
        self.assertNotIn('rebranding_login_people', self.example)

    def test_url_fields_accept_the_values_stored_by_older_versions(self):
        url_fields = sorted(key for key in self.validator.schema['properties'] if key.endswith('_url'))
        for value in ('http://cdn.example.org/logo.svg', 'https://cdn.example.org/a/logo.svg?v=2&x=%20#top',
                      *LEGACY_ENV.values()):
            with self.subTest(value=value[:40]):
                self.assertEqual(self.errors(**{field: value for field in url_fields}), [])

    def test_url_fields_reject_control_characters(self):
        url_fields = sorted(key for key in self.validator.schema['properties'] if key.endswith('_url'))
        for value in ('https://cdn.example.org/\nlogo.svg', 'https://cdn.example.org/\tlogo.svg', '/logo\x7f.svg'):
            with self.subTest(value=value):
                self.assertEqual(self.errors(**{field: value for field in url_fields}), url_fields)



class LoginPeopleRemovalTest(unittest.TestCase):
    def test_restoring_an_old_backup_skips_login_people(self):
        agent = FakeAgent()
        environment = {'LOGIN_PEOPLE': 'hide', 'BRAND_NAME': 'Acme Voice',
                       'LOGIN_LOGO_URL': 'https://cdn.example.org/logo.svg'}
        path = ACTIONS / 'restore-module' / '20copyenv'
        with mock.patch('sys.stdin', io.StringIO(json.dumps({'environment': environment}))):
            load_script(path.name, path, {'agent': agent})
        self.assertNotIn('LOGIN_PEOPLE', agent.env)
        self.assertEqual(agent.env['BRAND_NAME'], 'Acme Voice')
        self.assertEqual(agent.env['LOGIN_LOGO_URL'], 'https://cdn.example.org/logo.svg')

    def test_the_cti_no_longer_receives_login_people(self):
        root = ACTIONS.parent
        self.assertNotIn('LOGIN_PEOPLE', (root / 'systemd' / 'user' / 'nethcti-ui.service').read_text())
        self.assertNotIn('LOGIN_PEOPLE', (ACTIONS / 'create-module' / '05setenvs').read_text())
        self.assertIn("agent.unset_env('LOGIN_PEOPLE')", (root / 'update-module.d' / '10env').read_text())


ROOT = ACTIONS.parent
BRANDING_ENV = sorted(set(re.findall(r"'([A-Z][A-Z0-9_]+)'",
                                     (ACTIONS / 'set-rebranding' / '10setenvs').read_text())))


class EnvironmentAgent(FakeAgent):
    def __init__(self, environment):
        super().__init__()
        self.env = dict(environment)
        self.allocate_ports = mock.Mock(side_effect=lambda count, protocol, keep_existing=False: (21000, 21000 + count - 1))
        self.resolve_agent_id = mock.Mock(return_value=None)
        self.write_envfile = mock.Mock()

    def unset_env(self, name):
        self.env.pop(name, None)

    def read_envfile(self, name):
        return {'NETHVOICE_MIDDLEWARE_SUPER_ADMIN_TOKEN': 'token'}


def run_environment_script(path, environment):
    agent = EnvironmentAgent(environment)
    sys.path.insert(0, str(ROOT / 'pypkg'))
    try:
        import video_gateway
        with tempfile.TemporaryDirectory() as directory, mock.patch.dict(os.environ, environment, clear=True), \
                mock.patch('sys.stderr'):
            Path(directory, 'passwords.env').write_text('')
            previous = os.open('.', os.O_RDONLY)
            os.chdir(directory)
            try:
                load_script(path.name, path, {'agent': agent, 'video_gateway': video_gateway})
            finally:
                os.fchdir(previous)
                os.close(previous)
    finally:
        sys.path.pop(0)
    return agent.env


UPDATE_ENV = {'PROXY_IP': '127.0.0.1', 'PROXY_PORT': '5060', 'NETHCTI_SERVER_API_PORT': '20006',
              'NETHCTI_SERVER_WS_PORT': '20007'}
INSTALL_ENV = {'TCP_PORTS_RANGE': '20000-20053', 'UDP_PORTS_RANGE': '30000-30999', 'MODULE_ID': 'nethvoice1'}


class BrandingEnvironmentLifecycleTest(unittest.TestCase):
    def test_the_rebranding_variables_are_known(self):
        self.assertIn('LOGIN_LOGO_DARK_URL', BRANDING_ENV)
        self.assertIn('NETHCTI_COMPANY_URL', BRANDING_ENV)
        self.assertIn('NETHCTI_UI_MOBILE_APP_REBRANDING', BRANDING_ENV)
        self.assertEqual(len(BRANDING_ENV), 25)

    def test_restore_copies_every_rebranding_variable(self):
        environment = {name: f'restored {name}' for name in BRANDING_ENV + ['BRAND_SITE', 'BRAND_DOCS', 'BRAND_APPID']}
        agent = FakeAgent()
        path = ACTIONS / 'restore-module' / '20copyenv'
        with mock.patch('sys.stdin', io.StringIO(json.dumps({'environment': environment}))):
            load_script(path.name, path, {'agent': agent})
        self.assertEqual({name: agent.env.get(name) for name in environment}, environment)

    def test_update_keeps_custom_help_links(self):
        environment = dict(UPDATE_ENV, BRAND_SITE='https://acme.example.org/', BRAND_DOCS='https://docs.example.org/')
        env = run_environment_script(ROOT / 'update-module.d' / '10env', environment)
        self.assertEqual(env['BRAND_SITE'], 'https://acme.example.org/')
        self.assertEqual(env['BRAND_DOCS'], 'https://docs.example.org/')

    def test_update_sets_the_default_help_links_when_missing_or_outdated(self):
        for environment in (UPDATE_ENV, dict(UPDATE_ENV, BRAND_SITE='https://www.nethesis.it/soluzioni/nethvoice',
                                             BRAND_DOCS='https://docs.nethserver.org/projects/ns8/it/latest/nethvoice.html')):
            with self.subTest(environment=sorted(environment)):
                env = run_environment_script(ROOT / 'update-module.d' / '10env', environment)
                self.assertEqual(env['BRAND_SITE'], 'https://www.nethesis.it/soluzioni/nethvoice')
                self.assertEqual(env['BRAND_DOCS'], 'https://docs.nethvoice.com/it/')

    def test_a_new_instance_gets_the_stock_branding(self):
        env = run_environment_script(ACTIONS / 'create-module' / '05setenvs', INSTALL_ENV)
        self.assertEqual({name: env[name] for name in STOCK_ENV if name in env},
                         {name: value for name, value in STOCK_ENV.items()
                          if name not in ('LOGIN_LOGO_DARK_URL', 'WIZARD_LOGO_LIGHT_URL')})
        self.assertEqual((env['BRAND_SITE'], env['BRAND_DOCS'], env['BRAND_APPID']),
                         ('https://www.nethesis.it/soluzioni/nethvoice', 'https://docs.nethvoice.com/it/', ''))

    def test_a_clone_keeps_the_branding_of_the_source(self):
        custom = dict(CUSTOM_ENV, BRAND_SITE='https://acme.example.org/', BRAND_DOCS='https://docs.example.org/',
                      BRAND_APPID='acme', REPORTS_UI_COMPANY_NAME='Acme', REPORTS_UI_HELP_URL=CUSTOM_URL,
                      REPORTS_UI_LOGIN_BACKGROUND_COLOR='#123456')
        env = run_environment_script(ACTIONS / 'create-module' / '05setenvs', dict(INSTALL_ENV, **custom))
        self.assertEqual({name: env[name] for name in custom}, custom)


if __name__ == '__main__':
    unittest.main()
