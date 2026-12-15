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
