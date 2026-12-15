<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// Run the real main extension reassign and release helpers against an in-memory PBX.

namespace FreePBX\modules\Userman\Auth {
    class Fake {
        public static array $failFor = [];
        public function __construct($userman, $freepbx, $config) {}
        public function updateUser($uid, $prevUsername, $username, $defaultExtension, ...$rest) {
            if (in_array($username, self::$failFor, true)) {
                return ['status' => false, 'message' => 'directory error'];
            }
            \Pbx::$users[$uid]['default_extension'] = $defaultExtension;
            return ['status' => true];
        }
    }
}

namespace {
    function check($condition, $message) {
        if (!$condition) throw new RuntimeException($message);
    }

    class Pbx {
        public static array $users = [];
        public static array $devices = [];
        public static array $groups = [];
        public static array $profiles = [];
        public static array $extensions = [];
        public static array $mailboxes = [];
        public static array $astdb = [];
        public static array $calls = [];
        public static array $outboundcids = [];
        public static array $origins = [];

        public static function reset() {
            self::$users = [
                1 => ['id' => 1, 'username' => 'alice', 'displayname' => 'Alice Rossi', 'email' => 'alice@example.org', 'default_extension' => '201', 'auth' => 1],
                2 => ['id' => 2, 'username' => 'bob', 'displayname' => 'Bob Bianchi', 'email' => 'bob@example.org', 'default_extension' => 'none', 'auth' => 1],
                3 => ['id' => 3, 'username' => 'carol', 'displayname' => '', 'email' => '', 'default_extension' => 'none', 'auth' => 1],
                4 => ['id' => 4, 'username' => 'dave', 'displayname' => 'Dave Verdi', 'email' => '', 'default_extension' => '202', 'auth' => 1],
            ];
            self::$devices = [
                ['user_id' => 1, 'mac' => null, 'extension' => '92201', 'secret' => 's1', 'type' => 'webrtc'],
                ['user_id' => 1, 'mac' => 'AA:BB:CC:00:00:01', 'extension' => '91201', 'secret' => 's2', 'type' => 'physical'],
                ['user_id' => 1, 'mac' => null, 'extension' => '93201', 'secret' => 's3', 'type' => 'mobile'],
                ['user_id' => 4, 'mac' => 'AA:BB:CC:00:00:02', 'extension' => '91202', 'secret' => 's4', 'type' => 'physical'],
                ['user_id' => null, 'mac' => 'AA:BB:CC:00:00:03', 'extension' => null, 'secret' => null, 'type' => 'physical'],
            ];
            self::$groups = [[1, 10], [2, 20], [4, 10]];
            self::$profiles = [1 => 3, 3 => 5];
            self::$extensions = ['201', '91201', '92201', '93201', '202', '91202'];
            self::$mailboxes = ['201' => ['name' => 'Alice Rossi', 'email' => 'alice@example.org', 'pwd' => '1234']];
            self::$astdb = ['AMPUSER/201/device' => '201&91201&92201&93201'];
            self::$calls = [];
            self::$outboundcids = [];
            self::$origins = [];
            \FreePBX\modules\Userman\Auth\Fake::$failFor = [];
        }

        public static function userBy($field, $value) {
            foreach (self::$users as $user) {
                if ((string) $user[$field] === (string) $value) return $user;
            }
            return false;
        }

        public static function deviceIndexes(callable $match) {
            return array_keys(array_filter(self::$devices, $match));
        }
    }

