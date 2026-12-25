<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

return [
    ['GET', '/trunks', 'nethvoiceV2Trunks', ['access' => 'lookup']],
    ['POST', '/trunks', 'nethvoiceV2CreateTrunk', ['access' => 'trunks']],
    ['PATCH', '/trunks/{id}', 'nethvoiceV2UpdateTrunk', ['access' => 'trunks']],
    ['DELETE', '/trunks/{id}', 'nethvoiceV2DeleteTrunk', ['access' => 'trunks']],
    ['GET', '/providers', 'nethvoiceV2Providers', ['access' => 'lookup']],
    ['GET', '/codecs', 'nethvoiceV2Codecs', ['access' => 'trunks']],
    ['GET', '/host-networks', 'nethvoiceV2HostNetworks', ['access' => 'trunks']],
    ['GET', '/gateway-models', 'nethvoiceV2GatewayModels', ['access' => 'trunks']],
    ['GET', '/gateways', 'nethvoiceV2Gateways', ['access' => 'trunks']],
    ['POST', '/gateways', 'nethvoiceV2CreateGateway', ['access' => 'trunks']],
    ['PUT', '/gateways/{id}', 'nethvoiceV2UpdateGateway', ['access' => 'trunks']],
    ['DELETE', '/gateways/{id}', 'nethvoiceV2DeleteGateway', ['access' => 'trunks']],
    ['GET', '/gateways/{id}/configuration', 'nethvoiceV2GatewayConfiguration', ['access' => 'trunks', 'write_access' => true]],
];
