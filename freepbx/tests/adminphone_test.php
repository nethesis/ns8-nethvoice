<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// Run the administrator phone helpers against an in-memory PBX.

function check($condition, $message) {
    if (!$condition) throw new RuntimeException($message);
}

class Pbx {
    public static array $sip = [];
    public static array $ringgroups = [];
    public static array $kvstore = [];
    public static array $astdb = [];
    public static array $created = [];
    public static array $users = [];
    public static array $commands = [];
    public static array $reloads = [];
    public static array $ampusers = [];
    public static bool $astdbStuck = false;
    public static array $shown = [];
    public static array $deleted = [];
    public static array $devices = [];

    public static function reset() {
        self::$sip = [
            '201' => ['secret' => 'm201', 'callerid' => 'Alice <201>'],
            '91201' => ['secret' => 's91201'],
            '92201' => ['secret' => 's92201'],
        ];
        self::$ringgroups = [];
        self::$kvstore = [];
        self::$astdb = ['AMPUSER/201/device' => '201&91201&92201'];
        self::$created = [];
        self::$users = [['id' => 1, 'username' => 'alice', 'default_extension' => '201']];
        self::$commands = [];
        self::$reloads = [];
        self::$ampusers = ['admin' => '*', 'boss' => 'nethvoice:superadmin', 'trunker' => 'nethvoice:dashboard;nethvoice:trunks', 'dash' => 'nethvoice:dashboard;nethvoice:routes', 'legacy' => 'cdr;trunks', 'trunkreader' => 'nethvoice:dashboard;nethvoice:trunks:read'];
        self::$astdbStuck = false;
        self::$shown = [];
        self::$deleted = [];
        self::$devices = [];
    }
}

class FakeStatement {
    private $result = [];
    public function __construct(private string $sql) {}
    public function execute($args = []) {
        $this->result = [];
        switch ($this->sql) {
            case 'SELECT keyword, data FROM sip WHERE id = ?':
                foreach (Pbx::$sip[$args[0]] ?? [] as $keyword => $data) {
                    $this->result[] = ['keyword' => $keyword, 'data' => $data];
                }
                break;
            case 'SELECT * FROM sip WHERE id= ?':
            case 'SELECT id FROM sip WHERE id = ? LIMIT 1':
                $this->result = isset(Pbx::$sip[$args[0]]) ? [['id' => $args[0]]] : [];
                break;
            case 'REPLACE INTO sip SET id = ?, keyword = ?, data = ?':
                Pbx::$sip[$args[0]][$args[1]] = (string) $args[2];
                break;
            case 'SELECT description FROM devices WHERE id = ?':
                $this->result = isset(Pbx::$devices[$args[0]]) ? [['description' => Pbx::$devices[$args[0]]]] : [];
                break;
            case 'UPDATE devices SET description = ? WHERE id = ?':
                if (isset(Pbx::$devices[$args[1]])) {
                    Pbx::$devices[$args[1]] = (string) $args[0];
                }
                break;
            case 'SELECT sections FROM ampusers WHERE username = ?':
                $this->result = isset(Pbx::$ampusers[$args[0]]) ? [['sections' => Pbx::$ampusers[$args[0]]]] : [];
                break;
            case 'SELECT * FROM ringgroups WHERE grpnum= ?':
                $this->result = in_array($args[0], Pbx::$ringgroups, true) ? [['grpnum' => $args[0]]] : [];
                break;
            case 'SHOW TABLES LIKE ?':
                $this->result = [['table' => $args[0]]];
                break;
            case 'SELECT * FROM featurecodes WHERE customcode = ?':
            case 'SELECT * FROM featurecodes WHERE defaultcode = ? AND (customcode IS NULL OR customcode = "")':
            case 'SELECT * FROM queues_details WHERE id = ?':
            case 'SELECT * FROM trunks WHERE channelid = ?':
            case 'SELECT * FROM parkplus WHERE parkext = ?':
                break;
            default:
                throw new RuntimeException('Unexpected query: '.$this->sql);
        }
        return true;
    }
    public function fetch($mode = null) { return $this->result[0] ?? false; }
    public function fetchColumn() { return $this->result ? array_values($this->result[0])[0] : false; }
    public function fetchAll($mode = null) { return $this->result; }
}

class FakeDatabase {
    public function prepare($sql) {
        return new FakeStatement(trim(preg_replace('/\s+/', ' ', str_replace('`', '', $sql))));
    }
}

class FakeCore {
    public function processQuickCreate($tech, $extension, $data) {
        check($tech === 'pjsip', 'not a PJSIP extension');
        check(!isset(Pbx::$sip[$extension]), 'extension created twice');
        Pbx::$created[] = [$extension, $data];
        Pbx::$sip[$extension] = [
            'secret' => 'default-secret',
            'context' => 'from-internal',
            'callerid' => $data['name'].' <'.$extension.'>',
            'accountcode' => '',
            'transport' => '',
            'media_encryption' => 'no',
        ];
        Pbx::$astdb['AMPUSER/'.$extension.'/cidname'] = $data['name'];
        Pbx::$astdb['CW/'.$extension] = 'ENABLED';
        Pbx::$devices[$extension] = $data['name'];
        return ['status' => true, 'ext' => $extension, 'name' => $data['name']];
    }
    public function delUser($extension) {
        foreach (array_keys(Pbx::$astdb) as $key) {
            if (str_starts_with($key, 'AMPUSER/'.$extension.'/')) unset(Pbx::$astdb[$key]);
        }
    }
    public function delDevice($extension) { Pbx::$deleted[] = $extension; unset(Pbx::$sip[$extension], Pbx::$devices[$extension]); }
    public function getAllUsers() { return array_map(fn($e) => ['extension' => (string) $e], array_keys(Pbx::$sip)); }
}

