<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

return [
    ['GET', '/outbound-routes', 'nethvoiceV2OutboundRoutes', ['access' => 'lookup']],
    ['GET', '/outbound-routes/templates', 'nethvoiceV2OutboundRouteTemplates', ['access' => 'lookup']],
    ['POST', '/outbound-routes/defaults', 'nethvoiceV2CreateDefaultOutboundRoutes', ['access' => 'routes']],
    ['PUT', '/outbound-routes/defaults', 'nethvoiceV2ReplaceDefaultOutboundRoutes', ['access' => 'routes']],
    ['PUT', '/outbound-routes/{id}/trunks', 'nethvoiceV2SetOutboundRouteTrunks', ['access' => 'routes']],
    ['GET', '/inbound-routes', 'nethvoiceV2InboundRoutes', ['access' => 'lookup']],
    ['DELETE', '/inbound-routes', 'nethvoiceV2DeleteInboundRoute', ['access' => 'routes']],
    ['GET', '/visual-plan', 'nethvoiceV2VisualPlan', ['access' => 'routes']],
    ['POST', '/visual-plan/changes', 'nethvoiceV2SaveVisualPlan', ['access' => 'superadmin']],
    ['PUT', '/visual-plan/layout', 'nethvoiceV2SaveVisualPlanLayout', ['access' => 'superadmin']],
    ['POST', '/recordings', 'nethvoiceV2UploadRecording', ['access' => 'superadmin']],
    ['GET', '/settings/language', 'nethvoiceV2PbxLanguage', ['access' => 'lookup']],
    ['POST', '/freepbx-sessions', 'nethvoiceV2OpenFreepbxSession', ['access' => 'superadmin', 'session_only' => true]],
];
