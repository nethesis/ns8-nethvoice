<?php
// SPDX-License-Identifier: GPL-3.0-or-later

if (!function_exists('_')) {
    function _($text) { return $text; }
}

function check($condition, $message) {
    if (!$condition) { throw new RuntimeException($message); }
}

function render_nethdash(array $settings) {
    global $amp_conf;
    $amp_conf = $settings;
    ob_start();
    include __DIR__ . '/../var/www/html/freepbx/admin/modules/nethdash/views/default.php';
    return ob_get_clean();
}

$html = render_nethdash(['FREEPBX_SYSTEM_IDENT' => 'NethVoice', 'DASHBOARD_FREEPBX_BRAND' => 'Acme Voice']);
check(str_contains($html, '<h1>Acme Voice</h1>'), 'The home page shows the brand name');
check(str_contains($html, '>Back to Acme Voice interface</a>'), 'The back link names the brand');
check(!str_contains($html, 'NethVoice'), 'The system identity is not shown as the brand');
check(str_contains($html, '<a href="/nethvoice/">'), 'The back link opens the administration interface');

$html = render_nethdash(['DASHBOARD_FREEPBX_BRAND' => "R&D &quot;Voce&quot; D'Angelo"]);
check(str_contains($html, '<h1>R&amp;D &quot;Voce&quot; D&#039;Angelo</h1>'), 'Brand names are escaped once');

$html = render_nethdash(['DASHBOARD_FREEPBX_BRAND' => 'Acme</h1><script>alert(1)</script>']);
check(!str_contains($html, '<script>'), 'Markup in the brand name is escaped');
check(str_contains($html, '<a href="/nethvoice/">'), 'The brand name does not change the back link');

$html = render_nethdash([]);
check(str_contains($html, '<h1>NethVoice</h1>'), 'An empty brand falls back to NethVoice');

echo "nethdash brand tests passed\n";
