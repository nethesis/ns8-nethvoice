<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

return [
    ['GET', '/admins', 'nethvoiceV2AccessControl', ['access' => 'superadmin', 'session_only' => true]],
    ['POST', '/admins', 'nethvoiceV2CreateAdmin', ['access' => 'superadmin', 'session_only' => true]],
    ['PUT', '/admins/{username}', 'nethvoiceV2SetAdminPermissions', ['access' => 'superadmin', 'session_only' => true]],
    ['DELETE', '/admins/{username}', 'nethvoiceV2RemoveAdmin', ['access' => 'superadmin', 'session_only' => true]],
    ['POST', '/admins/{username}/convert', 'nethvoiceV2ConvertLocalAdmin', ['access' => 'superadmin', 'session_only' => true]],
    ['DELETE', '/admins/{username}/two-factor', 'nethvoiceV2ResetAdminTwoFactor', ['access' => 'superadmin', 'session_only' => true]],
];
