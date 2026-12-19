<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

return [
    ['GET', '/me', 'nethvoiceV2Me', ['access' => 'lookup', 'session_only' => true]],
    ['DELETE', '/sessions/current', 'nethvoiceV2SignOut', ['access' => 'lookup', 'session_only' => true]],
    ['GET', '/admin-phone', 'nethvoiceV2AdminPhone', ['access' => 'lookup', 'session_only' => true]],
    ['POST', '/admin-phone/sessions', 'nethvoiceV2OpenAdminPhoneSession', ['access' => 'lookup', 'session_only' => true]],
];
