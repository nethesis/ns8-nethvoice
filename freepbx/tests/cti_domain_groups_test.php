<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// Import the groups of the user domain, as FreePBX User Manager synchronizes them, into the NethVoice CTI groups against SQLite.

$rest = __DIR__ . '/../var/www/html/freepbx/rest';
require $rest . '/lib/libCTIDomainGroups.php';

$logFile = tempnam(sys_get_temp_dir(), 'domain-groups-log');
ini_set('log_errors', '1');
ini_set('error_log', $logFile);

function check($condition, $message) {
    if (!$condition) { throw new RuntimeException($message); }
}

function logged(): string {
    return (string) file_get_contents($GLOBALS['logFile']);
}

function clearLog(): void {
    file_put_contents($GLOBALS['logFile'], '');
}

function database(): PDO {
    $db = new PDO('sqlite::memory:');
    $db->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
    foreach ([
        "CREATE TABLE userman_directories (id INTEGER PRIMARY KEY, name TEXT, driver TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 0)",
        "CREATE TABLE userman_groups (id INTEGER PRIMARY KEY AUTOINCREMENT, auth TEXT, authid TEXT, groupname TEXT, users BLOB)",
        "CREATE TABLE userman_users (id INTEGER PRIMARY KEY, username TEXT NOT NULL)",
        "CREATE TABLE rest_cti_groups (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE COLLATE NOCASE)",
        "CREATE TABLE rest_cti_users_groups (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, group_id INTEGER NOT NULL, UNIQUE (user_id, group_id))",
        "CREATE TABLE rest_cti_permissions (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, displayname TEXT, description TEXT)",
        "CREATE TABLE rest_cti_domain_groups (domain_id TEXT NOT NULL PRIMARY KEY, domain_name TEXT NOT NULL, group_id INTEGER NULL, state TEXT NOT NULL, members TEXT NOT NULL, created_at TEXT NOT NULL, synced_at TEXT NOT NULL)",
        "INSERT INTO userman_directories VALUES (1, 'PBX Internal Directory', 'Freepbx', 1), (2, 'NethServer8', 'Openldap2', 1), (3, 'Old directory', 'Msad2', 0)",
        "INSERT INTO userman_users VALUES (1, 'administrator'), (2, 'alice'), (3, 'bob'), (4, 'carol'), (5, 'dave'), (6, 'erin')",
        "INSERT INTO userman_groups (auth, authid, groupname, users) VALUES ('1', NULL, 'All Users', '[2,3,4]')",
        "INSERT INTO userman_groups (auth, authid, groupname, users) VALUES ('3', 'uuid-old', 'Warehouse', '[2]')",
    ] as $statement) {
        $db->exec($statement);
    }
    return $db;
}

function creator(PDO $db, array &$created): callable {
    return function (string $name) use ($db, &$created) {
        $created[] = $name;
        $db->prepare('INSERT INTO rest_cti_groups (name) VALUES (?)')->execute([$name]);
        $db->prepare('INSERT INTO rest_cti_permissions (name, displayname, description) VALUES (?, ?, ?)')->execute([ctiGroupPermissionName($name), 'Group: ' . $name, 'Group: ' . $name . ': of presence panel']);
        $sth = $db->prepare('SELECT id FROM rest_cti_groups WHERE name = ?');
        $sth->execute([$name]);
        return $sth->fetchColumn();
    };
}

function ldapGroup(PDO $db, string $authid, string $name, array $users): void {
    $sth = $db->prepare('SELECT COUNT(*) FROM userman_groups WHERE authid = ?');
    $sth->execute([$authid]);
    if ((int) $sth->fetchColumn() > 0) {
        $db->prepare('UPDATE userman_groups SET groupname = ?, users = ? WHERE authid = ?')->execute([$name, json_encode($users), $authid]);
        return;
    }
    $db->prepare("INSERT INTO userman_groups (auth, authid, groupname, users) VALUES ('2', ?, ?, ?)")->execute([$authid, $name, json_encode($users)]);
}

function wizardGroups(PDO $db): array {
    $groups = [];
    foreach ($db->query('SELECT id, name FROM rest_cti_groups ORDER BY id')->fetchAll(PDO::FETCH_ASSOC) as $row) {
        $sth = $db->prepare('SELECT user_id FROM rest_cti_users_groups WHERE group_id = ? ORDER BY user_id');
        $sth->execute([$row['id']]);
        $groups[$row['name']] = array_map('intval', $sth->fetchAll(PDO::FETCH_COLUMN));
    }
    return $groups;
}