    class FakeStatement {
        private $result = [];
        public function __construct(private string $sql) {}
        public function execute($args = []) {
            $sql = $this->sql;
            $this->result = [];
            switch ($sql) {
                case 'SELECT username FROM userman_users WHERE default_extension = ?':
                    $user = Pbx::userBy('default_extension', $args[0]);
                    $this->result = $user ? [['username' => $user['username']]] : [];
                    break;
                case 'UPDATE rest_devices_phones SET user_id = NULL, extension = NULL, secret = NULL WHERE extension = ?':
                    foreach (Pbx::deviceIndexes(fn($d) => $d['extension'] === $args[0]) as $i) {
                        Pbx::$devices[$i] = array_replace(Pbx::$devices[$i], ['user_id' => null, 'extension' => null, 'secret' => null]);
                    }
                    break;
                case 'DELETE FROM rest_devices_phones WHERE user_id IS NULL AND mac IS NULL':
                    Pbx::$devices = array_values(array_filter(Pbx::$devices, fn($d) => !($d['user_id'] === null && $d['mac'] === null)));
                    break;
                case 'DELETE FROM pin WHERE extension = ?':
                    break;
                case 'UPDATE users SET outboundcid = ? WHERE extension = ?':
                    Pbx::$outboundcids[$args[1]] = $args[0];
                    break;
                case 'UPDATE rest_devices_phones SET user_id = NULL, extension = NULL, secret = NULL WHERE user_id = ? AND mac IS NOT NULL':
                    foreach (Pbx::deviceIndexes(fn($d) => $d['user_id'] === $args[0] && $d['mac'] !== null) as $i) {
                        Pbx::$devices[$i] = array_replace(Pbx::$devices[$i], ['user_id' => null, 'extension' => null, 'secret' => null]);
                    }
                    break;
                case 'DELETE FROM rest_devices_phones WHERE user_id = ? AND mac IS NULL':
                    Pbx::$devices = array_values(array_filter(Pbx::$devices, fn($d) => !($d['user_id'] === $args[0] && $d['mac'] === null)));
                    break;
                case 'DELETE FROM rest_cti_users_groups WHERE user_id = ?':
                    Pbx::$groups = array_values(array_filter(Pbx::$groups, fn($g) => $g[0] !== $args[0]));
                    break;
                case 'UPDATE rest_devices_phones SET user_id = ? WHERE user_id = ?':
                    foreach (Pbx::deviceIndexes(fn($d) => $d['user_id'] === $args[1]) as $i) {
                        Pbx::$devices[$i]['user_id'] = $args[0];
                    }
                    break;
                case 'INSERT IGNORE INTO rest_cti_users_groups (user_id, group_id) SELECT ?, group_id FROM rest_cti_users_groups WHERE user_id = ?':
                    foreach (Pbx::$groups as $g) {
                        if ($g[0] === $args[1] && !in_array([$args[0], $g[1]], Pbx::$groups, true)) Pbx::$groups[] = [$args[0], $g[1]];
                    }
                    break;
                case 'SELECT profile_id FROM rest_users WHERE user_id = ?':
                    $this->result = isset(Pbx::$profiles[$args[0]]) ? [['profile_id' => Pbx::$profiles[$args[0]]]] : [];
                    break;
                case 'SELECT extension FROM rest_devices_phones WHERE user_id = ? AND extension IS NOT NULL AND extension != ""':
                    foreach (Pbx::$devices as $d) {
                        if ($d['user_id'] === $args[0] && !empty($d['extension'])) $this->result[] = ['extension' => $d['extension']];
                    }
                    break;
                case 'SELECT default_extension FROM userman_users WHERE username = ?':
                    $user = Pbx::userBy('username', $args[0]);
                    $this->result = $user ? [['default_extension' => $user['default_extension']]] : [];
                    break;
                case 'SELECT group_id FROM rest_cti_users_groups WHERE user_id = ?':
                    foreach (Pbx::$groups as $g) {
                        if ($g[0] === $args[0]) $this->result[] = ['group_id' => $g[1]];
                    }
                    break;
                case 'INSERT IGNORE INTO rest_cti_users_groups (user_id, group_id) VALUES (?, ?)':
                    if (!in_array([$args[0], $args[1]], Pbx::$groups, true)) Pbx::$groups[] = [$args[0], $args[1]];
                    break;
                case 'SELECT * FROM sip WHERE id= ?':
                    $this->result = in_array($args[0], Pbx::$extensions, true) ? [['id' => $args[0]]] : [];
                    break;
                case 'SELECT * FROM ringgroups WHERE grpnum= ?':
                case 'SELECT * FROM featurecodes WHERE customcode = ?':
                case 'SHOW TABLES LIKE ?':
                case 'SELECT * FROM queues_details WHERE id = ?':
                case 'SELECT * FROM trunks WHERE channelid = ?':
                    break;
                case 'INSERT IGNORE INTO rest_users_origin (username, origin, created_at) VALUES (?, ?, ?)':
                    Pbx::$origins[$args[0]] = Pbx::$origins[$args[0]] ?? $args[1];
                    break;
                default:
                    throw new RuntimeException('Unexpected query: '.$sql);
            }
            return true;
        }
        public function fetch($mode = null) { return $this->result[0] ?? false; }
        public function fetchColumn() { return $this->result ? array_values($this->result[0])[0] : false; }
        public function fetchAll($mode = null) {
            return $mode === PDO::FETCH_COLUMN ? array_map(fn($row) => array_values($row)[0], $this->result) : $this->result;
        }
    }

