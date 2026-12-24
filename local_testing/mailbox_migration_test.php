<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// Usage: php local_testing/mailbox_migration_test.php 'mysql:host=127.0.0.1;port=3306'
// Requires a disposable MariaDB accepting root with an empty password.
if ($argc !== 2) {
    fwrite(STDERR, "Usage: php mailbox_migration_test.php MYSQL_DSN\n");
    exit(2);
}
$db = new PDO($argv[1], 'root', '', [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
// Refuse to overwrite an existing installation.
$db->exec('CREATE DATABASE asterisk');
$script = tempnam(sys_get_temp_dir(), 'mailbox-migration-');
try {
    foreach (['sip', 'rest_devices_phones'] as $table) {
        $db->exec(file_get_contents(__DIR__ . "/../mariadb/docker-entrypoint-initdb.d/10_asterisk.$table-schema.sql"));
    }
    $db->exec("CREATE TABLE asterisk.admin (variable varchar(80) PRIMARY KEY, value varchar(80));
        INSERT INTO asterisk.rest_devices_phones (extension, type) VALUES
            ('201', 'physical'), ('201', 'physical'), ('204', 'physical'), ('205', 'mobile'),
            ('206', 'customphysical'), (NULL, 'physical'), ('', 'physical');
        CREATE TABLE asterisk.sipsettings (keyword varchar(50), data varchar(255), seq int, type int);
        CREATE TABLE asterisk.kvstore_Sipsettings (`key` varchar(255) PRIMARY KEY, val text);
        CREATE TABLE asterisk.soundlang_packages (
            type varchar(20), module varchar(20), language varchar(20), author varchar(80),
            installed varchar(20), version varchar(20));
        CREATE TABLE asterisk.soundlang_prompts (filename varchar(255))");
    $initDir = __DIR__ . '/../freepbx/initdb.d';
    $source = file_get_contents($initDir . '/migration.php');
    // Resolve sibling migration scripts from the original directory.
    $source = str_replace('__DIR__', var_export($initDir, true), $source);
    $source = str_replace("include_once '/etc/freepbx_db.conf';",
        '$db = new PDO($argv[1], "root", "", [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]); $db->exec("USE asterisk");', $source, $replacements);
    if ($replacements !== 1) {
        throw new RuntimeException('Unable to isolate the migration database connection');
    }
    file_put_contents($script, $source);

    foreach ([1, 2, 3] as $version) {
        $db->exec("TRUNCATE asterisk.sip;
            TRUNCATE asterisk.sipsettings;
            REPLACE INTO asterisk.kvstore_Sipsettings VALUES
                ('pjsipcertid', '1'), ('tlsport-0.0.0.0', '20216'),
                ('rtpstart', '10000'), ('voicecodecs', '{\"g722\":1,\"alaw\":2}');
            INSERT INTO asterisk.sipsettings VALUES
                ('tlsenable', 'yes', 10, 0), ('csipcertid', '1', 0, 0),
                ('bindport', '5160', 1, 0), ('sendrpid', 'yes', 1, 9),
                ('tlsbindport', '5161', 0, 0), ('tlsenable', 'custom', 2, 9),
                ('alaw', '1', 0, 1);
            REPLACE INTO asterisk.admin VALUES ('MIGRATION_SCRIPT', '$version');
            INSERT INTO asterisk.sip (id, keyword, data, flags) VALUES
                ('201', 'account', '201', 1),
                ('201', 'mailbox', '201@default', 2),
                ('202', 'mailbox', '201@default', 3),
                ('202', 'accountcode', '202', 4),
                ('202', 'mwi_subscription', 'auto', 5),
                ('203', 'mailbox', '', 6),
                ('204', 'account', '', 7),
                ('204', 'mailbox', '', 8),
                ('205', 'account', '205', 9),
                ('206', 'context', 'from-internal', 10)");
        $before = $db->query('SELECT * FROM asterisk.sip ORDER BY id, keyword')->fetchAll(PDO::FETCH_ASSOC);
        $pjsipBefore = $db->query('SELECT * FROM asterisk.kvstore_Sipsettings ORDER BY `key`')->fetchAll(PDO::FETCH_ASSOC);
        $expectedSettings = $db->query('SELECT * FROM asterisk.sipsettings ORDER BY keyword, type, seq')->fetchAll(PDO::FETCH_ASSOC);
        foreach ($expectedSettings as &$setting) {
            if ($setting['keyword'] === 'tlsenable' && (int)$setting['type'] === 0) {
                $setting['data'] = 'no';
            }
        }
        unset($setting);
        $db->exec("INSERT INTO asterisk.sip VALUES
            ('204', 'send_connected_line', 'yes', 11),
            ('206', 'send_connected_line', 'no', 12),
            ('tr-peer-1', 'send_connected_line', 'no', 13)");
        // Only the original FreePBX 17 upgrade changes an existing 'no' to 'yes'.
        $expectedConnectedLine = [
            ['201', 'yes', 0], ['204', 'yes', 11], ['205', 'yes', 0],
            ['206', $version === 1 ? 'yes' : 'no', 12], ['tr-peer-1', 'no', 13],
        ];
        $expected = array_values(array_filter($before, static function ($row) {
            return !($row['keyword'] === 'mailbox' && in_array($row['id'], ['202', '203'], true));
        }));
        foreach ([1, 2] as $run) {
            $process = proc_open([PHP_BINARY, $script, $argv[1]], [1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes);
            $output = stream_get_contents($pipes[1]) . stream_get_contents($pipes[2]);
            fclose($pipes[1]);
            fclose($pipes[2]);
            if (proc_close($process) !== 0) {
                throw new RuntimeException("Migration failed: $output");
            }
            $connectedLine = $db->query("SELECT id, data, flags FROM asterisk.sip
                WHERE keyword = 'send_connected_line' ORDER BY id")->fetchAll(PDO::FETCH_NUM);
            if ($connectedLine !== $expectedConnectedLine) {
                throw new RuntimeException("Version $version, run $run: unexpected send_connected_line rows " . json_encode($connectedLine));
            }
            $actual = $db->query("SELECT * FROM asterisk.sip WHERE keyword <> 'send_connected_line' ORDER BY id, keyword")->fetchAll(PDO::FETCH_ASSOC);
            if ($actual !== $expected) {
                throw new RuntimeException("Version $version, run $run: invalid mailbox cleanup or unrelated settings changed");
            }
            if ($db->query('SELECT * FROM asterisk.sipsettings ORDER BY keyword, type, seq')->fetchAll(PDO::FETCH_ASSOC) !== $expectedSettings) {
                throw new RuntimeException('chan_sip TLS was not disabled or other sipsettings rows changed');
            }
            if ($db->query('SELECT * FROM asterisk.kvstore_Sipsettings ORDER BY `key`')->fetchAll(PDO::FETCH_ASSOC) !== $pjsipBefore) {
                throw new RuntimeException('PJSIP settings changed during chan_sip cleanup');
            }
            if ($db->query("SELECT value FROM asterisk.admin WHERE variable = 'MIGRATION_SCRIPT'")->fetchColumn() !== '3') {
                throw new RuntimeException('Migration completion marker changed');
            }
        }
        echo "PASS: migration version $version, connected line, mailbox, chan_sip TLS and repeat execution\n";
    }
} finally {
    unlink($script);
    $db->exec('DROP DATABASE asterisk');
}
