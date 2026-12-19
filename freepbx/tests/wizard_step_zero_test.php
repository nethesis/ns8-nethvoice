<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// Save the wizard step through POST /configuration/wizard on a database that behaves like the AUTO_INCREMENT column of rest_wizard: step 0 is stored as 0, the other steps and the session SQL mode do not change.

use Slim\Psr7\Factory\ServerRequestFactory;
use Slim\Psr7\Response;

$rest = __DIR__ . '/../var/www/html/freepbx/rest';
require $rest . '/vendor/autoload.php';
require $rest . '/lib/JsonResponse.php';
ini_set('error_log', '/dev/null');

function check($condition, $message) {
    if (!$condition) { throw new RuntimeException($message); }
}

class AutoIncrementDatabase {
    public array $rows = [];
    public array $log = [];
    public string $sessionMode = 'STRICT_TRANS_TABLES,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION';

    public function prepare($sql) { return new AutoIncrementStatement($this, $sql); }
    public function query($sql) { throw new RuntimeException("unexpected query(): $sql"); }
    public function exec($sql) { throw new RuntimeException("unexpected exec(): $sql"); }

    public function insert(string $sql, array $params): bool {
        $this->log[] = $sql;
        $statementMode = $this->sessionMode;
        if (preg_match("/^SET STATEMENT sql_mode = CONCAT_WS\\(',', @@SESSION\\.sql_mode, '([A-Z_]+)'\\) FOR (.*)$/s", $sql, $matches)) {
            $statementMode .= ',' . $matches[1];
            $sql = $matches[2];
        }
        if ($sql !== 'REPLACE INTO `rest_wizard` (`step`,`status`) VALUES (?,?)') {
            throw new RuntimeException("unexpected statement: $sql");
        }
        [$step, $status] = $params;
        $noAutoValueOnZero = in_array('NO_AUTO_VALUE_ON_ZERO', explode(',', $statementMode), true);
        if ($step === null || ((string) $step === '0' && !$noAutoValueOnZero)) {
            $step = 1;
        }
        $this->rows = [['step' => (int) $step, 'status' => $status === false ? '' : (string) $status]];
        return true;
    }
}

class AutoIncrementStatement {
    public function __construct(private AutoIncrementDatabase $db, private string $sql) {}
    public function execute($params = []) { return $this->db->insert($this->sql, $params); }
}

class FreePBX {
    public static AutoIncrementDatabase $db;
    public static function Database() { return self::$db; }
}

function sql($sql) {
    check($sql === 'TRUNCATE `rest_wizard`', "unexpected sql(): $sql");
    FreePBX::$db->rows = [];
}

class FakeApp {
    public array $routes = [];
    public function __call($method, $args) { $this->routes[strtoupper($method) . ' ' . $args[0]] = $args[1]; }
}

$app = new FakeApp();
require $rest . '/modules/configuration.php';

function saveWizard(FakeApp $app, array $body): array {
    FreePBX::$db = new AutoIncrementDatabase();
    $request = (new ServerRequestFactory())->createServerRequest('POST', '/configuration/wizard')->withParsedBody($body);
    $response = $app->routes['POST /configuration/wizard']($request, new Response(), []);
    return [$response->getStatusCode(), FreePBX::$db->rows, FreePBX::$db->sessionMode];
}

$initialMode = (new AutoIncrementDatabase())->sessionMode;
foreach ([
    [['step' => 0, 'status' => 'true'], [['step' => 0, 'status' => 'true']]],
    [['step' => '0', 'status' => 'true'], [['step' => 0, 'status' => 'true']]],
    [['step' => 1, 'status' => 'true'], [['step' => 1, 'status' => 'true']]],
    [['step' => '5', 'status' => 'true'], [['step' => 5, 'status' => 'true']]],
    [['step' => 12, 'status' => 'true'], [['step' => 12, 'status' => 'true']]],
] as [$body, $expected]) {
    [$status, $rows, $mode] = saveWizard($app, $body);
    check($status === 200, 'the wizard step was not saved: ' . json_encode($body) . " $status");
    check($rows === $expected, 'the wizard step ' . json_encode($body) . ' was stored as ' . json_encode($rows));
    check($mode === $initialMode, 'saving the wizard step changed the SQL mode of the session: ' . $mode);
}

echo "PASS: the wizard step 0 is stored as 0 and the other steps are unchanged\n";