    class FakeDatabase {
        public function prepare($sql) {
            return new FakeStatement(trim(preg_replace('/\s+/', ' ', str_replace('`', '', $sql))));
        }
    }

    class FakeCore {
        public function getAllUsers() { return array_map(fn($e) => ['extension' => $e], Pbx::$extensions); }
        public function getUser($extension) { return in_array((string) $extension, Pbx::$extensions, true) ? ['extension' => (string) $extension] : false; }
        public function delUser($extension) {
            Pbx::$extensions = array_values(array_diff(Pbx::$extensions, [$extension]));
            unset(Pbx::$mailboxes[$extension]);
        }
        public function delDevice($extension) {}
        public function processQuickCreate($tech, $extension, $data) {
            Pbx::$extensions[] = (string) $extension;
            return ['status' => true];
        }
    }

    class FakeUserman {
        public function getUserByDefaultExtension($extension) { return Pbx::userBy('default_extension', $extension); }
        public function getUserByUsername($username) { return Pbx::userBy('username', $username); }
        public function getUserByID($id) { return Pbx::$users[$id] ?? false; }
        public function getAllDirectories() { return [['id' => 1, 'driver' => 'Fake', 'config' => []]]; }
    }

    class FakeVoicemail {
        public function getMailbox($extension, $cached = true) { return Pbx::$mailboxes[$extension] ?? null; }
        public function updateMailbox($extension, $mailbox, $cached = true) { Pbx::$mailboxes[$extension] = $mailbox; }
    }

    class FakeNethcti3 {
        public function setExtensionsDisplayName($extensions, $displayname, $mainextension) {
            Pbx::$calls[] = ['displayname', $extensions, $displayname, $mainextension];
            return true;
        }
    }

    class FakeAstman {
        public function database_get($family, $key) { return Pbx::$astdb[$family.'/'.$key] ?? false; }
        public function database_put($family, $key, $value) { Pbx::$astdb[$family.'/'.$key] = $value; return true; }
        public function database_del($family, $key) { unset(Pbx::$astdb[$family.'/'.$key]); return true; }
    }

    class FreePBX {
        public $Core;
        public $Userman;
        public $Voicemail;
        public function __construct() {
            $this->Core = new FakeCore();
            $this->Userman = new FakeUserman();
            $this->Voicemail = new FakeVoicemail();
        }
        public static function create() { return new self(); }
        public static function Database() { return new FakeDatabase(); }
        public static function Nethcti3() { return new FakeNethcti3(); }
    }

    function setCTIUserProfile($userId, $profileId) {
        Pbx::$calls[] = ['profile', $userId, $profileId];
        return true;
    }

    $astman = new FakeAstman();
    $amp_conf = ['AMPWEBROOT' => '/nonexistent'];
    // An empty administrators file: a limited caller is refused without one (store_unavailable)
    $GLOBALS['adminsDir'] = sys_get_temp_dir() . '/reassign-admins-' . getmypid();
    @mkdir($GLOBALS['adminsDir'], 0700, true);
    register_shutdown_function(function () { @unlink($GLOBALS['adminsDir'] . '/admins.json'); @rmdir($GLOBALS['adminsDir']); });
    function adminStoreDefault(): AdminStore { return new AdminStore($GLOBALS['adminsDir'] . '/admins.json'); }
    require __DIR__.'/../var/www/html/freepbx/rest/lib/libExtensions.php';

