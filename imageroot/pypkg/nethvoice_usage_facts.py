#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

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