class FakeNethcti3 {
    public function getConfig($key, $id = 'noid') { return Pbx::$kvstore[$id][$key] ?? false; }
    public function getAll($id = 'noid') { return Pbx::$kvstore[$id] ?? []; }
    public function setConfig($key, $value, $id = 'noid') {
        if ($value === false) {
            unset(Pbx::$kvstore[$id][$key]);
        } else {
            Pbx::$kvstore[$id][$key] = $value;
        }
        return true;
    }
    public function setExtensionsDisplayName($extensions, $displayname, $mainextension) {
        $changed = false;
        foreach ($extensions as $extension) {
            $callerid = $displayname.' <'.$mainextension.'>';
            if ((Pbx::$sip[$extension]['callerid'] ?? null) !== $callerid) {
                Pbx::$sip[$extension]['callerid'] = $callerid;
                $changed = true;
            }
            if ((Pbx::$astdb['AMPUSER/'.$extension.'/cidname'] ?? null) !== $displayname) {
                Pbx::$astdb['AMPUSER/'.$extension.'/cidname'] = $displayname;
                $changed = true;
            }
        }
        return $changed;
    }
}

class FakeAstman {
    public function database_get($family, $key) { return Pbx::$astdb[$family.'/'.$key] ?? false; }
    public function database_put($family, $key, $value) { Pbx::$astdb[$family.'/'.$key] = (string) $value; return true; }
    public function database_del($family, $key) {
        if (Pbx::$astdbStuck) return false;
        $found = isset(Pbx::$astdb[$family.'/'.$key]);
        unset(Pbx::$astdb[$family.'/'.$key]);
        return $found;
    }
    public function database_show($family = '') {
        $shown = [];
        foreach (Pbx::$astdb as $key => $value) {
            if (str_starts_with($key, $family.'/')) $shown['/'.$key] = $value;
        }
        return $shown;
    }
    public function send_request($action, $parameters = []) {
        Pbx::$commands[] = [$action, $parameters];
        if (preg_match('/^pjsip show auth (\d+)-auth$/', $parameters['Command'] ?? '', $match) === 1 && Pbx::$shown) {
            $shown = array_shift(Pbx::$shown);
            return ['Response' => 'Success', 'data' => " Auth:  {$match[1]}-auth/{$match[1]}\n password : ".($shown === 'CURRENT' ? Pbx::$sip[$match[1]]['secret'] : $shown)."\n"];
        }
        return ['Response' => 'Success'];
    }
}

class FakeUserman {
    public function getUserByDefaultExtension($extension) { return false; }
}

class FreePBX {
    public $Core;
    public $Userman;
    public function __construct() { $this->Core = new FakeCore(); $this->Userman = new FakeUserman(); }
    public static function create() { return new self(); }
    public static function Database() { return new FakeDatabase(); }
    public static function Nethcti3() { return new FakeNethcti3(); }
}

$astman = new FakeAstman();
require __DIR__.'/../var/www/html/freepbx/rest/vendor/autoload.php';
// boss is the NethVoice administrator; the other administrators come from the administrators file.
$adminsFile = sys_get_temp_dir().'/adminphone-admins-'.getmypid().'.json';
file_put_contents($adminsFile, json_encode(['version' => 1, 'domain' => '', 'admins' => [
    'trunker' => ['permissions' => ['dashboard', 'trunks'], 'read_only' => false, 'two_factor_required' => false],
    'dash' => ['permissions' => ['dashboard', 'routes'], 'read_only' => false, 'two_factor_required' => false],
    'trunkreader' => ['permissions' => ['dashboard', 'trunks'], 'read_only' => true, 'two_factor_required' => false],
]]));
register_shutdown_function(fn() => @unlink($adminsFile));
$_ENV['NETHVOICE_ADMIN_USER'] = 'boss';
$_ENV['USER_DOMAIN'] = '';
function adminStoreDefault(): AdminStore { return new AdminStore($GLOBALS['adminsFile']); }
require __DIR__.'/../var/www/html/freepbx/rest/lib/Permissions.php';
require __DIR__.'/../var/www/html/freepbx/rest/lib/libAdminPhone.php';