    $userDevices = fn($uid) => array_values(array_map(fn($d) => $d['extension'], array_filter(Pbx::$devices, fn($d) => $d['user_id'] === $uid)));
    $userGroups = fn($uid) => array_values(array_map(fn($g) => $g[1], array_filter(Pbx::$groups, fn($g) => $g[0] === $uid)));

    Pbx::reset();
    check(reassignMainExtension('201', 'bob') === true, 'reassign failed');
    check(Pbx::$users[1]['default_extension'] === 'none', 'previous owner kept the main extension');
    check(Pbx::$users[2]['default_extension'] === '201', 'new owner did not get the main extension');
    check($userDevices(1) === [], 'previous owner kept devices');
    check($userDevices(2) === ['92201', '91201', '93201'], 'devices were not moved unchanged');
    check(Pbx::$devices[1]['mac'] === 'AA:BB:CC:00:00:01' && Pbx::$devices[1]['secret'] === 's2', 'physical phone credentials changed');
    check(in_array('201', Pbx::$extensions, true) && in_array('91201', Pbx::$extensions, true), 'extensions were deleted');
    check($userGroups(1) === [] && $userGroups(2) === [20, 10], 'group memberships were not moved');
    check(in_array(['profile', 2, 3], Pbx::$calls, true), 'profile of the previous owner was not applied');
    check(in_array(['displayname', ['201', '92201', '91201', '93201'], 'Bob Bianchi', '201'], Pbx::$calls, true), 'display names not updated');
    check(Pbx::$mailboxes['201'] === ['name' => 'Bob Bianchi', 'email' => 'bob@example.org', 'pwd' => '1234'], 'voicemail owner not updated');
    check(Pbx::$users[4]['default_extension'] === '202' && $userDevices(4) === ['91202'], 'another user was changed');

    Pbx::reset();
    check(reassignMainExtension('201', 'carol') === true, 'reassign to a user with a profile failed');
    check(in_array(['profile', 3, 5], Pbx::$calls, true), 'profile of the new owner was not kept');
    check(in_array(['displayname', ['201', '92201', '91201', '93201'], 'carol', '201'], Pbx::$calls, true), 'username fallback not used');

    Pbx::reset();
    check(reassignMainExtension('999', 'bob')[1] === 404, 'unknown extension accepted');
    check(reassignMainExtension('201', 'nobody')[1] === 404, 'unknown user accepted');
    check(reassignMainExtension('201', 'alice')[1] === 422, 'same user accepted');
    check(reassignMainExtension('201', 'dave')[1] === 422, 'user with an extension accepted');
    check(Pbx::$users[1]['default_extension'] === '201' && $userDevices(1) === ['92201', '91201', '93201'], 'rejected request changed data');

    Pbx::reset();
    \FreePBX\modules\Userman\Auth\Fake::$failFor = ['bob'];
    check(reassignMainExtension('201', 'bob')[1] === 500, 'directory failure not reported');
    check(Pbx::$users[1]['default_extension'] === '201' && Pbx::$users[2]['default_extension'] === 'none', 'failed reassign not rolled back');
    check($userDevices(1) === ['92201', '91201', '93201'] && $userDevices(2) === [], 'devices not restored after failure');

    Pbx::reset();
    unset(Pbx::$users[1]);
    releaseUserExtensions(1, '201');
    check(Pbx::$extensions === ['202', '91202'], 'extensions of the deleted user were kept');
    check(!isset(Pbx::$mailboxes['201']), 'voicemail of the deleted user was kept');
    check($userDevices(1) === [], 'devices of the deleted user were kept');
    $freed = array_values(array_filter(Pbx::$devices, fn($d) => $d['mac'] === 'AA:BB:CC:00:00:01'));
    check(count($freed) === 1 && $freed[0]['user_id'] === null && $freed[0]['extension'] === null && $freed[0]['secret'] === null, 'physical phone not freed');
    check($userGroups(1) === [] && $userGroups(4) === [10], 'group memberships not cleaned');
    check($userDevices(4) === ['91202'], 'another user lost devices');

