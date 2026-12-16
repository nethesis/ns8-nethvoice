<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// FreePBX Media::cleanFileName() builds the file name of an uploaded system recording. A letter missing from
// its replacement table, such as "ì", made the last preg_replace fail and the name empty, so two recordings
// overwrote the same custom/.wav file. freepbx-framework-media-clean-file-name.patch fixes it: runs the
// patched function from the patch itself.

function check($condition, $message) {
    if (!$condition) { throw new RuntimeException($message); }
}

$patchFile = __DIR__ . '/../patches/freepbx-framework-media-clean-file-name.patch';
$patch = (string) file_get_contents($patchFile);
check(str_starts_with($patch, "--- a/admin/libraries/media/Media/Media.php\n+++ b/admin/libraries/media/Media/Media.php\n"), 'the patch targets the framework Media class');

// The code before and after the patch: context lines plus removed or added lines of the hunk.
$before = [];
$after = [];
foreach (array_slice(explode("\n", $patch), 3) as $line) {
    if ($line === '') { continue; }
    if ($line[0] === ' ' || $line[0] === '-') { $before[] = substr($line, 1); }
    if ($line[0] === ' ' || $line[0] === '+') { $after[] = substr($line, 1); }
}
$function = function (array $lines, string $name): string {
    $code = implode("\n", $lines);
    $start = strpos($code, '$find');
    $end = strpos($code, 'return $name;', $start);
    check($start !== false && $end !== false, 'the function body is in the patch');
    return "function $name(\$name) {\n\$name = pathinfo(\$name, PATHINFO_FILENAME);\n" . substr($code, $start, $end - $start) . "return \$name;\n}";
};
eval($function($before, 'clean_before'));
eval($function($after, 'clean_after'));

check(function_exists('iconv'), 'the test needs iconv, as the FreePBX image has');
check((string) clean_before('Apertura Martedì.wav') === '', 'the original function loses the name (the bug this patch fixes)');

foreach ([
    'Apertura Martedì.wav' => 'Apertura_Martedi',
    'Chiusura martedì.mp3' => 'Chiusura_martedi',
    'Però così.wav' => 'Pero_cosi',
    'Ángel Ñandú.wav' => 'Angel_Nandu',
    'ÌÒÙ.wav' => 'IOU',
    'Città.wav' => 'Citta',
    'perché.wav' => 'perche',
    'Chiusura Extra.wav' => 'Chiusura_Extra',
    'benvenuto.wav' => 'benvenuto',
] as $file => $expected) {
    $name = clean_after($file);
    check($name === $expected, "$file becomes [$expected], not [" . var_export($name, true) . "]");
    $old = (string) clean_before($file);
    check($old === '' || $old === $name, "$file keeps the name it had before the patch");
}
// Letters outside ISO-8859-1 are left to iconv, as before the patch (on glibc, Œuvre becomes OEuvre).
foreach (['Œuvre.wav', 'cœur.wav', 'Œ.wav'] as $file) {
    check(clean_after($file) === clean_before($file), "$file keeps the name it had before the patch");
}

// A Latin-1 letter neither table knows is dropped alone, the rest of the name stays.
check(clean_after('Chiusura ¿.wav') === 'Chiusura_', 'a leftover Latin-1 character does not empty the name');

$containerfile = (string) file_get_contents(__DIR__ . '/../Containerfile');
check(preg_match('#for framework_root in /var/www/html/freepbx /var/www/html/freepbx/admin/modules/framework/amp_conf/htdocs; do \\\\\n(?:[^\n]*\n){0,8}?\s+patch --batch --fuzz=0 -p1 -d "\$framework_root" < /tmp/nethvoice-core-patches/freepbx-framework-media-clean-file-name\.patch \|\| exit 1; \\\\#', $containerfile) === 1,
    'the patch must be applied to the live framework and to its module copy, failing the build when it does not apply');

echo "PASS: FreePBX keeps the file name of recordings with accented letters\n";