$authFile = tempnam(sys_get_temp_dir(), 'adminphone-auth');
$lockFile = tempnam(sys_get_temp_dir(), 'adminphone-lock');
register_shutdown_function(fn() => array_map('unlink', array_filter([$authFile, $lockFile], 'file_exists')));
// What a full reload writes: the secrets of every extension.
$syncAuth = function () use ($authFile) {
    $config = "#include pjsip.auth_custom.conf\n\n[201-auth]\ntype=auth\nauth_type=userpass\npassword=m201\nusername=201\n";
    foreach (Pbx::$sip as $extension => $data) {
        if (preg_match('/^77\d{4}$/', (string) $extension) === 1) {
            $config .= "\n[$extension-auth]\ntype=auth\nauth_type=userpass\npassword={$data['secret']}\nusername=$extension\n";
        }
    }
    file_put_contents($authFile, $config."\n[7700001-auth]\ntype=auth\nauth_type=userpass\npassword=other\nusername=7700001\n");
};
$authSecret = function ($extension) use ($authFile) {
    preg_match('/^\['.$extension.'-auth\]\n(?:[^\[].*\n)*?password=(.*)$/m', file_get_contents($authFile), $match);
    return $match[1] ?? null;
};
$pjsipReloads = fn() => count(array_filter(Pbx::$commands, fn($command) => $command === ['Command', ['Command' => 'module reload res_pjsip.so']]));
$env = ['ASTERISK_SIP_UDP_PORT' => '20160', 'NETHCTI_UI_HOST' => 'cti.example.org', 'NETHVOICE_HOST' => 'voice.example.org'];
$foreign = fn() => array_intersect_key(Pbx::$sip, array_flip(['201', '91201', '92201']));
$phone = fn($user) => Pbx::$kvstore['adminphones'][$user] ?? null;
$grant = fn($extension) => Pbx::$astdb['NETHVOICE_ADMINPHONE/trunks/'.$extension] ?? null;
$contact = function ($extension, $id) { Pbx::$astdb["registrar/contact/$extension;@$id"] = '{"uri":"sip:'.$extension.'@127.0.0.1:5060"}'; };
$registered = fn($extension, $id) => isset(Pbx::$astdb["registrar/contact/$extension;@$id"]);
$throws = function ($class, callable $call) {
    try { $call(); } catch (Throwable $e) { return $e instanceof $class; }
    return false;
};

// Creation: the first phone of the range, a FreePBX extension without Userman user.
Pbx::reset();
$foreignBefore = $foreign();
check(adminPhoneStatus('boss') === ['enabled' => false, 'extension' => null], 'phone reported before creation');
$result = adminPhoneSession($env, null, $authFile, 'boss');
$session = $result['session'];
check($result['changed'] === true && $session['reloading'] === true, 'creation does not request a reload');
check($pjsipReloads() === 0, 'a new phone must wait for the full reload, not reload PJSIP alone');
check($session['extension'] === '770000', 'unexpected default number '.$session['extension']);
check(count(Pbx::$created) === 1 && !array_key_exists('um', Pbx::$created[0][1]), 'quick create asked for a Userman user');
check(Pbx::$created[0][1]['name'] === 'boss (test)' && Pbx::$created[0][1]['vm'] === 'no', 'unexpected quick create data');
check(preg_match('/^[0-9a-f]{32}$/', $session['secret']) === 1 && $session['secret'] === Pbx::$sip['770000']['secret'], 'secret not random or not stored');
check($session['sip_host'] === '127.0.0.1' && $session['sip_port'] === 20160 && $session['cti_host'] === 'cti.example.org', 'wrong SIP or CTI endpoint');
check($session['display_name'] === 'boss (test)', 'wrong display name');
$sip = Pbx::$sip['770000'];
check($sip['accountcode'] === 'nv-admin' && $sip['transport'] === '0.0.0.0-udp' && $sip['media_encryption'] === 'no', 'WebRTC settings not applied');
check($sip['allow'] === 'opus,g722,ulaw,alaw,h264,vp8' && $sip['rewrite_contact'] === 'yes' && $sip['force_rport'] === 'yes', 'softphone settings not applied');
check($sip['rtp_symmetric'] === 'yes' && $sip['direct_media'] === 'no' && $sip['outbound_proxy'] === '', 'media settings not applied');
check($sip['context'] === 'nethvoice-adminphone', 'administrator phone context not applied');
check($sip['callerid'] === 'boss (test) <770000>', 'wrong caller id');
check(Pbx::$astdb['AMPUSER/770000/accountcode'] === 'nv-admin' && !isset(Pbx::$astdb['CW/770000']), 'astdb not configured');
check($phone('boss')['extension'] === '770000' && !isset($phone('boss')['secret']), 'number not stored, or secret stored in the kvstore');
check(adminPhoneStatus('BOSS') === ['enabled' => true, 'extension' => '770000'] && adminPhoneStatus('dash') === ['enabled' => false, 'extension' => null], 'the status is not the one of the caller');
check($foreign() === $foreignBefore && count(Pbx::$users) === 1, 'other extensions or users changed');
check(!in_array('770000', getUserExtensionNumbers('201'), true), 'service extension listed among user devices');
check($throws(InvalidArgumentException::class, fn() => adminPhoneSession($env, null, $authFile, '')) && $throws(InvalidArgumentException::class, fn() => adminPhoneSession($env, null, $authFile, null)), 'a phone without user accepted');

