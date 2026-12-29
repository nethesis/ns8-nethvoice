<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// Replays every characterization/<section>.php against the v1 REST modules: the answers recorded before a v2 extraction must not change.

$sections = array_map(fn($file) => basename($file, '.php'), array_filter(
    glob(__DIR__ . '/characterization/*.php'),
    fn($file) => !in_array(basename($file), ['harness.php', 'sandbox.php'], true) && !str_ends_with($file, '.stubs.php')
));
sort($sections);
if (!$sections) {
    throw new RuntimeException('no characterization sections found');
}
$failed = [];
foreach ($sections as $section) {
    $command = escapeshellarg(PHP_BINARY) . ' ' . escapeshellarg(__DIR__ . '/characterization/harness.php') . ' ' . escapeshellarg($section) . ' 2>&1';
    exec($command, $output, $status);
    echo implode("\n", $output), "\n";
    if ($status !== 0) {
        $failed[] = $section;
    }
    $output = [];
}
if ($failed) {
    throw new RuntimeException('v1 characterization failed for: ' . implode(', ', $failed));
}
printf("PASS: v1 characterization, %d sections\n", count($sections));
