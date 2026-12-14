<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

// Sections of the administration menu, apart from Permissions.php so that the libraries run also outside Slim.
const NETHVOICE_SUPERADMIN = 'superadmin';
const NETHVOICE_SECTIONS = ['dashboard', 'users', 'trunks', 'routes', 'phones', 'agents', 'integrations'];
const NETHVOICE_SECTION_PREFIX = 'nethvoice:';
const NETHVOICE_READ_SUFFIX = ':read';
// The session key of a domain administrator lasts while it is used: it ends after NETHVOICE_ADMIN_KEY_IDLE
// seconds without requests and, in any case, NETHVOICE_ADMIN_KEY_LIFETIME seconds after the sign-in
// (rest_domain_admins.key_issued_at). The last use (key_used_at) is saved at most once every
// NETHVOICE_ADMIN_KEY_TOUCH_AFTER seconds; a session without it counts from the sign-in.
const NETHVOICE_ADMIN_KEY_LIFETIME = 1209600;
const NETHVOICE_ADMIN_KEY_IDLE = 604800;
const NETHVOICE_ADMIN_KEY_TOUCH_AFTER = 300;
// ampusers.sections of a session that must enroll two-factor authentication first: no section, so
// the other readers of ampusers (Tancredi, nethcti-middleware, FreePBX) grant nothing.
const NETHVOICE_TWO_FACTOR_SETUP_SECTIONS = 'nethvoice:two_factor_setup';

// A UTC datetime of rest_domain_admins as a timestamp, false when missing or malformed.
function nethvoiceAdminKeyTime($value)
{
    return is_string($value) && $value !== '' ? strtotime($value . ' UTC') : false;
}

// When the session was last used: key_used_at, or the sign-in when it is missing or older.
function nethvoiceAdminKeyLastUse(int $issued, $usedAt): int
{
    $used = nethvoiceAdminKeyTime($usedAt);

    return $used === false ? $issued : max($issued, $used);
}

function nethvoiceAdminKeyExpired($issuedAt, int $now, $usedAt = null): bool
{
    $issued = nethvoiceAdminKeyTime($issuedAt);

    return $issued === false || $now - $issued >= NETHVOICE_ADMIN_KEY_LIFETIME
        || $now - nethvoiceAdminKeyLastUse($issued, $usedAt) >= NETHVOICE_ADMIN_KEY_IDLE;
}

// Saves the use of a session that is not expired, when the saved one is older than NETHVOICE_ADMIN_KEY_TOUCH_AFTER.
function nethvoiceAdminKeyTouch($dbh, string $username, string $issuedAt, $usedAt, int $now): void
{
    $issued = nethvoiceAdminKeyTime($issuedAt);
    if ($issued === false || $now - nethvoiceAdminKeyLastUse($issued, $usedAt) < NETHVOICE_ADMIN_KEY_TOUCH_AFTER) {
        return;
    }
    try {
        $dbh->prepare('UPDATE rest_domain_admins SET key_used_at = ? WHERE username = ? AND key_issued_at = ?')
            ->execute([gmdate('Y-m-d H:i:s', $now), $username, $issuedAt]);
    } catch (\Throwable $e) {
        error_log('[WARNING][AUTH] cannot save the last use of the session of ' . $username . ': ' . $e->getMessage());
    }
}