// A second administrator gets a phone of its own; the first one is never touched.
$syncAuth();
$contact('770000', 'a');
$bossSecret = Pbx::$sip['770000']['secret'];
$dash = adminPhoneSession($env, null, $authFile, 'dash')['session'];
check($dash['extension'] === '770001' && $dash['display_name'] === 'dash (test)' && count(Pbx::$created) === 2, 'the second administrator did not get the next number');
check(Pbx::$sip['770000']['secret'] === $bossSecret && $registered('770000', 'a') && $pjsipReloads() === 0, 'creating a phone changed the phone of another administrator');
check(adminPhoneExtensions() === ['770000', '770001'], 'the phones are not listed');
$syncAuth();
$contact('770001', 'b');
$contact('770000', 'c');
$again = adminPhoneSession($env, null, $authFile, 'DASH');
check($again['session']['extension'] === '770001' && count(Pbx::$created) === 2 && $again['changed'] === false && $again['session']['reloading'] === false, 'the same administrator did not get its phone back');
check($again['session']['secret'] !== $dash['secret'] && $authSecret('770001') === $again['session']['secret'] && $pjsipReloads() === 1, 'a new session must rotate the secret live');
check(!$registered('770001', 'b'), 'the registrations made with the old secret must be removed');
check(Pbx::$sip['770000']['secret'] === $bossSecret && $authSecret('770000') === $bossSecret && $registered('770000', 'a') && $registered('770000', 'c'), 'a session rotated the secret or dropped the registrations of another administrator');
check($authSecret('201') === 'm201' && $authSecret('7700001') === 'other', 'the secrets of other extensions changed');
$third = adminPhoneSession($env, null, $authFile, 'dash');
check($third['session']['secret'] !== $again['session']['secret'] && $authSecret('770001') === $third['session']['secret'], 'every session must rotate the secret');

unlink($authFile);
$offline = adminPhoneSession($env, null, $authFile, 'dash');
check($offline['changed'] === true && $offline['session']['reloading'] === true, 'a secret that cannot be applied live must request a full reload');
check(Pbx::$sip['770001']['secret'] === $offline['session']['secret'], 'the secret must be stored for the full reload');
$syncAuth();

Pbx::$sip['770000']['transport'] = '';
check(adminPhoneSession($env, null, $authFile, 'boss')['changed'] === true && Pbx::$sip['770000']['transport'] === '0.0.0.0-udp', 'drifted settings not repaired');
Pbx::$sip['770000']['context'] = 'from-internal';
check(adminPhoneSession($env, null, $authFile, 'boss')['changed'] === true && Pbx::$sip['770000']['context'] === 'nethvoice-adminphone', 'drifted context not repaired');
$renamed = adminPhoneSession($env, 'Boss phone', $authFile, 'boss');
check($renamed['changed'] === true && Pbx::$sip['770000']['callerid'] === 'Boss phone <770000>' && Pbx::$sip['770001']['callerid'] === 'dash (test) <770001>', 'display name not applied to the own phone only');
check(Pbx::$devices['770000'] === 'Boss phone' && Pbx::$devices['770001'] === 'dash (test)', 'display name not applied to the own device only: '.json_encode(Pbx::$devices));
check(adminPhoneSession($env, null, $authFile, 'boss')['session']['display_name'] === 'Boss phone', 'display name not kept');
foreach (['', '   ', str_repeat('x', 51), 42] as $invalid) {
    check($throws(InvalidArgumentException::class, fn() => adminPhoneSession($env, $invalid, $authFile, 'boss')), 'invalid display name accepted');
}
check(adminPhoneNormalizeName("Admin <x>\n") === 'Admin x', 'display name not sanitized');
check(adminPhoneDefaultName(str_repeat('a', 60)) === str_repeat('a', 43).' (test)' && adminPhoneDefaultName('<>') === 'Admin (test)', 'default name not bounded');
check(adminPhoneSession($env, null, $authFile, 'boss')['session']['secret'] === Pbx::$sip['770000']['secret'], 'session returns a stale secret');

// Numbers: collisions, numbers of the other phones reserved, own number kept, range exhausted.
Pbx::reset();
Pbx::$sip['770000'] = ['secret' => 'taken'];
Pbx::$sip['91770001'] = ['secret' => 'taken'];
Pbx::$sip['0002'] = ['secret' => 'taken'];
Pbx::$ringgroups = ['770003'];
check(adminPhoneSession($env, null, $authFile, 'boss')['session']['extension'] === '770004', 'collision checks not applied');
check(Pbx::$sip['770000'] === ['secret' => 'taken'], 'an extension of another owner was changed');

Pbx::reset();
adminPhoneSession($env, null, $authFile, 'boss');
unset(Pbx::$sip['770000']);
check(adminPhoneSession($env, null, $authFile, 'dash')['session']['extension'] === '770001', 'the number of a phone removed by hand was given to another administrator');
$recreated = adminPhoneSession($env, null, $authFile, 'boss');
check($recreated['session']['extension'] === '770000' && $recreated['changed'] === true, 'externally removed extension not recreated on the same number');

Pbx::reset();
Pbx::$kvstore['adminphones']['boss'] = ['extension' => '770050', 'display_name' => 'boss (test)', 'holder' => '', 'issued_at' => 0];
check(adminPhoneSession($env, null, $authFile, 'boss')['session']['extension'] === '770050', 'stored number not preferred');

Pbx::reset();
Pbx::$kvstore['adminphones']['boss'] = ['extension' => '201', 'display_name' => 'boss (test)', 'holder' => '', 'issued_at' => 0];
$moved = adminPhoneSession($env, null, $authFile, 'boss')['session'];
check($moved['extension'] === '770000' && $foreign() === $foreignBefore, 'the extension of a user was taken as the administrator phone');

