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
// Lifetime of the session key of a domain administrator (rest_domain_admins.key_issued_at).
const NETHVOICE_ADMIN_KEY_LIFETIME = 43200;
// ampusers.sections of a session that must enroll two-factor authentication first: no section, so
// the other readers of ampusers (Tancredi, nethcti-middleware, FreePBX) grant nothing.
const NETHVOICE_TWO_FACTOR_SETUP_SECTIONS = 'nethvoice:two_factor_setup';

function nethvoiceAdminKeyExpired($issuedAt, int $now): bool
{
    $issued = is_string($issuedAt) && $issuedAt !== '' ? strtotime($issuedAt . ' UTC') : false;

    return $issued === false || $now - $issued >= NETHVOICE_ADMIN_KEY_LIFETIME;
}
