<?php
// SPDX-License-Identifier: GPL-3.0-or-later

return [
    'modules' => ['settings.php'],
    'cases' => [
        ['name' => 'default language set to italian', 'method' => 'POST', 'path' => '/settings/defaultlanguage', 'body' => ['lang' => 'it']],
        ['name' => 'default language set to english', 'method' => 'POST', 'path' => '/settings/defaultlanguage', 'body' => ['lang' => 'en']],
        ['name' => 'default language with a control character for a limited administrator', 'as' => 'limited', 'method' => 'POST', 'path' => '/settings/defaultlanguage', 'body' => ['lang' => "it\n"]],
        ['name' => 'default language with a control character for a superadmin', 'method' => 'POST', 'path' => '/settings/defaultlanguage', 'body' => ['lang' => "it\n"]],
        ['name' => 'default language without a body', 'method' => 'POST', 'path' => '/settings/defaultlanguage'],
    ],
];
