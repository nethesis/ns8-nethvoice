<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

return [
    ['POST', '/phones', 'nethvoiceV2AddPhone', ['access' => 'phones']],
    ['PUT', '/phones/admin-password', 'nethvoiceV2SetPhonesAdminPassword', ['access' => 'phones']],
    ['PATCH', '/phones/{mac}', 'nethvoiceV2UpdatePhone', ['access' => 'phones']],
    ['DELETE', '/phones/{mac}', 'nethvoiceV2DeletePhone', ['access' => 'phones']],
    ['PUT', '/phones/{mac}/assignment', 'nethvoiceV2AssignPhone', ['access' => ['users', 'phones']]],
    ['DELETE', '/phones/{mac}/assignment', 'nethvoiceV2UnassignPhone', ['access' => ['users', 'phones']]],
    ['POST', '/phones/{mac}/reconfigure', 'nethvoiceV2ReconfigurePhone', ['access' => 'phones']],
    ['PUT', '/phones/{mac}/remote-provisioning', 'nethvoiceV2RegisterPhoneRemoteProvisioning', ['access' => 'phones']],
];