    Pbx::reset();
    check(createMainExtensionForUser('alice', '205') === true, 'extension change failed');
    check(Pbx::$users[1]['default_extension'] === '205' && in_array('205', Pbx::$extensions, true) && !in_array('201', Pbx::$extensions, true), 'extension not changed');
    check($userGroups(1) === [10] && $userGroups(2) === [20] && $userGroups(4) === [10], 'CTI groups not kept across an extension change');

    Pbx::reset();
    $before = [Pbx::$users, Pbx::$devices, Pbx::$groups, Pbx::$extensions, Pbx::$astdb];
    check(createMainExtensionForUser('alice', '201') === true, 'saving the same extension failed');
    check([Pbx::$users, Pbx::$devices, Pbx::$groups, Pbx::$extensions, Pbx::$astdb] === $before, 'saving the same extension released the devices of the user');

    Pbx::reset();
    check(createMainExtensionForUser('alice', '201', '0000000123') === true, 'saving the same extension with a caller ID failed');
    check(Pbx::$outboundcids === ['201' => '0000000123'] && Pbx::$astdb['AMPUSER/201/outboundcid'] === '0000000123', 'caller ID not applied to the kept extension');
    check($userDevices(1) === ['92201', '91201', '93201'] && in_array('91201', Pbx::$extensions, true), 'caller ID change released the devices of the user');

    Pbx::reset();
    Pbx::$extensions = array_values(array_diff(Pbx::$extensions, ['201']));
    check(createMainExtensionForUser('alice', '201') === true && in_array('201', Pbx::$extensions, true), 'a missing main extension was not created again');

    Pbx::reset();
    Pbx::$users[2]['default_extension'] = '9120';
    Pbx::$users[1]['default_extension'] = '20';
    Pbx::$extensions = ['20', '9220', '9120', '919120'];
    Pbx::$devices = [
        ['user_id' => 1, 'mac' => null, 'extension' => '9220', 'secret' => 's1', 'type' => 'webrtc'],
        ['user_id' => 2, 'mac' => 'AA:BB:CC:00:00:09', 'extension' => '9120', 'secret' => 's9', 'type' => 'physical'],
        ['user_id' => 2, 'mac' => null, 'extension' => '919120', 'secret' => 's8', 'type' => 'webrtc'],
    ];
    check(createMainExtensionForUser('alice', '205') === true, 'extension change with a colliding number failed');
    check(Pbx::$extensions === ['9120', '919120', '205'], 'the main extension of another user was deleted');
    check($userDevices(2) === ['9120', '919120'], 'another user lost devices');

    Pbx::reset();
    check(createMainExtensionForUser('alice', 'none')[1] === 200 && Pbx::$users[1]['default_extension'] === 'none' && $userGroups(1) === [], 'removing the extension changed as before');

    Pbx::reset();
    check(createMainExtensionForUser('bob', '202')[1] === 422 && Pbx::$users[2]['default_extension'] === 'none' && $userGroups(2) === [20], 'an extension in use was assigned');

    Pbx::reset();
    unset(Pbx::$users[1]);
    check(createMainExtensionForUser('bob', '201')[1] === 422, 'an extension kept for a removed user was assigned');
    releaseUserExtensions(1, '201');
    check(createMainExtensionForUser('bob', '201') === true && Pbx::$users[2]['default_extension'] === '201' && $userGroups(2) === [20], 'a released extension could not be assigned again');
    check(Pbx::$origins === [], 'an extension assigned without an origin recorded one');

    Pbx::reset();
    check(createMainExtensionForUser('bob', '205', '', 'existing') === true && Pbx::$origins === ['bob' => 'existing'], 'the origin of a user who got an extension was not recorded: ' . json_encode(Pbx::$origins));
    Pbx::$origins['bob'] = 'ui';
    check(createMainExtensionForUser('bob', '206', '', 'existing') === true && Pbx::$origins === ['bob' => 'ui'], 'the first origin of a user was replaced');
    check(createMainExtensionForUser('alice', '207', '', 'legacy_wizard') === true && createMainExtensionForUser('dave', '202', '', 'legacy_wizard') === true && !isset(Pbx::$origins['alice']) && !isset(Pbx::$origins['dave']), 'a user who already had an extension got an origin: ' . json_encode(Pbx::$origins));
    check(createMainExtensionForUser('carol', '202', '', 'existing')[1] === 422 && !isset(Pbx::$origins['carol']), 'a failed assignment recorded an origin');

