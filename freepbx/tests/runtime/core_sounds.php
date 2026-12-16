<?php
// Run only in the disposable runtime test image, without a sounds volume.
$admin = '/var/www/html/freepbx/admin';
require $admin.'/libraries/Composer/vendor/autoload.php';
require $admin.'/libraries/Console/Reload.class.php';

class FreePBX {
    public static function create() {
        return (object)['Config' => new self(), 'Notifications' => new self()];
    }
    public function get($key) { return $key === 'ASTVARLIBDIR' ? '/var/lib/asterisk' : '/etc/asterisk'; }
    public function delete(...$args) {}
}

$core = $admin.'/modules/core';
$prompts = glob('/var/lib/asterisk/sounds/en/*.sln');
$originals = [];
foreach ($prompts as $prompt) {
    if (is_file($core.'/sounds/en/'.basename($prompt))) {
        $originals[$prompt] = hash_file('sha256', $prompt);
    }
}
if (!$originals) {
    throw new RuntimeException('No shared English prompts found');
}
$reload = new FreePBX\Console\Command\Reload();
$link = new ReflectionMethod($reload, 'symlink_sound_dirs');
$link->invoke($reload, $core);
$link->invoke($reload, $core);
foreach ($originals as $prompt => $hash) {
    if (!is_link($prompt) || hash_file('sha256', $prompt) !== $hash) {
        throw new RuntimeException("Expected a link preserving the original audio for $prompt");
    }
}
echo "PASS: Core links preserve ".count($originals)." English prompts across reloads\n";

// Exercise the conflict branch on a private file, away from installed prompts.
const FPBX_LOG_ERROR = 1;
function freepbx_log($level, $message) {
    if (!str_contains($message, 'already exists, and is not a symlink')) {
        throw new RuntimeException($message);
    }
}
$custom = tempnam(sys_get_temp_dir(), 'custom-prompt-');
try {
    file_put_contents($custom, 'local recording');
    $source = $core.'/sounds/en/'.basename(array_key_first($originals));
    $symlink = new ReflectionMethod($reload, 'do_symlink');
    $symlink->invoke($reload, $source, $custom, 'sounds', $core);
    if (is_link($custom) || file_get_contents($custom) !== 'local recording') {
        throw new RuntimeException('Custom prompt was overwritten');
    }
} finally {
    unlink($custom);
}
echo "PASS: Core leaves customized recordings intact\n";