function groupId(PDO $db, string $name): int {
    $sth = $db->prepare('SELECT id FROM rest_cti_groups WHERE name = ?');
    $sth->execute([$name]);
    return (int) $sth->fetchColumn();
}

function linkRow(PDO $db, string $authid): ?array {
    $sth = $db->prepare('SELECT * FROM rest_cti_domain_groups WHERE domain_id = ?');
    $sth->execute([$authid]);
    $row = $sth->fetch(PDO::FETCH_ASSOC);
    return $row === false ? null : $row;
}

function runImport(PDO $db, array &$created, ?callable $create = null): array {
    return ctiDomainGroupsImport($db, 'nethvoice3', $create ?? creator($db, $created), fn() => '2026-12-04 10:00:00');
}

$tests = [];

$tests['excludes the access groups of every instance, domain admins and built-in groups'] = function () {
    $excluded = ['domain admins', 'Domain Admins', 'nethvoice3-admins', 'nethvoice3-users', 'nethvoice3-voiceagents', 'nethvoice3-readonly', 'nethvoice3-settings', 'nethvoice3-members', 'nethvoice-members', 'nethvoice7-trunks', 'nethvoice7-members', 'NETHVOICE12-ADMINS', 'Administrators', 'Schema Admins', 'Enterprise Admins', 'Account Operators', 'Domain Users', 'Domain Guests', 'Domain Computers', 'Domain Controllers', 'Read-only Domain Controllers', 'Enterprise Read-only Domain Controllers', 'Cloneable Domain Controllers', 'Group Policy Creator Owners', 'Protected Users', 'Key Admins', 'Enterprise Key Admins', 'DnsAdmins', 'DnsUpdateProxy', 'Cert Publishers', 'RAS and IAS Servers', 'Allowed RODC Password Replication Group', 'Denied RODC Password Replication Group', 'Users', 'Guests', 'Replicator', 'locals', ' ', ''];
    foreach ($excluded as $name) {
        check(ctiDomainGroupExcluded($name, 'nethvoice3'), "$name must be excluded");
    }
    foreach (['Sales', 'Support team', 'nethvoice3-sales', 'nethvoice fans', 'Domain Users Italy', 'admins'] as $name) {
        check(!ctiDomainGroupExcluded($name, 'nethvoice3'), "$name must be imported");
    }
    check(ctiDomainGroupExcluded('nethvoice3-members', null) && ctiDomainGroupExcluded('nethvoice3-admins', null), 'the access groups must be excluded also without a prefix');
    check(ctiDomainGroupExcluded('nethvoicetest-members', 'nethvoicetest') && ctiDomainGroupExcluded('nethvoicetest-settings', 'nethvoicetest'), 'the groups of a custom prefix must be excluded');
};

$tests['imports a group seen for the first time with the NethVoice users only'] = function () {
    $db = database();
    $created = [];
    ldapGroup($db, 'uuid-sales', 'Sales', [2, 3, 99, 1]);
    ldapGroup($db, 'uuid-members', 'nethvoice3-members', [2, 3, 4]);
    ldapGroup($db, 'uuid-admins', 'domain admins', [1]);
    $report = runImport($db, $created);
    check($created === ['Sales'], 'only Sales must be created: ' . json_encode($created));
    check(wizardGroups($db) === ['Sales' => [2, 3]], 'unexpected groups: ' . json_encode(wizardGroups($db)));
    $link = linkRow($db, 'uuid-sales');
    check($link['state'] === 'linked' && (int) $link['group_id'] === groupId($db, 'Sales') && $link['members'] === '[2,3]' && $link['domain_name'] === 'Sales', 'unexpected link: ' . json_encode($link));
    check($report['created'] === ['Sales'] && $report['members_added'] === 2 && ctiDomainGroupsChanged($report), 'unexpected report: ' . json_encode($report));
    check(ctiDomainGroupsLinkedIds($db) === [groupId($db, 'Sales') => true], 'the group must be listed as imported');
    check(linkRow($db, 'uuid-old') === null && linkRow($db, 'name:all users') === null, 'groups of inactive or internal directories must be ignored');
    check($db->query("SELECT COUNT(*) FROM rest_cti_permissions WHERE name = 'grp_sales'")->fetchColumn() == 1, 'the presence panel permission must be created with the group');
};