    Pbx::reset();
    releaseUserExtensions(3, 'none');
    check(count(Pbx::$extensions) === 6 && count(Pbx::$devices) === 5, 'release without extension changed data');

    $keyLabelsTancredi = new class {
        public array $writes = [];
        public bool $fail = false;
        public function get($path) {
            if ($this->fail) throw new RuntimeException('HTTP 500');
            return $path === 'phones' ? [['mac' => 'AA-BB-CC-00-00-01']] : [];
        }
        public function getMany(array $paths) {
            return ['phones/AA-BB-CC-00-00-01' => ['variables' => ['linekey_value_1' => '201', 'linekey_label_1' => 'Alice Rossi']]];
        }
        public function patch($path, array $body) { $this->writes[] = [$path, $body]; }
    };

    Pbx::reset();
    $keyLabels = null;
    check(reassignMainExtension('201', 'bob', $keyLabels, $keyLabelsTancredi) === true, 'reassign with key labels failed');
    check($keyLabels === ['key_labels_updated' => 1, 'key_labels_incomplete' => false], 'key labels result not returned');
    check($keyLabelsTancredi->writes === [['phones/AA-BB-CC-00-00-01', ['variables' => ['linekey_label_1' => 'Bob Bianchi']]]], 'key label of the previous owner not updated');

    Pbx::reset();
    $keyLabelsTancredi->fail = true;
    $keyLabels = null;
    check(reassignMainExtension('201', 'carol', $keyLabels, $keyLabelsTancredi) === true, 'Tancredi failure failed the reassign');
    check($keyLabels === ['key_labels_updated' => 0, 'key_labels_incomplete' => true], 'Tancredi failure not reported');
    check(Pbx::$users[3]['default_extension'] === '201' && $userDevices(3) === ['92201', '91201', '93201'], 'Tancredi failure rolled back the reassign');

    Pbx::reset();
    $keyLabels = null;
    check(reassignMainExtension('201', 'alice', $keyLabels, $keyLabelsTancredi)[1] === 422 && $keyLabels === null, 'key labels changed by a rejected reassign');

    Pbx::reset();
    require_once __DIR__.'/../var/www/html/freepbx/rest/lib/libUsersAdmin.php';
    $groupsClient = fn(array $groups, string $url = 'https://users-admin.example.org/api') => new UsersAdminClient($url, fn() => 'invented-token', fn($url, $payload, $token) => ['status' => 200, 'body' => json_encode(['status' => 'success', 'groups' => $groups])]);
    check(mainExtensionReassignRefusal('201', 'carol', 'qa_helper', $groupsClient([])) === null, 'a reassign between plain users was refused');
    check(mainExtensionReassignRefusal('201', 'carol', 'qa_helper', $groupsClient([['group' => 'domain admins', 'users' => ['alice']]])) === usersAdminError(403, 'domain_admin'), 'the extension of a domain administrator was taken');
    check(mainExtensionReassignRefusal('201', 'carol', 'qa_helper', $groupsClient([['group' => 'Account Operators', 'users' => ['carol']]])) === usersAdminError(403, 'domain_admin'), 'an extension was given to a privileged account');
    check(mainExtensionReassignRefusal('201', 'admin', 'qa_helper', $groupsClient([])) === usersAdminError(403, 'protected_account'), 'an extension was given to a protected account');
    check(mainExtensionReassignRefusal('201', 'carol', 'qa_helper', $groupsClient([['group' => 'domain admins', 'users' => ['carol']]], '')) === null, 'an external domain without provider refused the reassign');
    rmdir($GLOBALS['adminsDir']);
    check(mainExtensionReassignRefusal('201', 'carol', 'qa_helper', $groupsClient([])) === usersAdminError(503, 'store_unavailable'), 'a limited administrator reassigned without the administrators file');

    echo "PASS: main extension reassign, rollback, validation and release of deleted users\n";
}
