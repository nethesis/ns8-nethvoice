<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

return [
    ['GET', '/me/password', 'nethvoiceV2OwnPasswordStatus', ['access' => 'lookup', 'session_only' => true]],
    ['PUT', '/me/password', 'nethvoiceV2ChangeOwnPassword', ['access' => 'lookup', 'session_only' => true]],
    ['GET', '/me/avatar', 'nethvoiceV2OwnAvatar', ['access' => 'lookup', 'session_only' => true]],
    ['PUT', '/me/avatar', 'nethvoiceV2SaveOwnAvatar', ['access' => 'lookup', 'session_only' => true]],
    ['DELETE', '/me/avatar', 'nethvoiceV2DeleteOwnAvatar', ['access' => 'lookup', 'session_only' => true]],
    ['GET', '/me/two-factor', 'nethvoiceV2OwnTwoFactor', ['access' => 'lookup', 'session_only' => true]],
    ['POST', '/me/two-factor/setup', 'nethvoiceV2StartTwoFactorSetup', ['access' => 'lookup', 'session_only' => true]],
    ['PUT', '/me/two-factor', 'nethvoiceV2EnableTwoFactor', ['access' => 'lookup', 'session_only' => true]],
    ['DELETE', '/me/two-factor', 'nethvoiceV2DisableTwoFactor', ['access' => 'lookup', 'session_only' => true]],
    ['GET', '/me/api-keys', 'nethvoiceV2OwnApiKeys', ['access' => 'lookup', 'session_only' => true]],
    ['POST', '/me/api-keys', 'nethvoiceV2CreateApiKey', ['access' => 'lookup', 'session_only' => true]],
    ['PATCH', '/me/api-keys/{id}', 'nethvoiceV2UpdateApiKey', ['access' => 'lookup', 'session_only' => true]],
    ['DELETE', '/me/api-keys/{id}', 'nethvoiceV2DeleteApiKey', ['access' => 'lookup', 'session_only' => true]],
];
