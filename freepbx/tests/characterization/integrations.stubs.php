<?php
// SPDX-License-Identifier: GPL-3.0-or-later

$templatesDir = "$run/templates";
@mkdir($templatesDir, 0700, true);
foreach (["$sandbox/rest/modules/cti.php", "$sandbox/rest/lib/libCTIIntegrations.php"] as $file) {
    if (is_file($file)) {
        file_put_contents($file, str_replace("'/var/lib/nethserver/nethcti/templates/customer_card'", var_export($templatesDir, true), file_get_contents($file)));
    }
}
require_once "$sandbox/rest/lib/libCTI.php";
(new ReflectionProperty(NethCTI::class, 'db'))->setValue(null, new FakeDatabase());
