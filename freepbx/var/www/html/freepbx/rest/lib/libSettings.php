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

function settingsSetPbxLanguage($lang): void
{
    global $amp_conf;
    FreePBX::create()->Soundlang->setLanguage($lang);
    switch ($lang) {
        case 'en':
            $tonescheme = 'us';
        break;
        default:
            $tonescheme = $lang;
        break;
    }
    FreePBX::create()->Core->config->set_conf_values(array('TONEZONE'=>$tonescheme),true,$amp_conf['AS_OVERRIDE_READONLY']);
}
