<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// LdapDomainDirectory against stubbed ldap_* functions: a NUL byte in the password is a wrong password
// (no 500, no difference between existing and unknown users), RFC2307 users locked by ppolicy
// (pwdAccountLockedTime) are reported locked, AD keeps userAccountControl.

if (extension_loaded('ldap')) {
    echo "SKIP: the ldap extension is loaded, the stubs cannot be defined\n";
    exit(0);
}

const LDAP_OPT_PROTOCOL_VERSION = 17;
const LDAP_OPT_REFERRALS = 8;
const LDAP_OPT_NETWORK_TIMEOUT = 20485;
const LDAP_OPT_TIMELIMIT = 4;

class Ldap {
    public static array $entries = [];
    public static array $searches = [];
    public static int $errno = 0;
    public static array $passwords = ['cn=reader' => 'reader-secret', 'uid=alice,ou=People' => 'Alice-Secret-1'];
}

if (!extension_loaded('ldap')) {
    function ldap_connect($uri) { return new stdClass(); }
    function ldap_set_option($connection, $option, $value) { return true; }
    function ldap_bind($connection, $dn = null, $password = null) {
        // As PHP 8 does: a NUL byte is a ValueError, not a failed bind (and @ does not silence it).
        if (is_string($password) && str_contains($password, "\0")) {
            throw new ValueError('ldap_bind(): Argument #3 ($password) must not contain any null bytes');
        }
        $ok = (Ldap::$passwords[$dn] ?? null) === $password;
        Ldap::$errno = $ok ? 0 : 49;
        return $ok;
    }
    function ldap_errno($connection) { return Ldap::$errno; }
    function ldap_search($connection, $base, $filter, $attributes, $attrsonly = 0, $limit = 0) {
        Ldap::$searches[] = [$filter, $attributes];
        Ldap::$errno = 0;
        return $filter;
    }
    function ldap_get_entries($connection, $result) {
        // A search without a name clause (listing) returns every entry.
        $named = str_contains($result, '(uid=') || str_contains($result, '(sAMAccountName=');
        $entries = array_values(array_filter(Ldap::$entries, function ($entry) use ($result, $named) {
            if (!$named) {
                return true;
            }
            foreach (['uid', 'samaccountname'] as $attribute) {
                if (isset($entry[$attribute]) && str_contains($result, '=' . $entry[$attribute][0] . ')')) {
                    return true;
                }
            }
            return false;
        }));
        return ['count' => count($entries)] + $entries;
    }
}

require __DIR__ . '/../var/www/html/freepbx/rest/lib/libDomainDirectory.php';

function check($condition, $message) {
    if (!$condition) { throw new RuntimeException($message); }
}

function entry(string $name, array $extra = [], string $nameAttribute = 'uid'): array {
    $entry = ['dn' => "uid=$name,ou=People", $nameAttribute => ['count' => 1, $name], 'displayname' => ['count' => 1, ucfirst($name)]];
    foreach ($extra as $attribute => $value) {
        $entry[strtolower($attribute)] = ['count' => 1, $value];
    }
    return $entry;
}

$tests = [];

$tests['a NUL byte in the password is a wrong password for existing and unknown users alike'] = function () {
    Ldap::$entries = [entry('alice')];
    $directory = new LdapDomainDirectory('ldap.example.org', '389', 'cn=reader', 'reader-secret', 'dc=example', 'rfc2307');
    check($directory->authenticate('alice', 'Alice-Secret-1') === ['uid' => 'alice', 'display_name' => 'Alice'], 'the right password signs in');
    check($directory->authenticate('alice', 'wrong') === false, 'a wrong password');
    $existing = $directory->authenticate('alice', "Alice\0Secret");
    $unknown = $directory->authenticate('nobody', "Alice\0Secret");
    check($existing === false && $unknown === false, 'a NUL byte must be a wrong password, not an error: ' . json_encode([$existing, $unknown]));
};

$tests['a NUL byte in the bind password makes the directory unavailable, not an error'] = function () {
    $directory = new LdapDomainDirectory('ldap.example.org', '389', 'cn=reader', "bad\0secret", 'dc=example', 'rfc2307');
    check($directory->authenticate('alice', 'Alice-Secret-1') === null && $directory->users(['alice']) === null, 'unavailable');
};

$tests['RFC2307 users locked by the password policy are locked, the attribute is requested by name'] = function () {
    Ldap::$entries = [entry('alice'), entry('mario', ['pwdAccountLockedTime' => '20260101000000Z']), entry('anna', ['pwdAccountLockedTime' => '000001010000Z'])];
    Ldap::$searches = [];
    $directory = new LdapDomainDirectory('ldap.example.org', '389', 'cn=reader', 'reader-secret', 'dc=example', 'rfc2307');
    $users = $directory->users(['alice', 'mario', 'anna']);
    check(array_map(fn($user) => $user['locked'], $users) === ['alice' => false, 'mario' => true, 'anna' => true], 'unexpected lock states: ' . json_encode($users));
    check(in_array('pwdAccountLockedTime', Ldap::$searches[0][1], true) && !in_array('userAccountControl', Ldap::$searches[0][1], true), 'the operational attribute must be requested: ' . json_encode(Ldap::$searches[0][1]));
    check(array_column($directory->search('', 10), 'locked', 'user') === ['alice' => false, 'mario' => true, 'anna' => true], 'search reports the lock too');
    Ldap::$passwords['uid=mario,ou=People'] = 'Mario-Secret-1';
    check($directory->authenticate('mario', 'Mario-Secret-1') === false, 'a locked user does not sign in');
};

$tests['AD keeps the ACCOUNTDISABLE bit and an unknown state when the attribute is missing'] = function () {
    Ldap::$entries = [entry('bob', ['userAccountControl' => '514'], 'samaccountname'), entry('eve', ['userAccountControl' => '512'], 'samaccountname'), entry('zed', [], 'samaccountname')];
    Ldap::$searches = [];
    $directory = new LdapDomainDirectory('ad.example.org', '389', 'cn=reader', 'reader-secret', 'dc=example', 'ad');
    $users = $directory->users(['bob', 'eve', 'zed']);
    check(array_map(fn($user) => $user['locked'], $users) === ['bob' => true, 'eve' => false, 'zed' => null], 'unexpected AD lock states: ' . json_encode($users));
    check(in_array('userAccountControl', Ldap::$searches[0][1], true) && !in_array('pwdAccountLockedTime', Ldap::$searches[0][1], true), 'AD attributes');
};

$tests['domainDirectoryLocked reads the entries as ldap_get_entries returns them'] = function () {
    check(domainDirectoryLocked(['pwdaccountlockedtime' => ['count' => 1, '000001010000Z']], false) === true, 'present');
    check(domainDirectoryLocked(['pwdaccountlockedtime' => ['count' => 0]], false) === false && domainDirectoryLocked([], false) === false, 'absent or empty');
    check(domainDirectoryLocked(['useraccountcontrol' => ['count' => 1, 'x']], true) === null, 'not a number');
};

$failures = 0;
foreach ($tests as $name => $test) {
    try {
        $test();
        echo "ok - $name\n";
    } catch (Throwable $e) {
        $failures++;
        echo "not ok - $name: " . $e->getMessage() . "\n";
    }
}
if ($failures > 0) {
    echo "FAIL: $failures of " . count($tests) . " tests\n";
    exit(1);
}
echo 'PASS: ' . count($tests) . " tests\n";
