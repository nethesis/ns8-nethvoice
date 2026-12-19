<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// The cleanup of a user domain change (configure_users.php): the destinations that reach a deleted
// extension or its voicemail box, and what the step after the start removes from the Asterisk database
// and from Tancredi.

const CONFIGURE_USERS_TEST = true;
putenv('USER_DOMAIN_CLEANUP_FILE=' . sys_get_temp_dir() . '/configure-users-test-cleanup.json');
require __DIR__ . '/../configure_users.php';

function check($condition, $message) {
    if (!$condition) { throw new RuntimeException($message); }
}

final class FakeAstman {
    public array $db = [];
    public array $requests = [];
    // app_queue rewrites the key of the queue when a persistent member is removed
    public function send_request($action, $parameters) {
        $this->requests[] = [$action, $parameters];
        if ($action === 'QueueRemove') {
            $key = 'Queue/PersistentMembers/' . $parameters['Queue'];
            $members = array_filter(explode('|', $this->db[$key] ?? ''), fn($m) => $m !== '' && explode(';', $m)[0] !== $parameters['Interface']);
            if ($members === []) { unset($this->db[$key]); } else { $this->db[$key] = implode('|', $members); }
        }
        return ['Response' => 'Success'];
    }
    public function database_deltree($family) {
        foreach (array_keys($this->db) as $key) {
            if ($key === $family || str_starts_with($key, $family . '/')) { unset($this->db[$key]); }
        }
    }
    public function database_show($family) {
        $shown = [];
        foreach ($this->db as $key => $value) {
            if (str_starts_with($key, $family . '/')) { $shown['/' . $key] = $value; }
        }
        return $shown;
    }
    public function database_del($family, $key) { unset($this->db["$family/$key"]); return true; }
    public function database_put($family, $key, $value) { $this->db["$family/$key"] = $value; return true; }
}

$tests = [];

$tests['every destination to the extension or to its voicemail box is rewritten'] = function () {
    check(user_domain_destinations('201') === [
        'from-did-direct,201,1', 'ext-local,201,1',
        'ext-local,vmb201,1', 'ext-local,vmu201,1', 'ext-local,vms201,1', 'ext-local,vmi201,1',
    ], 'unexpected destinations: ' . json_encode(user_domain_destinations('201')));
    $source = file_get_contents(__DIR__ . '/../configure_users.php');
    check(str_contains($source, '$destinations = user_domain_destinations($extension);') && str_contains($source, '` IN (\' . implode'), 'the domain change uses the list');
    check(str_contains($source, 'DELETE FROM `kvstore_FreePBX_modules_Nethcti3` WHERE `id` IN ("adminphones", "adminphone")'), 'the domain change keeps the administrator phones of the previous domain');

    // the statement of the domain change, on a time condition and an inbound route
    $db = new PDO('sqlite::memory:');
    $db->exec('CREATE TABLE timeconditions (truegoto TEXT, falsegoto TEXT)');
    $db->exec("INSERT INTO timeconditions VALUES ('ext-local,vmb201,1', 'ext-local,vmb2010,1'), ('ext-local,vmi201,1', 'from-did-direct,202,1')");
    foreach (['truegoto', 'falsegoto'] as $field) {
        $destinations = user_domain_destinations('201');
        $db->prepare('UPDATE `timeconditions` SET `' . $field . '` = "app-blackhole,hangup,1" WHERE `' . $field . '` IN (' . implode(',', array_fill(0, count($destinations), '?')) . ')')->execute($destinations);
    }
    $rows = $db->query('SELECT truegoto, falsegoto FROM timeconditions')->fetchAll(PDO::FETCH_NUM);
    check($rows === [['app-blackhole,hangup,1', 'ext-local,vmb2010,1'], ['app-blackhole,hangup,1', 'from-did-direct,202,1']], 'only the deleted extension: ' . json_encode($rows));
};

$tests['a retried domain change still cleans the extensions whose records were already deleted'] = function () {
    @unlink(USER_DOMAIN_CLEANUP_FILE);
    $db = new PDO('sqlite::memory:');
    $db->exec('CREATE TABLE users (extension TEXT)');
    $db->exec('CREATE TABLE devices (id TEXT, tech TEXT)');
    $db->exec("INSERT INTO users VALUES ('202')");
    $db->exec("INSERT INTO devices VALUES ('202', 'pjsip'), ('91203', 'pjsip'), ('tr-1', 'sip')");
    check(user_domain_cleanup_extensions($db) === ['202', '91203'], 'first run: ' . json_encode(user_domain_cleanup_extensions($db)));
    user_domain_cleanup_add(['201', '202', '91203']);
    $db->exec('DELETE FROM users');
    $db->exec('DELETE FROM devices');
    $extensions = user_domain_cleanup_extensions($db);
    sort($extensions);
    check($extensions === ['201', '202', '91203'], 'the retry keeps the pending extensions: ' . json_encode($extensions));
    @unlink(USER_DOMAIN_CLEANUP_FILE);
};

$tests['the extensions kept for removed users are forgotten when the domain changes'] = function () {
    $source = file_get_contents(__DIR__ . '/../configure_users.php');
    $block = substr($source, strpos($source, '} elseif (!empty($old_domain) && !empty($new_domain) && $old_domain !== $new_domain) {'));
    $forget = strpos($block, 'DELETE FROM `rest_orphan_extensions`');
    check($forget !== false && $forget < strpos($block, 'SET `value` = ? WHERE `keyword` = "USER_DOMAIN"'), 'the domain change keeps the extensions of the removed users of the previous domain');
};

