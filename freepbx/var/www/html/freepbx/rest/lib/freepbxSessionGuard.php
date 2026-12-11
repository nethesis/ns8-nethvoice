<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

# Prepended by Apache (php_admin_value auto_prepend_file, 000-default.conf) to every PHP request under
# /var/www/html/freepbx except the REST API: the earliest point every /freepbx/admin request (config.php,
# ajax.php, the module pages) passes through, before FreePBX starts its session. It ends a FreePBX session
# opened by the NethVoice administrator once that REST session is over: see libFreepbxSession.php.
# Requests without a session cookie cost nothing more than this check.

if (PHP_SAPI !== 'cli' && is_string($_COOKIE[session_name()] ?? null) && session_status() === PHP_SESSION_NONE) {
    require_once __DIR__ . '/libFreepbxSession.php';
    freepbxSessionGuard();
}
