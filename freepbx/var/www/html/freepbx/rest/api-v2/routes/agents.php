<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

return [
    ['GET', '/agents/access', 'nethvoiceV2AgentsAccess', ['access' => 'agents', 'session_only' => true]],
    ['GET', '/agents/catalog', 'nethvoiceV2AgentsCatalog', ['access' => 'agents', 'session_only' => true]],
    ['GET', '/agents/destinations', 'nethvoiceV2AgentsDestinations', ['access' => 'agents', 'session_only' => true]],
    ['GET', '/agents/profiles', 'nethvoiceV2AgentsProfiles', ['access' => 'agents', 'session_only' => true]],
    ['POST', '/agents/profiles', 'nethvoiceV2AgentsCreateProfile', ['access' => 'agents', 'session_only' => true]],
    ['GET', '/agents/profiles/{id}', 'nethvoiceV2AgentsProfile', ['access' => 'agents', 'session_only' => true]],
    ['PUT', '/agents/profiles/{id}', 'nethvoiceV2AgentsUpdateProfile', ['access' => 'agents', 'session_only' => true]],
    ['DELETE', '/agents/profiles/{id}', 'nethvoiceV2AgentsDeleteProfile', ['access' => 'agents', 'session_only' => true]],
    ['POST', '/agents/profiles/{id}/publish', 'nethvoiceV2AgentsPublishProfile', ['access' => 'agents', 'session_only' => true]],
    ['GET', '/agents/trunks', 'nethvoiceV2AgentsTrunks', ['access' => 'agents', 'session_only' => true]],
    ['POST', '/agents/trunks', 'nethvoiceV2AgentsCreateTrunk', ['access' => 'agents', 'session_only' => true]],
    ['POST', '/agents/trunks/models', 'nethvoiceV2AgentsTrunkModels', ['access' => 'agents', 'session_only' => true]],
    ['PUT', '/agents/trunks/{id}', 'nethvoiceV2AgentsUpdateTrunk', ['access' => 'agents', 'session_only' => true]],
    ['DELETE', '/agents/trunks/{id}', 'nethvoiceV2AgentsDeleteTrunk', ['access' => 'agents', 'session_only' => true]],
    ['GET', '/agents/trunks/{id}/voices', 'nethvoiceV2AgentsTrunkVoices', ['access' => 'agents', 'session_only' => true]],
    ['POST', '/agents/trunks/{id}/webhook', 'nethvoiceV2AgentsTrunkWebhook', ['access' => 'agents', 'session_only' => true]],
    ['POST', '/agents/sync', 'nethvoiceV2AgentsSync', ['access' => 'agents', 'session_only' => true]],
    ['GET', '/agents/runs', 'nethvoiceV2AgentsRuns', ['access' => 'agents', 'session_only' => true]],
    ['POST', '/agents/runs/search', 'nethvoiceV2AgentsSearchRuns', ['access' => 'agents', 'session_only' => true, 'read_access' => true]],
    ['GET', '/agents/runs/{id}', 'nethvoiceV2AgentsRun', ['access' => 'agents', 'session_only' => true]],
    ['GET', '/agents/runs/{id}/trace', 'nethvoiceV2AgentsRunTrace', ['access' => 'agents', 'session_only' => true]],
    ['GET', '/agents/monitoring/summary', 'nethvoiceV2AgentsMonitoringSummary', ['access' => 'agents', 'session_only' => true]],
    ['GET', '/agents/monitoring/health', 'nethvoiceV2AgentsMonitoringHealth', ['access' => 'agents', 'session_only' => true]],
];