$tests['the origins of the users are forgotten when the domain changes'] = function () {
    $source = file_get_contents(__DIR__ . '/../configure_users.php');
    $block = substr($source, strpos($source, '} elseif (!empty($old_domain) && !empty($new_domain) && $old_domain !== $new_domain) {'));
    $forget = strpos($block, "if (\$has_table('rest_users_origin')) {\n\t\t\$db->prepare('DELETE FROM `rest_users_origin`')->execute();");
    check($forget !== false && $forget < strpos($block, 'SET `value` = ? WHERE `keyword` = "USER_DOMAIN"'), 'the domain change keeps the origins of the users of the previous domain');
};

$tests['the persistent queue members of the deleted extensions are removed'] = function () {
    $value = 'Local/201@from-queue/n;0;0;Alice;hint:201@ext-local;;0|Local/2010@from-queue/n;0;0;Bob;hint:2010@ext-local;;0|SIP/trunk;0;0;x;;;0';
    check(user_domain_queue_members_without($value, ['201']) === 'Local/2010@from-queue/n;0;0;Bob;hint:2010@ext-local;;0|SIP/trunk;0;0;x;;;0', 'only the members of 201');
    check(user_domain_queue_members_without('Local/201@from-queue/n;0;0;Alice;;;0', ['201']) === '', 'nothing left');
    check(user_domain_queue_members_without($value, []) === $value, 'nothing to remove');
};

$tests['the Asterisk database keys of the deleted extensions go, idempotently'] = function () {
    $astman = new FakeAstman();
    $astman->db = [
        'AMPUSER/201/cidname' => 'Alice', 'AMPUSER/202/cidname' => 'Carol', 'DEVICE/91201/user' => '201',
        'CustomPresence/201' => 'available', 'CustomPresence/91201' => 'dnd', 'CustomPresence/2010' => 'away', 'CustomPresence/202' => 'away',
        'CF/201' => '333', 'QPENALTY/401/agents/201' => '0',
        'Queue/PersistentMembers/401' => 'Local/201@from-queue/n;0;0;Alice;;;0|Local/202@from-queue/n;0;0;Carol;;;0',
        'Queue/PersistentMembers/402' => 'Local/91201@from-queue/n;0;0;Alice;;;0',
        'NETHVOICE_ADMINPHONE/trunks/770000' => 'boss',
    ];
    $removed = ['201', '91201'];
    user_domain_cleanup_astdb($astman, $removed, ['401', '402']);
    $expected = ['AMPUSER/202/cidname' => 'Carol', 'CustomPresence/2010' => 'away', 'CustomPresence/202' => 'away',
        'Queue/PersistentMembers/401' => 'Local/202@from-queue/n;0;0;Carol;;;0'];
    ksort($astman->db);
    ksort($expected);
    check($astman->db === $expected, 'unexpected keys: ' . json_encode($astman->db));
    $removes = array_values(array_filter($astman->requests, fn($r) => $r[0] === 'QueueRemove'));
    check($removes === [['QueueRemove', ['Queue' => '401', 'Interface' => 'Local/201@from-queue/n']], ['QueueRemove', ['Queue' => '402', 'Interface' => 'Local/91201@from-queue/n']]], 'removed from the running queues: ' . json_encode($removes));
    $before = $astman->db;
    $astman->requests = [];
    user_domain_cleanup_astdb($astman, $removed, ['401', '402']);
    check($astman->db === $before && array_filter($astman->requests, fn($r) => $r[0] === 'QueueRemove') === [], 'a second run changes nothing');
    $astman->requests = [];
    user_domain_cleanup_astdb($astman, [], ['401']);
    check($astman->requests === [] && $astman->db === $before, 'no extension, nothing to do');
};

$tests['the unassigned phones are released in Tancredi once it answers'] = function () {
    check(user_domain_release_phones(null, fn() => true, 1, '/nonexistent') === false, 'without nethcti3 nothing happens');
    eval('function nethcti3_release_unassigned_phones($db, $url, $username, $secretkey) { $GLOBALS["released"][] = [$url, $username, $secretkey]; }');
    putenv('TANCREDIPORT=20180');
    $db = new PDO('sqlite::memory:');
    $db->exec('CREATE TABLE ampusers (username TEXT, password_sha1 TEXT, sections TEXT)');
    $db->exec("INSERT INTO ampusers VALUES ('admin', 'hash', '*')");
    $config = tempnam(sys_get_temp_dir(), 'config');
    file_put_contents($config, "<?php\n\$config = ['settings' => ['secretkey' => 'secret']];\n");
    $GLOBALS['released'] = [];
    check(@user_domain_release_phones($db, fn() => false, 1, $config) === false && $GLOBALS['released'] === [], 'an unavailable Tancredi releases nothing');
    check(user_domain_release_phones($db, fn() => true, 1, $config) === true, 'released');
    check($GLOBALS['released'] === [['http://127.0.0.1:20180/tancredi/api/v1/', 'admin', sha1('admin' . 'hash' . 'secret')]], 'with the credentials of nethcti3: ' . json_encode($GLOBALS['released']));
    $db->exec('DELETE FROM ampusers');
    check(@user_domain_release_phones($db, fn() => true, 1, $config) === false, 'without the admin user nothing is released');
    unlink($config);
};

$failed = 0;
foreach ($tests as $name => $test) {
    try {
        $test();
        echo "ok - $name\n";
    } catch (Throwable $e) {
        $failed++;
        echo "not ok - $name: " . $e->getMessage() . "\n";
    }
}
if ($failed > 0) {
    echo "FAIL: $failed tests\n";
    exit(1);
}
echo 'PASS: ' . count($tests) . " tests\n";
