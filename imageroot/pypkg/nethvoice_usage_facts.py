#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

import nethvoice_admin_facts

LEGACY_WIZARD_QUERY = (
    "SELECT COUNT(*) FROM rest_legacy_wizard_usage WHERE used_at >= UTC_TIMESTAMP() - INTERVAL 30 DAY "
    "UNION ALL SELECT TIMESTAMPDIFF(DAY, MAX(used_at), UTC_TIMESTAMP()) FROM rest_legacy_wizard_usage;"
)


def nullable_int(value):
    return None if value in ('NULL', '', None) else int(value)


def legacy_wizard(rows):
    return {
        'nethvoice_legacy_wizard_active_last_30d': int(rows[0]),
        'nethvoice_legacy_wizard_last_used_days_ago': nullable_int(rows[1]),
    }


SETUP_QUERY = (
    "SELECT (SELECT COUNT(*) FROM rest_wizard), (SELECT step FROM rest_wizard LIMIT 1), "
    "(SELECT status FROM rest_wizard LIMIT 1), (SELECT completed_by FROM rest_setup_completion WHERE id = 1);"
)
SETUP_INTERFACES = ('new_ui', 'legacy_wizard')


def setup(row):
    count, step, status, completed_by = (row.split('\t') + ['NULL'] * 4)[:4]
    in_progress = status.strip().lower() in ('true', '1')
    completed = int(count) > 0 and not in_progress
    return {
        'nethvoice_setup_completed': completed,
        'nethvoice_setup_completed_by': (completed_by if completed_by in SETUP_INTERFACES else 'unknown') if completed else None,
        'nethvoice_setup_step': None if completed or not step.lstrip('-').isdigit() else int(step),
    }


USERS_ORIGIN_QUERY = (
    "SELECT u.username, IFNULL(o.origin, 'unknown') FROM userman_users u "
    "LEFT JOIN rest_users_origin o ON o.username = u.username "
    "WHERE u.default_extension IS NOT NULL AND u.default_extension NOT IN ('', 'none');"
)
USER_ORIGINS = ('ui', 'csv', 'csv_legacy', 'legacy_wizard', 'existing', 'unknown')


def users_by_origin(rows, admins_text, administrator):
    _, entries = nethvoice_admin_facts.parse_admins(admins_text)
    admins = set(entries)
    administrator = (administrator or '').strip().lower()
    if administrator:
        admins.add(administrator)
    counts = {'normal': dict.fromkeys(USER_ORIGINS, 0), 'admin': dict.fromkeys(USER_ORIGINS, 0)}
    for row in rows:
        parts = row.split('\t')
        if len(parts) != 2:
            continue
        username, origin = parts
        origin = origin if origin in USER_ORIGINS else 'unknown'
        counts['admin' if username.strip().lower() in admins else 'normal'][origin] += 1
    return {
        'nethvoice_users_by_origin': counts,
        'nethvoice_admin_users_count': sum(counts['admin'].values()),
    }


DEFAULT_BRAND_NAMES = ('', 'NethVoice', 'NethVoice CTI', 'NethVoice Reports')


def env_value(env, *names, default=''):
    for name in names:
        if name in env:
            return env[name]
    return default


def custom_name(value):
    return value.strip() not in DEFAULT_BRAND_NAMES


def any_url(*values):
    return any(value.strip() != '' for value in values)


def rebranding(env):
    cti = custom_name(env_value(env, 'NETHCTI_UI_PRODUCT_NAME', 'BRAND_NAME')) or any_url(
        env_value(env, 'NAVBAR_LOGO_URL'), env_value(env, 'NAVBAR_LOGO_DARK_URL'),
        env_value(env, 'LOGIN_LOGO_URL'), env_value(env, 'LOGIN_LOGO_DARK_URL'),
        env_value(env, 'FAVICON_URL'), env_value(env, 'LOGIN_BACKGROUND_URL'))
    admin_ui = custom_name(env_value(env, 'WIZARD_BRAND_NAME', 'BRAND_NAME')) or any_url(
        env_value(env, 'WIZARD_LOGIN_LOGO_URL', 'LOGIN_LOGO_URL'), env_value(env, 'WIZARD_LOGO_LIGHT_URL'),
        env_value(env, 'WIZARD_FAVICON_URL', 'FAVICON_URL'),
        env_value(env, 'WIZARD_LOGIN_BACKGROUND_URL', 'LOGIN_BACKGROUND_URL'),
        env_value(env, 'FREEPBX_ADMIN_LOGO_URL', 'WIZARD_LOGIN_LOGO_URL', 'LOGIN_LOGO_URL'),
        env_value(env, 'FREEPBX_ADMIN_FAVICON_URL', 'WIZARD_FAVICON_URL', 'FAVICON_URL'))
    reports = custom_name(env_value(env, 'REPORTS_UI_APP_NAME', 'REPORTS_UI_BRAND_NAME')) or any_url(
        env_value(env, 'REPORTS_UI_LOGIN_LOGO_URL'), env_value(env, 'REPORTS_UI_FAVICON_URL'),
        env_value(env, 'REPORTS_UI_LOGIN_BACKGROUND_URL'))
    nethlink = (env_value(env, 'NETHCTI_UI_COMPANY_NAME', 'NETHCTI_COMPANY_NAME', default='Nethesis').strip() not in ('', 'Nethesis')
                or env_value(env, 'NETHCTI_UI_COMPANY_URL', 'NETHCTI_COMPANY_URL', default='https://www.nethesis.it/').strip()
                not in ('', 'https://www.nethesis.it/'))
    surfaces = {
        'cti': cti,
        'admin_ui': admin_ui,
        'reports': reports,
        'nethlink': nethlink,
        'mobile_app': env_value(env, 'NETHCTI_UI_MOBILE_APP_REBRANDING') == 'true',
    }
    return {
        'nethvoice_rebranding_active': any(surfaces.values()),
        'nethvoice_rebranding_surfaces': surfaces,
    }


MOBILE_APP_DAYS = 14


def mobile_app_query(ampdb, cdrdb):
    recent = f"FROM `{cdrdb}`.cdr c WHERE c.calldate >= NOW() - INTERVAL {MOBILE_APP_DAYS} DAY"
    return (
        f"SELECT COUNT(DISTINCT user_id) FROM `{ampdb}`.rest_devices_phones "
        "WHERE type = 'mobile' AND user_id IS NOT NULL AND extension IS NOT NULL AND extension != '' "
        f"UNION ALL SELECT COUNT(DISTINCT d.user_id) FROM `{ampdb}`.rest_devices_phones d JOIN ("
        f"SELECT SUBSTRING_INDEX(SUBSTRING_INDEX(c.channel, '/', -1), '-', 1) AS extension {recent} AND c.channel LIKE 'PJSIP/%' "
        f"UNION SELECT SUBSTRING_INDEX(SUBSTRING_INDEX(c.dstchannel, '/', -1), '-', 1) {recent} AND c.dstchannel LIKE 'PJSIP/%'"
        ") a ON a.extension = d.extension WHERE d.type = 'mobile' AND d.user_id IS NOT NULL;"
    )


def mobile_app(rows):
    return {
        'nethvoice_mobile_app_users_count': int(rows[0]),
        'nethvoice_mobile_app_users_with_calls_last_14d': int(rows[1]),
    }