$tests['a second import changes nothing'] = function () {
    $db = database();
    $created = [];
    ldapGroup($db, 'uuid-sales', 'Sales', [2, 3]);
    runImport($db, $created);
    $before = $db->query('SELECT * FROM rest_cti_domain_groups')->fetchAll(PDO::FETCH_ASSOC);
    $report = ctiDomainGroupsImport($db, 'nethvoice3', creator($db, $created), fn() => '2026-12-05 10:00:00');
    check(!ctiDomainGroupsChanged($report) && $created === ['Sales'], 'nothing must change: ' . json_encode($report));
    check($db->query('SELECT * FROM rest_cti_domain_groups')->fetchAll(PDO::FETCH_ASSOC) === $before, 'the link must not be rewritten');
};

$tests['links a wizard group with the same name instead of duplicating it'] = function () {
    $db = database();
    $created = [];
    $db->exec("INSERT INTO rest_cti_groups (name) VALUES ('support')");
    $db->exec('INSERT INTO rest_cti_users_groups (user_id, group_id) VALUES (4, 1)');
    ldapGroup($db, 'uuid-support', ' Support ', [2, 4]);
    $report = runImport($db, $created);
    check($created === [] && $report['linked'] === ['Support'], 'the group must be linked: ' . json_encode($report));
    check(wizardGroups($db) === ['support' => [2, 4]], 'unexpected groups: ' . json_encode(wizardGroups($db)));
    check((int) linkRow($db, 'uuid-support')['group_id'] === 1, 'the link must point to the existing group');
};

$tests['adds only the members added to the domain group since the last import'] = function () {
    $db = database();
    $created = [];
    ldapGroup($db, 'uuid-sales', 'Sales', [2, 3]);
    runImport($db, $created);
    $id = groupId($db, 'Sales');
    $db->prepare('DELETE FROM rest_cti_users_groups WHERE group_id = ? AND user_id = 3')->execute([$id]);
    $db->prepare('INSERT INTO rest_cti_users_groups (user_id, group_id) VALUES (6, ?)')->execute([$id]);
    ldapGroup($db, 'uuid-sales', 'Sales', [2, 3, 5]);
    $report = runImport($db, $created);
    check($report['members_added'] === 1 && wizardGroups($db) === ['Sales' => [2, 5, 6]], 'only dave must be added: ' . json_encode(wizardGroups($db)));
    check(linkRow($db, 'uuid-sales')['members'] === '[2,3,5]', 'the snapshot must follow the domain group');
};

$tests['members removed from the domain group stay in the wizard group'] = function () {
    $db = database();
    $created = [];
    ldapGroup($db, 'uuid-sales', 'Sales', [2, 3]);
    runImport($db, $created);
    ldapGroup($db, 'uuid-sales', 'Sales', [3]);
    $report = runImport($db, $created);
    check(!ctiDomainGroupsChanged($report) && wizardGroups($db) === ['Sales' => [2, 3]], 'alice must stay: ' . json_encode(wizardGroups($db)));
    check(linkRow($db, 'uuid-sales')['members'] === '[3]', 'the snapshot must drop alice');
    ldapGroup($db, 'uuid-sales', 'Sales', [2, 3]);
    $db->prepare('DELETE FROM rest_cti_users_groups WHERE user_id = 2')->execute();
    runImport($db, $created);
    check(wizardGroups($db) === ['Sales' => [2, 3]], 'alice added again to the domain group must be added again');
};

$tests['a renamed wizard group stays linked'] = function () {
    $db = database();
    $created = [];
    ldapGroup($db, 'uuid-sales', 'Sales', [2]);
    runImport($db, $created);
    $db->exec("UPDATE rest_cti_groups SET name = 'Vendite'");
    ldapGroup($db, 'uuid-sales', 'Sales', [2, 4]);
    runImport($db, $created);
    check($created === ['Sales'] && wizardGroups($db) === ['Vendite' => [2, 4]], 'the renamed group must receive the new member: ' . json_encode(wizardGroups($db)));
    check(ctiDomainGroupsLinkedIds($db) === [groupId($db, 'Vendite') => true], 'the renamed group must stay imported');
};

$tests['a renamed domain group is not imported again'] = function () {
    $db = database();
    $created = [];
    ldapGroup($db, 'uuid-sales', 'Sales', [2]);
    runImport($db, $created);
    ldapGroup($db, 'uuid-sales', 'Sales Italy', [2, 3]);
    runImport($db, $created);
    check($created === ['Sales'] && wizardGroups($db) === ['Sales' => [2, 3]], 'the domain rename must not create a group: ' . json_encode(wizardGroups($db)));
    check(linkRow($db, 'uuid-sales')['domain_name'] === 'Sales Italy', 'the link must remember the new domain name');
};

