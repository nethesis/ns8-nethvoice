<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

return [
    ['GET', '/setup', 'nethvoiceV2SetupState', ['access' => 'lookup']],
    ['PUT', '/setup', 'nethvoiceV2SaveSetupStep', ['access' => 'superadmin']],
    ['PUT', '/setup/country', 'nethvoiceV2SaveSetupCountry', ['access' => 'superadmin']],
    ['POST', '/setup/complete', 'nethvoiceV2CompleteSetup', ['access' => 'superadmin']],
];