Pbx::reset();
check($throws(RuntimeException::class, fn() => adminPhoneSession(['NETHCTI_UI_HOST' => 'cti.example.org'], null, $authFile, 'boss')), 'missing SIP port accepted');

Pbx::reset();
foreach (adminPhoneCandidates() as $candidate) Pbx::$sip[$candidate] = ['secret' => 'taken'];
check(count(adminPhoneCandidates()) === 100 && adminPhoneCandidates()[99] === '770099', 'unexpected number range');
check($throws(AdminPhoneExhaustedException::class, fn() => adminPhoneSession($env, null, $authFile, 'boss')) && count(Pbx::$created) === 0, 'exhausted numbering not reported');
Pbx::reset();
foreach (adminPhoneCandidates() as $i => $candidate) {
    Pbx::$kvstore['adminphones']["user$i"] = ['extension' => $candidate, 'display_name' => "user$i (test)", 'holder' => '', 'issued_at' => 0];
}
check($throws(AdminPhoneExhaustedException::class, fn() => adminPhoneSession($env, null, $authFile, 'boss')) && count(Pbx::$created) === 0, 'the numbers of the other phones were not reserved');
check(adminPhoneSession($env, null, $authFile, 'user5')['session']['extension'] === '770005', 'a phone cannot be created again on its own number');

// The lock: one allocation at a time, also across processes.
check(adminPhoneLocked(function () use ($lockFile) {
    $probe = proc_open([PHP_BINARY, '-r', 'exit(flock(fopen($argv[1], "c"), LOCK_EX | LOCK_NB) ? 0 : 1);', $lockFile], [], $pipes);
    return proc_close($probe);
}, $lockFile) === 1, 'another process can allocate a number while the lock is held');
$shell = file_get_contents(__DIR__.'/../var/www/html/freepbx/rest/api-v2/modules/shell.php');
check(str_contains($shell, 'adminPhoneLocked(fn() => adminPhoneSession('), 'sessions are not opened under the lock');

// Holders: the browsers of the same administrator; other administrators never conflict.
$shows = fn() => count(array_filter(Pbx::$commands, fn($command) => str_starts_with($command[1]['Command'] ?? '', 'pjsip show auth')));
Pbx::reset();
$tab = str_repeat('a1', 16);
$other = str_repeat('b2', 16);
$first = adminPhoneSession($env, null, $authFile, 'boss', $tab, false, 1000)['session'];
check($first['reused'] === false && $phone('boss')['issued_at'] === 1000 && $phone('boss')['holder'] === hash('sha256', "boss\0$tab"), 'a new phone must record its holder and when its secret was issued');
check(!in_array($tab, $phone('boss'), true), 'the holder token must not be stored in clear');
$syncAuth();
$contact('770000', 'aa');
Pbx::$commands = [];
$kept = adminPhoneSession($env, null, $authFile, 'boss', $tab, false, 1000 + ADMINPHONE_SECRET_LIFETIME - 1);
check($kept['session']['reused'] === true && $kept['session']['secret'] === $first['secret'] && $kept['changed'] === false && $kept['session']['reloading'] === false, 'the holder must keep the current secret');
check($pjsipReloads() === 0 && $registered('770000', 'aa') && $authSecret('770000') === $first['secret'], 'keeping the secret must not reload PJSIP or drop the registration');
check($kept['session']['trunk_calls'] === true && $grant('770000') === 'boss', 'a kept secret must still grant the trunk calls of its administrator');
check($throws(AdminPhoneInUseException::class, fn() => adminPhoneSession($env, null, $authFile, 'boss', $other, false, 1001)) && Pbx::$sip['770000']['secret'] === $first['secret'] && $grant('770000') === 'boss', 'another browser of the same administrator took the phone registered elsewhere');
foreach ([['dash', $tab], ['dash', $other], ['dash', null]] as [$user, $token]) {
    $own = adminPhoneSession($env, null, $authFile, $user, $token, false, 1001)['session'];
    check($own['extension'] === '770001' && Pbx::$sip['770000']['secret'] === $first['secret'] && $registered('770000', 'aa') && $grant('770000') === 'boss', 'another administrator touched the phone of boss: '.json_encode([$user, $token]));
    $syncAuth();
}
$expired = adminPhoneSession($env, null, $authFile, 'boss', $tab, false, 1000 + ADMINPHONE_SECRET_LIFETIME);
check($expired['session']['reused'] === false && $expired['session']['secret'] !== $first['secret'] && $authSecret('770000') === $expired['session']['secret'], 'an expired secret must be rotated');
check(!$registered('770000', 'aa'), 'rotating an expired secret must drop the old registration');
$idle = adminPhoneSession($env, null, $authFile, 'boss', $other, false, 2000);
check($idle['session']['reused'] === false && $idle['session']['secret'] !== $expired['session']['secret'] && $phone('boss')['holder'] === hash('sha256', "boss\0$other"), 'another browser must get the phone when nobody is registered');
$contact('770000', 'bb');
$taken = adminPhoneSession($env, null, $authFile, 'boss', $tab, true, 2001);
check($taken['session']['reused'] === false && $taken['session']['secret'] !== $idle['session']['secret'] && !$registered('770000', 'bb'), 'taking the phone over must rotate the secret and drop the other registration');
$contact('770000', 'cc');
$contact('770001', 'dd');
$dashSecret = Pbx::$sip['770001']['secret'];
check(adminPhoneApply(['boss' => 'rotate'], null, $lockFile, $authFile, fn() => null) === false && $phone('boss')['holder'] === '' && !$registered('770000', 'cc'), 'rotating must forget the holder and drop the registrations');
check(Pbx::$sip['770001']['secret'] === $dashSecret && $registered('770001', 'dd'), 'rotating the phone of boss changed the phone of dash');
$contact('770000', 'ee');
check(adminPhoneSession($env, null, $authFile, 'boss', $tab, false, 2002)['session']['reused'] === false, 'after a rotation the holder must get a new secret, not a conflict');
check(adminPhoneSession($env, null, $authFile, 'boss')['session']['reused'] === false && $phone('boss')['holder'] === '', 'a session without a holder must rotate and forget the holder');

