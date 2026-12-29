<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// The REST API logs in to the Asterisk manager only when a request uses it, as the FreePBX bootstrap would.

function check($condition, $message) {
    if (!$condition) { throw new RuntimeException($message); }
}

// Stand-in for the FreePBX class: records the logins and fails the ports listed in $down.
class AGI_AsteriskManager
{
    public static array $logins = [];
    public static array $down = [];
    public $socket = null;
    public function __construct($config = null, $optconfig = array()) {}
    function connect($server = null, $username = null, $secret = null, $events = 'on')
    {
        self::$logins[] = "$server $username $events";
        if (in_array(explode(':', $server)[1], self::$down, true)) {
            return false;
        }
        $this->socket = true;
        return $this->send_request('login', [], false) !== false;
    }
    function connected() { return $this->socket === true; }
    function send_request($action, $parameters = array(), $retry = true) { return $this->socket === true ? ['Response' => 'Success', 'Action' => $action] : false; }
    function disconnect() { if ($this->connected()) { self::$logins[] = 'logoff'; } $this->socket = null; }
}
const FPBX_LOG_CRITICAL = 'critical';
$logged = [];
function freepbx_log($level, $message) { global $logged; $logged[] = "$level $message"; }

require __DIR__ . '/../var/www/html/freepbx/rest/lib/LazyAsteriskManager.php';

$conf = ['ASTMANAGERHOST' => '127.0.0.1', 'ASTMANAGERPROXYPORT' => '5039', 'ASTMANAGERPORT' => '5038', 'AMPMGRUSER' => 'admin', 'AMPMGRPASS' => 'x'];

$astman = new NethvoiceLazyAsteriskManager($conf, null, [], 'off');
check(AGI_AsteriskManager::$logins === [], 'no login at construction');
$astman->disconnect();
check(AGI_AsteriskManager::$logins === [], 'disconnect of an unused manager does not log in');
$response = $astman->send_request('Command', ['Command' => 'core show version']);
check($response['Action'] === 'Command', 'request sent after the login');
check(AGI_AsteriskManager::$logins === ['127.0.0.1:5039 admin off'], 'login through the manager proxy first, events off');
$astman->send_request('Ping');
check(count(AGI_AsteriskManager::$logins) === 1, 'one login per request');

// Without a proxy port, or with the proxy down, the manager is used directly.
AGI_AsteriskManager::$logins = [];
AGI_AsteriskManager::$down = ['5039'];
$astman = new NethvoiceLazyAsteriskManager($conf, null, [], 'off');
check($astman->connected() === true, 'connected() opens the connection');
check(AGI_AsteriskManager::$logins === ['127.0.0.1:5039 admin off', '127.0.0.1:5038 admin off'], 'falls back to the manager port');
AGI_AsteriskManager::$logins = [];
$astman = new NethvoiceLazyAsteriskManager(['ASTMANAGERPROXYPORT' => ''] + $conf, null, [], 'off');
$astman->send_request('Ping');
check(AGI_AsteriskManager::$logins === ['127.0.0.1:5038 admin off'], 'no proxy port');

// A failed login is tried once per request and logged like the bootstrap does.
AGI_AsteriskManager::$logins = [];
AGI_AsteriskManager::$down = ['5039', '5038'];
$astman = new NethvoiceLazyAsteriskManager($conf, null, [], 'off');
check($astman->connected() === false && $astman->connected() === false, 'not connected');
check(count(AGI_AsteriskManager::$logins) === 2, 'one attempt per port');
check($logged === ['critical Connection attempt to AMI failed'], 'failure logged');

echo "lazy astman tests passed\n";
