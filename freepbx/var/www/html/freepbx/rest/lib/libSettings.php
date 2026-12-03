<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

const SETTINGS_PBX_LANGUAGES = ['it', 'en'];

function settingsPbxLanguages(): array
{
    $defaultLanguage = FreePBX::create()->Soundlang->getLanguage();
    $res = array();
    foreach (SETTINGS_PBX_LANGUAGES as $lang) {
        if ($lang == $defaultLanguage) {
            $res[$lang] = array('default' => true);
        } else {
            $res[$lang] = array('default' => false);
        }
    }
    return $res;
}