Pbx::$commands = [];
Pbx::$shown = ['stale', 'CURRENT'];
$verified = adminPhoneSession($env, null, $authFile, 'boss');
check($verified['session']['reloading'] === false && $shows() === 2, 'the session must wait until PJSIP has loaded the rotated secret');
Pbx::$shown = array_fill(0, 50, 'stale');
$start = microtime(true);
check(adminPhoneAwaitSecret('770000', Pbx::$sip['770000']['secret'], 0.05, 1000) === false && microtime(true) - $start < 1, 'a secret never loaded must stop waiting');
Pbx::$shown = [];
check(adminPhoneAwaitSecret('770000', 'anything', 0.05, 1000) === true, 'an unreadable PJSIP answer must not delay the session');

// Read-only administrators get a phone of their own, without trunk calls, and cannot rename it.
check(adminPhoneReadOnlyCaller(['dashboard', 'trunks'], ['dashboard', 'trunks']) === true, 'a read-only administrator not recognized');
check(adminPhoneReadOnlyCaller([], []) === true, 'an administrator without sections must be treated as read-only');
check(adminPhoneReadOnlyCaller(['dashboard', 'trunks'], ['dashboard']) === false, 'an administrator with a writable section treated as read-only');
check(adminPhoneReadOnlyCaller([NETHVOICE_SUPERADMIN], []) === false, 'the administrator treated as read-only');
Pbx::reset();
$owner = adminPhoneSession($env, null, $authFile, 'boss', $tab, false, 3000)['session'];
$syncAuth();
$contact('770000', 'ff');
Pbx::$commands = [];
check($throws(AdminPhoneReadOnlyException::class, fn() => adminPhoneSession($env, 'Reader phone', $authFile, 'trunkreader', $other, false, 3001, true)) && count(Pbx::$created) === 1, 'a read-only administrator renamed or created a phone');
$reader = adminPhoneSession($env, null, $authFile, 'trunkreader', $other, false, 3001, true);
check($reader['session']['extension'] === '770001' && $reader['changed'] === true && $reader['session']['trunk_calls'] === false && $grant('770001') === null, 'a read-only administrator must get its own phone, without trunk calls');
check(Pbx::$sip['770001']['callerid'] === 'trunkreader (test) <770001>', 'wrong name of the read-only phone');
check(Pbx::$sip['770000']['secret'] === $owner['secret'] && $registered('770000', 'ff') && $grant('770000') === 'boss' && $pjsipReloads() === 0, 'a read-only administrator changed the phone of another administrator');
$syncAuth();
$contact('770001', 'gg');
$readerAgain = adminPhoneSession($env, null, $authFile, 'trunkreader', $other, false, 3002, true);
check($readerAgain['session']['reused'] === true && $readerAgain['session']['secret'] === $reader['session']['secret'], 'a read-only holder must keep its own secret');
check($throws(AdminPhoneInUseException::class, fn() => adminPhoneSession($env, null, $authFile, 'trunkreader', $tab, false, 3003, true)), 'another browser of the read-only administrator must get a conflict');
$back = adminPhoneSession($env, null, $authFile, 'trunkreader', $tab, true, 3004, true);
check($back['session']['reused'] === false && !$registered('770001', 'gg') && Pbx::$sip['770000']['secret'] === $owner['secret'], 'a read-only administrator must take over its own phone only');

