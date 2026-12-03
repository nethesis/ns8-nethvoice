<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

function freepbxOpenSession(): void
{
    include_once(__DIR__ . '/../../admin/libraries/ampuser.class.php');
    if (session_status() !== PHP_SESSION_ACTIVE) {
        session_start();
    }
    if (!isset($_SESSION['AMP_user'])) {
        $_SESSION['AMP_user'] = new ampuser('admin');
    }
    @session_regenerate_id(true);
}