$tests['a group deleted in the wizard is not imported again'] = function () {
    $db = database();
    $created = [];
    ldapGroup($db, 'uuid-sales', 'Sales', [2]);
    runImport($db, $created);
    $db->exec('DELETE FROM rest_cti_users_groups');
    $db->exec('DELETE FROM rest_cti_groups');
    $report = runImport($db, $created);
    check($report['forgotten'] === ['Sales'] && linkRow($db, 'uuid-sales')['state'] === 'deleted' && linkRow($db, 'uuid-sales')['group_id'] === null, 'the link must be marked deleted: ' . json_encode(linkRow($db, 'uuid-sales')));
    ldapGroup($db, 'uuid-sales', 'Sales', [2, 3]);
    $report = runImport($db, $created);
    check($created === ['Sales'] && wizardGroups($db) === [] && !ctiDomainGroupsChanged($report), 'the group must not come back: ' . json_encode(wizardGroups($db)));
    $db->exec("INSERT INTO rest_cti_groups (name) VALUES ('Sales')");
    runImport($db, $created);
    check(wizardGroups($db) === ['Sales' => []] && ctiDomainGroupsLinkedIds($db) === [], 'a new wizard group with the same name must not be linked');
};

$tests['users that are not NethVoice users are skipped until they appear'] = function () {
    $db = database();
    $created = [];
    ldapGroup($db, 'uuid-sales', 'Sales', [2, 7]);
    runImport($db, $created);
    check(wizardGroups($db) === ['Sales' => [2]] && linkRow($db, 'uuid-sales')['members'] === '[2]', 'unknown users must be skipped');
    $db->exec("INSERT INTO userman_users VALUES (7, 'frank')");
    runImport($db, $created);
    check(wizardGroups($db) === ['Sales' => [2, 7]], 'a user synchronized later must be added: ' . json_encode(wizardGroups($db)));
};

$tests['names the wizard cannot use are skipped and logged once'] = function () {
    $db = database();
    $created = [];
    clearLog();
    $db->exec("INSERT INTO rest_cti_groups (name) VALUES ('SalesTeam')");
    ldapGroup($db, 'uuid-team', 'Sales-Team', [2]);
    ldapGroup($db, 'uuid-comma', 'a,b', [2]);
    ldapGroup($db, 'uuid-long', str_repeat('x', 70), [2]);
    $report = runImport($db, $created);
    check($created === [] && count($report['skipped']) === 3 && linkRow($db, 'uuid-team')['state'] === 'skipped', 'the groups must be skipped: ' . json_encode($report));
    runImport($db, $created);
    check(substr_count(logged(), 'not imported') === 3, 'each skipped group must be logged once: ' . logged());
    $db->exec("DELETE FROM rest_cti_groups WHERE name = 'SalesTeam'");
    runImport($db, $created);
    check($created === ['Sales-Team'] && wizardGroups($db) === ['Sales-Team' => [2]] && linkRow($db, 'uuid-team')['state'] === 'linked', 'the group must be imported once its name is free');
};

$tests['a failing group does not stop the others'] = function () {
    $db = database();
    $created = [];
    clearLog();
    ldapGroup($db, 'uuid-broken', 'Broken', [2]);
    ldapGroup($db, 'uuid-sales', 'Sales', [3]);
    $create = creator($db, $created);
    $report = runImport($db, $created, function (string $name) use ($create) {
        if ($name === 'Broken') {
            throw new RuntimeException('invented failure');
        }
        return $create($name);
    });
    check($report['failed'] === ['Broken'] && wizardGroups($db) === ['Sales' => [3]], 'Sales must be imported: ' . json_encode($report));
    check(linkRow($db, 'uuid-broken') === null && str_contains(logged(), 'invented failure'), 'the failure must be logged and retried later');
    runImport($db, $created);
    check(wizardGroups($db) === ['Sales' => [3], 'Broken' => [2]], 'the failed group must be imported at the next synchronization');
};

$tests['the synchronization applies the changes only when something changed and never throws'] = function () {
    $db = database();
    $created = [];
    $lock = tempnam(sys_get_temp_dir(), 'domain-groups-lock');
    $applied = 0;
    $apply = function () use (&$applied) { $applied++; };
    ldapGroup($db, 'uuid-sales', 'Sales', [2]);
    check(ctiDomainGroupsSync($db, 'nethvoice3', $apply, creator($db, $created), $lock) === true && $applied === 1, 'the first import must be applied');
    check(ctiDomainGroupsSync($db, 'nethvoice3', $apply, creator($db, $created), $lock) === true && $applied === 1, 'nothing to apply the second time');
    ldapGroup($db, 'uuid-sales', 'Sales', [2, 3]);
    check(ctiDomainGroupsSync($db, 'nethvoice3', $apply, creator($db, $created), $lock) === true && $applied === 2, 'new members must be applied');
    $db->exec('DROP TABLE rest_cti_domain_groups');
    check(ctiDomainGroupsSync($db, 'nethvoice3', $apply, creator($db, $created), $lock) === false && $applied === 2, 'a missing table must fail without throwing');
    check(ctiDomainGroupsLinkedIds($db) === [], 'a missing table must list no imported group');
    check(ctiDomainGroupsSync($db, 'nethvoice3', function () { throw new RuntimeException('reload failed'); }, creator($db, $created), "$lock-missing/x") === false, 'a failing reload must not throw');
    unlink($lock);
};