// Trunk calls: each phone has its own grant; two allowed administrators call through trunks at once.
Pbx::reset();
$users = [['admin', true], ['boss', true], ['trunker', true], ['dash', false], ['trunkreader', false], ['legacy', false], ['ghost', false]];
$extensions = [];
foreach ($users as [$user, $allowed]) {
    $created = adminPhoneSession($env, null, $authFile, $user)['session'];
    check($created['trunk_calls'] === $allowed && $grant($created['extension']) === ($allowed ? $user : null), 'wrong trunk calls for the new phone of '.$user);
    $extensions[$user] = $created['extension'];
}
check(count(array_unique($extensions)) === count($users), 'two administrators share a phone');
$syncAuth();
foreach ($users as [$user, $allowed]) {
    Pbx::$astdb['NETHVOICE_ADMINPHONE/trunks/'.$extensions[$user]] = 'previous';
}
foreach ($users as [$user, $allowed]) {
    $session = adminPhoneSession($env, null, $authFile, $user)['session'];
    check($session['trunk_calls'] === $allowed && $grant($extensions[$user]) === ($allowed ? $user : null), 'the trunk calls grant does not follow the session of '.$user);
    check($authSecret($extensions[$user]) === $session['secret'], 'the session of '.$user.' did not rotate the secret');
}
check($grant($extensions['admin']) === 'admin' && $grant($extensions['boss']) === 'boss' && $grant($extensions['trunker']) === 'trunker', 'the allowed administrators cannot call through trunks at the same time');
check(!isset(Pbx::$astdb['NETHVOICE_ADMINPHONE/trunks']), 'the grant of the shared phone is written');
unlink($authFile);
$offline = adminPhoneSession($env, null, $authFile, 'trunker');
check($offline['session']['reloading'] === true && $offline['session']['trunk_calls'] === false && $grant($extensions['trunker']) === null && $grant($extensions['boss']) === 'boss', 'a secret not applied live must not grant trunk calls while the old secret still works');
$syncAuth();
adminPhoneSession($env, null, $authFile, 'trunker');
Pbx::$astdb['NETHVOICE_ADMINPHONE/trunks/'.$extensions['dash']] = 'leftover';
Pbx::$astdbStuck = true;
check($throws(RuntimeException::class, fn() => adminPhoneSession($env, null, $authFile, 'dash')) && $grant($extensions['trunker']) === 'trunker', 'a grant that cannot be cleared must stop the session');
Pbx::$astdbStuck = false;

// Changes of the administrators: only the phone of the user changes; FreePBX is reloaded once.
$reloads = 0;
$reload = function () use (&$reloads) { $reloads++; };
$secrets = array_map(fn($extension) => Pbx::$sip[$extension]['secret'], $extensions);
$contact($extensions['trunker'], 't1');
$contact($extensions['boss'], 'b1');
Pbx::$commands = [];
check(adminPhoneApply(['trunker' => 'rotate'], null, $lockFile, $authFile, $reload) === false && $reloads === 0 && $pjsipReloads() === 1, 'a rotation must reload PJSIP only');
check(Pbx::$sip[$extensions['trunker']]['secret'] !== $secrets['trunker'] && $authSecret($extensions['trunker']) === Pbx::$sip[$extensions['trunker']]['secret'] && !$registered($extensions['trunker'], 't1') && $grant($extensions['trunker']) === null, 'the rotation did not apply to the phone of the user');
check(Pbx::$sip[$extensions['boss']]['secret'] === $secrets['boss'] && $registered($extensions['boss'], 'b1') && $grant($extensions['boss']) === 'boss', 'the rotation changed the phone of another administrator');
unlink($authFile);
check(adminPhoneApply(['trunker' => 'rotate', 'nobody' => 'rotate'], null, $lockFile, $authFile, $reload) === true && $reloads === 1, 'a rotation that cannot be loaded live must request a full reload');
$syncAuth();
check(adminPhoneApply(['trunker' => 'delete', 'boss' => 'rotate'], null, $lockFile, $authFile, $reload) === true && $reloads === 2, 'a deletion must reload FreePBX once');
check(!isset(Pbx::$sip[$extensions['trunker']]) && $phone('trunker') === null && $grant($extensions['trunker']) === null && !isset(Pbx::$astdb['AMPUSER/'.$extensions['trunker'].'/accountcode']), 'the phone of a removed administrator is left');
check(isset(Pbx::$sip[$extensions['boss']]) && $phone('boss') !== null && $grant($extensions['boss']) === null, 'the deletion removed another phone');
check(adminPhoneApply(['trunker' => 'delete'], null, $lockFile, $authFile, $reload) === false && $reloads === 2, 'deleting twice must do nothing');
$before = Pbx::$deleted;
check(adminPhoneApply([], ['boss', 'ADMIN'], $lockFile, $authFile, $reload) === true && $reloads === 3, 'the housekeeping must reload once');
check(array_keys(Pbx::$kvstore['adminphones']) === ['admin', 'boss'] && count(Pbx::$deleted) - count($before) === 4, 'the housekeeping must keep only the phones of the administrators');
check(isset(Pbx::$sip[$extensions['admin']], Pbx::$sip[$extensions['boss']]) && !isset(Pbx::$sip[$extensions['dash']]), 'the housekeeping removed the wrong phones');
check(adminPhoneApply([], ['boss', 'admin'], $lockFile, $authFile, $reload) === false && $reloads === 3, 'a housekeeping without changes must not reload');
Pbx::$kvstore['adminphones']['123'] = ['extension' => '770060', 'display_name' => '123 (test)', 'holder' => '', 'issued_at' => 0];
check(adminPhoneApply([], ['boss', 'admin', '123'], $lockFile, $authFile, $reload) === false && $phone('123') !== null, 'the phone of an administrator with a numeric name was removed');
check(adminPhoneApply([], ['boss', 'admin'], $lockFile, $authFile, $reload) === false && $phone('123') === null, 'the phone of a former administrator with a numeric name was left');
Pbx::$kvstore['adminphones']['intruder'] = ['extension' => '201', 'display_name' => 'x', 'holder' => '', 'issued_at' => 0];
check(adminPhoneApply(['intruder' => 'delete'], null, $lockFile, $authFile, $reload) === false && $foreign() === $foreignBefore && $phone('intruder') === null, 'the extension of a user was deleted as an administrator phone');

