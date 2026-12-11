<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// FreePBX ajax.php skips the authentication for requests from loopback, and Traefik proxies every request
// from outside over loopback: freepbx-framework-ajax-proxied-loopback.patch keeps the shortcut only for
// requests without the headers Traefik adds. Runs the patched condition from the patch itself.

function check($condition, $message) {
    if (!$condition) { throw new RuntimeException($message); }
}

$patchFile = __DIR__ . '/../patches/freepbx-framework-ajax-proxied-loopback.patch';
$patch = (string) file_get_contents($patchFile);
check(str_starts_with($patch, "--- a/admin/libraries/BMO/Ajax.class.php\n+++ b/admin/libraries/BMO/Ajax.class.php\n"), 'the patch targets the framework Ajax class');

// The code after the patch: context and added lines of the hunk.
$after = [];
foreach (array_slice(explode("\n", $patch), 3) as $line) {
    if ($line !== '' && ($line[0] === ' ' || $line[0] === '+')) {
        $after[] = substr($line, 1);
    }
}
$code = implode("\n", $after);
$start = strpos($code, '$request_from_ip = ');
$end = strpos($code, '}', $start);
check($start !== false && $end !== false, 'the loopback check is in the patch');
$snippet = str_replace('$this->settings[\'authenticate\'] = false;', '$authenticate = false;', substr($code, $start, $end - $start + 1));
check(str_contains($snippet, '$authenticate = false;'), 'the patched check still turns the authentication off');
$authenticates = function (array $server) use ($snippet): bool {
    $_SERVER = $server;
    $authenticate = true;
    eval($snippet);
    return $authenticate;
};

foreach (['127.0.0.1', '::1'] as $address) {
    check(!$authenticates(['REMOTE_ADDR' => $address]), "a process on the node ($address) keeps the shortcut");
    foreach ([
        'Traefik' => ['HTTP_X_REAL_IP' => '203.0.113.7', 'HTTP_X_FORWARDED_FOR' => '203.0.113.7'],
        'only X-Forwarded-For' => ['HTTP_X_FORWARDED_FOR' => '127.0.0.1'],
        'only X-Real-Ip' => ['HTTP_X_REAL_IP' => '127.0.0.1'],
        'an empty header' => ['HTTP_X_FORWARDED_FOR' => ''],
        'Forwarded' => ['HTTP_FORWARDED' => 'for=127.0.0.1'],
    ] as $label => $headers) {
        check($authenticates(['REMOTE_ADDR' => $address] + $headers), "a proxied request ($label, $address) must authenticate");
    }
}
check($authenticates(['REMOTE_ADDR' => '192.0.2.10']), 'another address must authenticate');

$containerfile = (string) file_get_contents(__DIR__ . '/../Containerfile');
check(preg_match('#for framework_root in /var/www/html/freepbx /var/www/html/freepbx/admin/modules/framework/amp_conf/htdocs; do \\\\\n(?:[^\n]*\n){0,6}?\s+patch --batch --fuzz=0 -p1 -d "\$framework_root" < /tmp/nethvoice-core-patches/freepbx-framework-ajax-proxied-loopback\.patch \|\| exit 1; \\\\#', $containerfile) === 1,
    'the patch must be applied to the live framework and to its module copy, failing the build when it does not apply');

echo "PASS: FreePBX ajax.php authenticates every request that came through the proxy\n";
