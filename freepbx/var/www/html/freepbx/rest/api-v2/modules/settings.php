<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

use Psr\Http\Message\ResponseInterface as Response;
use Psr\Http\Message\ServerRequestInterface as Request;

require_once __DIR__ . '/../../lib/libSettings.php';

const NETHVOICE_V2_SETTINGS_COMPONENT = 'SETTINGS';

function nethvoiceV2SetPbxLanguage(Request $request, Response $response, array $args): Response
{
    $body = nethvoiceV2Body($request, ['language']);
    $language = $body['language'] ?? null;
    if (!is_string($language) || $language === '') {
        nethvoiceV2Invalid([nethvoiceV2FieldError('language', 'required')]);
    }
    if (!in_array($language, SETTINGS_PBX_LANGUAGES, true)) {
        nethvoiceV2Invalid([nethvoiceV2FieldError('language', 'not_found', $language)]);
    }
    settingsSetPbxLanguage($language);
    system('/var/www/html/freepbx/rest/lib/retrieveHelper.sh > /dev/null &');
    nethvoiceV2Log('INFO', NETHVOICE_V2_SETTINGS_COMPONENT, "pbx language set to $language");

    return nethvoiceV2Ok($response, 'pbx language saved', ['language' => $language]);
}