$tests['the import log lines have the level, the component and no credentials'] = function () {
    $db = database();
    $created = [];
    $lock = tempnam(sys_get_temp_dir(), 'domain-groups-lock');
    clearLog();
    ldapGroup($db, 'uuid-sales', 'Sales', [2, 3]);
    ldapGroup($db, 'uuid-comma', 'a,b', [2]);
    ctiDomainGroupsSync($db, 'nethvoice3', function () {}, creator($db, $created), $lock);
    ldapGroup($db, 'uuid-broken', 'Broken', [2]);
    ctiDomainGroupsSync($db, 'nethvoice3', function () {}, function () { throw new RuntimeException('cannot reach mysql://root:Db-Secret-1@db.example.org'); }, $lock);
    unlink($lock);
    $log = logged();
    check(str_contains($log, '[INFO][USERS] user domain groups: import done, 1 created (Sales), 2 members added'), 'the import must be logged with its result: ' . $log);
    check(str_contains($log, '[WARNING][USERS] user domain groups: group "a,b" not imported'), 'a skipped group is a warning: ' . $log);
    check(str_contains($log, '[ERROR][USERS] user domain groups: cannot import the group "Broken"') && !str_contains($log, 'Db-Secret-1'), 'a failure is an error without credentials: ' . $log);
};

$tests['the import run by a command keeps its log lines in the container output'] = function () {
    $rest = $GLOBALS['rest'];
    $usersAdmin = file_get_contents("$rest/lib/libUsersAdmin.php");
    check(str_contains($usersAdmin, "USERS_ADMIN_DOMAIN_GROUPS_SCRIPT . ' 2>&3 3>&-') . ' 3>&2 > /dev/null 2>&1 &'"), 'the background import must write its errors to the output of the web server');
    $service = file_get_contents(__DIR__ . '/../../imageroot/systemd/user/nethvoice-admins-sync.service');
    check(str_contains($service, "runuser -u asterisk -- php /var/www/html/freepbx/rest/lib/domainAdminsSync.php 2>/proc/1/fd/2"), 'the periodic import must write its errors to the container output');
};

$tests['every synchronization runs the import'] = function () {
    $rest = $GLOBALS['rest'];
    $usersAdmin = file_get_contents("$rest/lib/libUsersAdmin.php");
    check(preg_match("/function usersAdminRunSynchronization\(\): array\n\{\n    exec\('\/usr\/bin\/fwconsole userman --syncall --force 2>&1', \\\$output, \\\$status\);\n    if \(\\\$status === 0\) \{\n        require_once __DIR__ \. '\/libCTIDomainGroups\.php';\n        ctiDomainGroupsSync\(\);/", $usersAdmin) === 1, 'the synchronous synchronization must import the groups');
    $script = file_get_contents("$rest/lib/domainGroupsSync.php");
    check(str_contains($script, "exit(ctiDomainGroupsSync() ? 0 : 1);") && USERS_ADMIN_DOMAIN_GROUPS_SCRIPT === '/var/www/html/freepbx/rest/lib/domainGroupsSync.php', 'the import script must run the import');
    $admins = file_get_contents("$rest/lib/domainAdminsSync.php");
    check(str_contains($admins, "} finally {\n    ctiDomainGroupsSync();\n}"), 'the periodic re-read must import the groups');
    $update = file_get_contents(__DIR__ . '/../initdb.d/update.php');
    check(str_contains($update, 'CREATE TABLE IF NOT EXISTS `asterisk`.`rest_cti_domain_groups`'), 'the table must be created at startup');
};

$failures = 0;
foreach ($tests as $name => $test) {
    try {
        $test();
        echo "ok - $name\n";
    } catch (Throwable $e) {
        $failures++;
        echo "not ok - $name: {$e->getMessage()}\n";
    }
}
unlink($logFile);
if ($failures > 0) {
    echo "FAIL: $failures of " . count($tests) . " tests\n";
    exit(1);
}
echo 'PASS: ' . count($tests) . " tests\n";