// The dialplan reads the hidden extensions and the destinations helpers.
check(adminPhoneIsDestination('from-did-direct,'.$extensions['boss'].',1', adminPhoneExtensions()) && adminPhoneIsDestination('ext-local,vmu'.$extensions['boss'].',1', adminPhoneExtensions()), 'a destination of a test phone not recognized');
check(!adminPhoneIsDestination('from-did-direct,201,1', adminPhoneExtensions()) && !adminPhoneIsDestination('app-blackhole,hangup,1', adminPhoneExtensions()), 'a destination of a user hidden');

// Migration: the shared phone of earlier versions becomes the phone of the NethVoice administrator.
$legacy = function () use ($contact) {
    Pbx::reset();
    Pbx::$sip['770000'] = ['secret' => 'legacy', 'accountcode' => 'nv-admin', 'context' => 'nethvoice-adminphone', 'callerid' => 'Old name <770000>'];
    Pbx::$devices['770000'] = 'Admin (test)';
    Pbx::$kvstore['adminphone'] = ['extension' => '770000', 'display_name' => 'Old name', 'holder' => hash('sha256', "dash\0x"), 'issued_at' => '5'];
    Pbx::$astdb['NETHVOICE_ADMINPHONE/trunks'] = 'dash';
    $contact('770000', 'zz');
};
$legacy();
$syncAuth();
check(adminPhoneExtensions() === ['770000'], 'the shared phone is not hidden before its migration');
$migrated = adminPhoneSession($env, null, $authFile, 'dash')['session'];
check($migrated['extension'] === '770001' && $phone('boss')['extension'] === '770000' && $phone('boss')['display_name'] === 'Old name', 'the shared phone was not given to the administrator');
check(!isset(Pbx::$kvstore['adminphone']) || Pbx::$kvstore['adminphone'] === [], 'the shared phone is still stored');
check(!isset(Pbx::$astdb['NETHVOICE_ADMINPHONE/trunks']) && !$registered('770000', 'zz') && Pbx::$sip['770000']['secret'] !== 'legacy' && $authSecret('770000') === Pbx::$sip['770000']['secret'], 'the former holders keep the shared phone');
check(count(Pbx::$created) === 1 && Pbx::$deleted === [], 'the migration created or removed extensions');
check(Pbx::$devices['770000'] === 'Old name' && Pbx::$astdb['AMPUSER/770000/cidname'] === 'Old name' && $migrated['reloading'] === true, 'the migration must name the user and the device of the phone alike: '.json_encode(Pbx::$devices));
check(adminPhoneMigrateLegacy($authFile) === false, 'the migration is not idempotent');
$bossPhone = adminPhoneSession($env, null, $authFile, 'boss')['session'];
check($bossPhone['extension'] === '770000' && $bossPhone['display_name'] === 'Old name' && count(Pbx::$created) === 1, 'the administrator did not get the migrated phone');
check(Pbx::$devices['770000'] === 'Old name', 'the session of the administrator renamed the device again');
$syncAuth();
check(adminPhoneSession($env, null, $authFile, 'boss')['changed'] === false, 'a migrated phone must not reload again');
// A phone migrated by an earlier build: the entry and the user carry the name, the device does not; the next session repairs it once.
Pbx::$devices['770000'] = 'Admin (test)';
$repaired = adminPhoneSession($env, null, $authFile, 'boss');
check($repaired['changed'] === true && $repaired['session']['reloading'] === true && Pbx::$devices['770000'] === 'Old name', 'a stale device description not repaired');
check(adminPhoneSession($env, null, $authFile, 'boss')['changed'] === false, 'the repair is not idempotent');
$legacy();
check(adminPhoneMigrateLegacy($authFile, '') === true && Pbx::$deleted === ['770000'] && !isset(Pbx::$astdb['NETHVOICE_ADMINPHONE/trunks']) && (Pbx::$kvstore['adminphone'] ?? []) === [], 'without administrator the shared phone must be removed');
$legacy();
Pbx::$kvstore['adminphones']['boss'] = ['extension' => '770005', 'display_name' => 'boss (test)', 'holder' => '', 'issued_at' => 0];
check(adminPhoneMigrateLegacy($authFile, 'boss') === true && Pbx::$deleted === ['770000'] && $phone('boss')['extension'] === '770005', 'an administrator with a phone must keep it, the shared one removed');
$legacy();
Pbx::$sip['770000'] = ['secret' => 'user', 'accountcode' => '', 'context' => 'from-internal'];
check(adminPhoneMigrateLegacy($authFile, 'boss') === false && isset(Pbx::$sip['770000']) && $phone('boss') === null && (Pbx::$kvstore['adminphone'] ?? []) === [], 'an extension that is no longer the shared phone was migrated or removed');
$legacy();
$reloads = 0;
check(adminPhoneApply([], ['boss'], $lockFile, $authFile, $reload) === true && $reloads === 1 && $phone('boss')['extension'] === '770000' && Pbx::$devices['770000'] === 'Old name', 'the housekeeping does not migrate the shared phone, or not with one reload');
check(adminPhoneApply([], ['boss'], $lockFile, $authFile, $reload) === false && $reloads === 1, 'a migrated phone must not reload again');

echo "PASS: one test phone per administrator: created on the next free number, reused, repaired, rotated and removed per user; holders are the browsers of the same user; trunk calls granted per phone; read-only administrators get one; the shared phone is migrated\n";
