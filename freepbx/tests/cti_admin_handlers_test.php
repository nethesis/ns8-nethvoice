<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// Run the customer card, CTI profile and video source handlers of cti.php against SQLite, as the superadmin and as limited administrators.

$rest = __DIR__ . '/../var/www/html/freepbx/rest';
require $rest . '/vendor/autoload.php';
require $rest . '/lib/JsonResponse.php';
require $rest . '/lib/Permissions.php';
require $rest . '/lib/libParamUrls.php';
require $rest . '/lib/libStreaming.php';
require $rest . '/lib/libDoorPhones.php';

use Slim\Psr7\Factory\ResponseFactory;
use Slim\Psr7\Factory\ServerRequestFactory;

function check($condition, $message) {
    if (!$condition) { throw new RuntimeException($message); }
}

class FreePBX {
    public static ?PDO $pdo = null;
    public static function Database() { return self::$pdo; }
}

class NethCTI {
    public static ?PDO $pdo = null;
    public static function Database() { return self::$pdo; }
}

class RouteCollector {
    public array $routes = [];
    public function __call($method, $arguments) { $this->routes[strtoupper($method) . ' ' . $arguments[0]] = $arguments[1]; }
}

class RouteArguments {
    public function __construct(private array $arguments) {}
    public function getArgument($name) { return $this->arguments[$name] ?? null; }
}

$created = [];
function postCTIProfile($profile, $id = false) {
    global $created;
    $created[] = $profile;
    return 42;
}

function triggerMiddlewareProfilesReload() {}

function getCTIPermissionProfiles($id) {
    $sth = FreePBX::$pdo->prepare('SELECT id, name FROM rest_cti_profiles WHERE id = ?');
    $sth->execute([$id]);
    return $sth->fetch(PDO::FETCH_ASSOC);
}

function sqlite(array $statements): PDO {
    $db = new PDO('sqlite::memory:');
    $db->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
    foreach ($statements as $statement) {
        $db->exec($statement);
    }
    return $db;
}

function resetDatabases(): void {
    FreePBX::$pdo = sqlite([
        "CREATE TABLE rest_cti_permissions (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL DEFAULT '' UNIQUE, displayname TEXT NOT NULL DEFAULT '', description TEXT NOT NULL DEFAULT '')",
        'CREATE TABLE rest_cti_profiles_permissions (profile_id INTEGER NOT NULL, permission_id INTEGER NOT NULL)',
        'CREATE TABLE rest_cti_macro_permissions_permissions (macro_permission_id INTEGER NOT NULL, permission_id INTEGER NOT NULL)',
        'CREATE TABLE rest_cti_profiles (id INTEGER PRIMARY KEY, name TEXT NOT NULL)',
        "INSERT INTO rest_cti_permissions (id, name, displayname, description) VALUES (4001, 'cc_crm', 'CRM', 'Enable the customer card for this profile'), (4002, 'cc_shop', 'Shop', 'Enable the customer card for this profile'), (4003, 'vs_gate', 'Gate', 'Enable the video source for this profile'), (10, 'spy', 'Spy', 'Listen to calls')",
        'INSERT INTO rest_cti_profiles_permissions VALUES (1, 4001), (3, 4001), (1, 4002), (1, 4003)',
        "INSERT INTO rest_cti_profiles (id, name) VALUES (1, 'Base'), (3, 'Advanced')",
    ]);
    NethCTI::$pdo = sqlite([
        'CREATE TABLE customer_card (id INTEGER PRIMARY KEY, name TEXT NOT NULL, creation TEXT NOT NULL, query TEXT, template TEXT, dbconn_id INTEGER, permission_id INTEGER)',
        "INSERT INTO customer_card VALUES (1, 'CRM', '2026-01-01 00:00:00', 'select 1', 'identity', 5, 4001), (2, 'Shop', '2026-01-02 00:00:00', 'select 2', 'table', 5, 4002), (3, 'Invoices', '2026-01-03 00:00:00', 'select 3', 'identity', 6, NULL)",
    ]);
}

function call($app, string $route, array $permissions, $body = null, array $arguments = [], string $query = ''): array {
    [$method] = explode(' ', $route, 2);
    $request = (new ServerRequestFactory())->createServerRequest($method, '/freepbx/rest' . ($query === '' ? '' : '?' . $query))
        ->withAttribute(NETHVOICE_PERMISSIONS_ATTRIBUTE, $permissions)
        ->withAttribute('route', new RouteArguments($arguments));
    if ($body !== null) {
        $request = $request->withParsedBody($body);
    }
    $response = $app->routes[$route]($request, (new ResponseFactory())->createResponse(), $arguments);
    return [$response->getStatusCode(), (string) $response->getBody()];
}

function cardIds(string $body): array {
    return array_column(json_decode($body, true) ?? [], 'id');
}

function permissions(): array {
    return FreePBX::$pdo->query('SELECT id, name, displayname FROM rest_cti_permissions ORDER BY id')->fetchAll(PDO::FETCH_ASSOC);
}

$app = new RouteCollector();
$sandbox = sys_get_temp_dir() . '/cti-admin-handlers-test-' . getmypid();
mkdir($sandbox);
$lock = "$sandbox/contextLock";
$profilesLibrary = str_replace("'/var/run/nethvoice/contextLock'", var_export($lock, true), file_get_contents($rest . '/lib/libCTIProfiles.php'), $found);
check($found === 1, "expected one profile lock path in libCTIProfiles.php, found $found");
file_put_contents("$sandbox/libCTIProfiles.php", $profilesLibrary);
copy($rest . '/modules/cti.php', "$sandbox/cti.php");
register_shutdown_function(function () use ($sandbox, $lock) {
    @unlink($lock);
    unlink("$sandbox/cti.php");
    unlink("$sandbox/libCTIProfiles.php");
    rmdir($sandbox);
});
require "$sandbox/libCTIProfiles.php";
require $rest . '/lib/libCTIIntegrations.php';
$cwd = getcwd();
chdir(sys_get_temp_dir());
$level = error_reporting(E_ALL & ~E_WARNING);
require "$sandbox/cti.php";
error_reporting($level);
chdir($cwd);
ini_set('error_log', '/dev/null');

$superadmin = [NETHVOICE_SUPERADMIN];
$integrator = ['integrations'];
$userer = ['users'];

$tests = [];

$tests['GET /cti/customer_card filters on the card columns only, joined by AND'] = function () use ($app, $superadmin, $integrator) {
    resetDatabases();
    [$status, $body] = call($app, 'GET /cti/customer_card', $superadmin);
    check($status === 200 && cardIds($body) === [1, 2, 3], "the superadmin must list every card: $status $body");
    check(json_decode($body, true)[0]['profiles'] === [1, 3], "the profiles of a card are not listed: $body");
    [$status, $body] = call($app, 'GET /cti/customer_card', $superadmin, null, [], 'permission_id=4002');
    check($status === 200 && cardIds($body) === [2], "the superadmin must filter on permission_id: $status $body");
    foreach ([$superadmin, $integrator] as $permissions) {
        [$status, $body] = call($app, 'GET /cti/customer_card', $permissions, null, [], 'dbconn_id=5&template=identity');
        check($status === 200 && cardIds($body) === [1], "two filters must both apply: $status $body");
        [$status, $body] = call($app, 'GET /cti/customer_card', $permissions, null, [], 'id=2');
        check($status === 200 && cardIds($body) === [2], "a single filter must apply: $status $body");
        foreach (['id%3D0%20OR%201%3D1%20OR%20id=1', 'id%3D0%09OR%09SLEEP(2)%09OR%09id=1', 'nonexistent=1', 'id[]=1', 'id[a]=1'] as $query) {
            [$status, $body] = call($app, 'GET /cti/customer_card', $permissions, null, [], $query);
            check($status === 400, "the filter $query must be refused, got $status $body");
        }
    }
};

function prepareCardWrites(): void {
    resetDatabases();
    FreePBX::$pdo->exec('CREATE TABLE rest_cti_macro_permissions (id INTEGER PRIMARY KEY, name TEXT NOT NULL)');
    FreePBX::$pdo->exec("INSERT INTO rest_cti_macro_permissions VALUES (7, 'customer_card')");
    NethCTI::$pdo->sqliteCreateFunction('NOW', fn() => '2026-02-01 00:00:00', 0);
}

function cardPermission(string $card): ?array {
    $sth = NethCTI::$pdo->prepare('SELECT permission_id FROM customer_card WHERE name = ?');
    $sth->execute([$card]);
    $id = $sth->fetchColumn();
    if ($id === false || $id === null) {
        return null;
    }
    $sth = FreePBX::$pdo->prepare('SELECT id, name, displayname FROM rest_cti_permissions WHERE id = ?');
    $sth->execute([$id]);

    return $sth->fetch(PDO::FETCH_ASSOC) ?: null;
}

$tests['renaming a customer card keeps its permission key and updates only the display name'] = function () use ($app, $superadmin, $integrator) {
    foreach ([$superadmin, $integrator] as $permissions) {
        prepareCardWrites();
        foreach (['Shop!', 'Big Customers'] as $name) {
            [$status] = call($app, 'PUT /cti/customer_card/{id}', $permissions, ['name' => $name], ['id' => '1']);
            check($status === 200, "the rename to $name must succeed, got $status");
            check(NethCTI::$pdo->query('SELECT name FROM customer_card WHERE id = 1')->fetchColumn() === $name, 'the card was not renamed');
            $rows = permissions();
            check($rows[1] === ['id' => 4001, 'name' => 'cc_crm', 'displayname' => $name] && $rows[2] === ['id' => 4002, 'name' => 'cc_shop', 'displayname' => 'Shop'], 'the permission key changed: ' . json_encode($rows));
        }
        $links = FreePBX::$pdo->query('SELECT profile_id FROM rest_cti_profiles_permissions WHERE permission_id = 4001 ORDER BY profile_id')->fetchAll(PDO::FETCH_COLUMN);
        check($links == [1, 3], 'the profiles of the renamed card changed: ' . json_encode($links));

        [$status] = call($app, 'POST /cti/customer_card', $permissions, ['name' => 'CRM', 'query' => base64_encode('select 1'), 'template' => 'identity', 'dbconn_id' => 5, 'profiles' => [3]]);
        check($status === 200, "a card with the old name of a renamed card must be created, got $status");
        $created = cardPermission('CRM');
        check($created !== null && $created['name'] === 'cc_crm_2' && $created['displayname'] === 'CRM', 'the new card took a used permission: ' . json_encode($created));
        check(cardPermission('Big Customers')['name'] === 'cc_crm', 'the renamed card lost its permission');
    }
};

$tests['the superadmin keeps renaming a card to a name in use, a limited administrator gets 409'] = function () use ($app, $superadmin, $integrator) {
    prepareCardWrites();
    [$status, $body] = call($app, 'PUT /cti/customer_card/{id}', $integrator, ['name' => ' shop '], ['id' => '1']);
    check($status === 409 && json_decode($body, true) === ['message' => CTI_CARD_NAME_IN_USE, 'field' => 'name'], "a limited administrator renamed a card to a name in use: $status $body");
    check(NethCTI::$pdo->query('SELECT name FROM customer_card WHERE id = 1')->fetchColumn() === 'CRM', 'the refused rename changed the card');
    [$status] = call($app, 'PUT /cti/customer_card/{id}', $superadmin, ['name' => 'Shop'], ['id' => '1']);
    check($status === 200 && permissions()[1]['name'] === 'cc_crm', "the superadmin rename changed as on main: $status");
};

$tests['a customer card name that cannot be stored is refused before any write'] = function () use ($app, $superadmin, $integrator) {
    foreach ([$superadmin, $integrator] as $permissions) {
        foreach ([str_repeat('a', CTI_CARD_NAME_MAX_LENGTH + 1), "\u{1F4DE} CRM", '   ', "bad\xC3"] as $name) {
            prepareCardWrites();
            $before = permissions();
            [$status, $body] = call($app, 'POST /cti/customer_card', $permissions, ['name' => $name, 'query' => base64_encode('select 1'), 'template' => 'identity', 'dbconn_id' => 5, 'profiles' => [1]]);
            check($status === 400 && json_decode($body, true)['field'] === 'name', 'the name ' . json_encode(mb_convert_encoding($name, 'UTF-8', 'UTF-8')) . " was not refused: $status $body");
            check(permissions() === $before, 'a refused card left a permission');
            [$status, $body] = call($app, 'PUT /cti/customer_card/{id}', $permissions, ['name' => $name], ['id' => '1']);
            check($status === 400 && json_decode($body, true)['field'] === 'name', "the rename was not refused: $status $body");
            check(permissions() === $before && NethCTI::$pdo->query('SELECT name FROM customer_card WHERE id = 1')->fetchColumn() === 'CRM', 'a refused rename changed the card');
        }
    }
    prepareCardWrites();
    [$status] = call($app, 'POST /cti/customer_card', $superadmin, ['name' => str_repeat('è', CTI_CARD_NAME_MAX_LENGTH), 'query' => base64_encode('select 1'), 'template' => 'identity', 'dbconn_id' => 5, 'profiles' => [1]]);
    check($status === 200, "a name of the maximum length was refused: $status");
};

$tests['a customer card that cannot be stored leaves no permission behind'] = function () use ($app, $superadmin) {
    prepareCardWrites();
    $before = permissions();
    NethCTI::$pdo->exec('DROP TABLE customer_card');
    NethCTI::$pdo->exec('CREATE TABLE customer_card (id INTEGER PRIMARY KEY, name TEXT NOT NULL, creation TEXT NOT NULL, query TEXT, template TEXT, dbconn_id INTEGER, permission_id INTEGER, CHECK (dbconn_id < 100))');
    [$status] = call($app, 'POST /cti/customer_card', $superadmin, ['name' => 'Orders', 'query' => base64_encode('select 1'), 'template' => 'identity', 'dbconn_id' => 500, 'profiles' => [1, 3]]);
    check($status === 500, "the failed insert answered $status");
    check(permissions() === $before, 'the failed card left a permission: ' . json_encode(permissions()));
    $links = (int) FreePBX::$pdo->query('SELECT COUNT(*) FROM rest_cti_profiles_permissions WHERE permission_id > 4003')->fetchColumn()
        + (int) FreePBX::$pdo->query('SELECT COUNT(*) FROM rest_cti_macro_permissions_permissions')->fetchColumn();
    check($links === 0, 'the failed card left profile or macro permission links');
    [$status] = call($app, 'POST /cti/customer_card', $superadmin, ['name' => 'Orders', 'query' => base64_encode('select 1'), 'template' => 'identity', 'dbconn_id' => 5, 'profiles' => [1]]);
    check($status === 200 && cardPermission('Orders')['name'] === 'cc_orders', "the retry was not created with the same permission name: $status");
};

$tests['creating a customer card refuses a name in use and suffixes a taken permission key'] = function () use ($app, $superadmin, $integrator) {
    foreach ([$superadmin, $integrator] as $permissions) {
        prepareCardWrites();
        [$status, $body] = call($app, 'POST /cti/customer_card', $permissions, ['name' => 'crm ', 'query' => base64_encode('select 1'), 'template' => 'identity', 'dbconn_id' => 5, 'profiles' => [1]]);
        check($status === 409 && json_decode($body, true) === ['message' => CTI_CARD_NAME_IN_USE, 'field' => 'name'], "a card name in use was accepted: $status $body");
        foreach (['Клиенты' => 'cc_', 'Заказы' => 'cc__2', 'C-R-M' => 'cc_crm_2'] as $name => $key) {
            [$status] = call($app, 'POST /cti/customer_card', $permissions, ['name' => $name, 'query' => base64_encode('select 1'), 'template' => 'identity', 'dbconn_id' => 5, 'profiles' => [1]]);
            check($status === 200 && cardPermission($name)['name'] === $key, "the card $name was not created with $key: $status " . json_encode(cardPermission($name)));
        }
        [$status] = call($app, 'PUT /cti/customer_card/{id}', $permissions, ['query' => base64_encode('select 3')], ['id' => '3']);
        check($status === 200 && cardPermission('Invoices')['name'] === 'cc_invoices', 'a card without permission did not get one');
    }
};

$tests['DB connections refuse values that cannot be stored and duplicates'] = function () use ($app, $superadmin, $integrator) {
    $connection = ['host' => '198.51.100.7', 'port' => '3306', 'type' => 'mysql', 'user' => 'crm', 'pass' => 'secret', 'name' => 'crm'];
    foreach ([$superadmin, $integrator] as $permissions) {
        resetDatabases();
        NethCTI::$pdo->exec('CREATE TABLE user_dbconn (id INTEGER PRIMARY KEY AUTOINCREMENT, host TEXT NOT NULL, port TEXT NOT NULL, type TEXT NOT NULL, user TEXT NOT NULL, pass TEXT NOT NULL, name TEXT NOT NULL, creation TEXT NOT NULL)');
        NethCTI::$pdo->exec("INSERT INTO user_dbconn VALUES (10, '198.51.100.7', '3306', 'mysql', 'crm', 'secret', 'crm', '2026-01-01'), (11, '198.51.100.8', '3306', 'mysql', 'crm', 'secret', 'crm', '2026-01-01')");
        NethCTI::$pdo->sqliteCreateFunction('NOW', fn() => '2026-02-01 00:00:00', 0);
        foreach (['host' => 129, 'port' => 65, 'type' => 33, 'user' => 65, 'pass' => 65, 'name' => 65] as $field => $length) {
            [$status, $body] = call($app, 'POST /cti/dbconn', $permissions, [$field => str_repeat('a', $length)] + $connection);
            check($status === 400 && json_decode($body, true)['field'] === $field, "a $field of $length characters was accepted: $status $body");
            [$status, $body] = call($app, 'PUT /cti/dbconn/{id}', $permissions, [$field => str_repeat('a', $length)], ['id' => '11']);
            check($status === 400 && json_decode($body, true)['field'] === $field, "an update with a $field of $length characters was accepted: $status $body");
        }
        [$status, $body] = call($app, 'POST /cti/dbconn', $permissions, ['name' => "crm\u{1F4DE}"] + $connection);
        check($status === 400 && json_decode($body, true)['field'] === 'name', "an emoji was accepted: $status $body");
        [$status, $body] = call($app, 'POST /cti/dbconn', $permissions, $connection);
        check($status === 409 && json_decode($body, true) === ['message' => CTI_DBCONN_DUPLICATE, 'field' => 'name'], "a duplicate connection was accepted: $status $body");
        [$status, $body] = call($app, 'PUT /cti/dbconn/{id}', $permissions, ['host' => '198.51.100.7'], ['id' => '11']);
        check($status === 409, "an update to a duplicate was accepted: $status $body");
        [$status] = call($app, 'PUT /cti/dbconn/{id}', $permissions, ['user' => 'crm', 'name' => 'crm'], ['id' => '10']);
        check($status === 200, "an update that keeps its own values was refused: $status");
        [$status] = call($app, 'POST /cti/dbconn', $permissions, ['pass' => str_repeat('è', 64), 'name' => 'orders'] + $connection);
        check($status === 200 && (int) NethCTI::$pdo->query('SELECT COUNT(*) FROM user_dbconn')->fetchColumn() === 3, "a valid connection was not created: $status");
    }
};

$tests['DB connections tell limited administrators which ones are the PBX server'] = function () use ($app, $superadmin, $integrator) {
    resetDatabases();
    NethCTI::$pdo->exec('CREATE TABLE user_dbconn (id INTEGER PRIMARY KEY, host TEXT, port TEXT, type TEXT, user TEXT, pass TEXT, name TEXT, creation TEXT)');
    NethCTI::$pdo->exec("INSERT INTO user_dbconn VALUES (1, 'localhost', '3306', 'mysql', 'pbx', 'secret', 'asterisk', ''), (10, '198.51.100.7', '3306', 'mysql', 'crm', 'secret', 'crm', ''), (11, '127.0.0.2', '3306', 'mysql', 'crm', '', 'crm', '')");
    [$status, $body] = call($app, 'GET /cti/dbconn', $integrator);
    $flags = array_column(json_decode($body, true), 'pbx_server', 'id');
    check($status === 200 && $flags === [1 => true, 10 => false, 11 => true], "unexpected flags: $status $body");
    check(!str_contains($body, 'secret'), 'a limited administrator received a password');
    [$status, $body] = call($app, 'GET /cti/dbconn', $superadmin);
    $rows = json_decode($body, true);
    check($status === 200 && !array_key_exists('pbx_server', $rows[0]) && $rows[1]['pass'] === 'secret', "the superadmin answer changed: $body");
};

$tests['built-in and used card templates cannot be deleted'] = function () {
    resetDatabases();
    NethCTI::$pdo->exec("INSERT INTO customer_card VALUES (4, 'Orders', '2026-01-04 00:00:00', 'select 4', 'orders_custom', 6, NULL)");
    $dir = sys_get_temp_dir() . '/cti-templates-' . getmypid();
    mkdir($dir);
    foreach (['identity.ejs', 'orders_custom.ejs', 'spare_custom.ejs', 'orders.ejs'] as $file) {
        touch("$dir/$file");
    }
    try {
        check(ctiCardTemplateDeleteStatus($dir, 'identity', fn() => NethCTI::$pdo) === [403, ['message' => CTI_TEMPLATE_BUILT_IN]], 'a built-in template can be deleted');
        check(ctiCardTemplateDeleteStatus($dir, 'orders', fn() => NethCTI::$pdo) === [409, ['message' => CTI_TEMPLATE_IN_USE, 'field' => 'name']], 'a template in use can be deleted');
        check(ctiCardTemplateDeleteStatus($dir, 'spare', fn() => NethCTI::$pdo) === null, 'an unused custom template cannot be deleted');
        check(ctiCardTemplateDeleteStatus($dir, 'missing', fn() => NethCTI::$pdo) === null, 'a missing template changed the answer');
    } finally {
        array_map('unlink', glob("$dir/*.ejs"));
        rmdir($dir);
    }
};

$tests['POST /cti/profiles checks the name only for limited administrators'] = function () use ($app, $superadmin, $userer) {
    global $created;
    resetDatabases();
    foreach ([['name' => ''], ['name' => '  '], ['name' => 'Base'], ['macro_permissions' => []]] as $profile) {
        $created = [];
        [$status, $body] = call($app, 'POST /cti/profiles', $superadmin, $profile);
        check($status === 200 && $body === '{"id":42}' && $created === [$profile], 'the superadmin must create the profile as before: ' . json_encode([$profile, $status, $body, $created]));
    }
    foreach ([[['name' => ''], 422], [['name' => '  '], 422], [['macro_permissions' => []], 422], [['name' => 'Base'], 409], [['name' => ' Base '], 409]] as [$profile, $expected]) {
        $created = [];
        [$status] = call($app, 'POST /cti/profiles', $userer, $profile);
        check($status === $expected && $created === [], json_encode($profile) . " from a limited administrator: expected $expected, got $status");
    }
    $created = [];
    [$status] = call($app, 'POST /cti/profiles', $userer, ['name' => ' Sales ']);
    check($status === 200 && $created === [['name' => 'Sales']], 'a limited administrator must create a profile with a trimmed name');
};

$tests['POST /cti/profiles/{id} checks the profile only for limited administrators and answers 423 to everyone while locked'] = function () use ($app, $superadmin, $userer, $lock) {
    global $created;
    resetDatabases();
    FreePBX::$pdo->exec("INSERT INTO rest_cti_profiles (id, name) VALUES (5, 'Hotel')");
    foreach ([['9', ['name' => 'Ghost']], ['1', ['name' => '']], ['1', ['name' => '  ']], ['1', ['name' => 'Advanced']], ['5', ['name' => 'Reception']], ['1', ['name' => 'Hotel']], ['1', ['macro_permissions' => []]]] as [$id, $profile]) {
        $created = [];
        [$status, $body] = call($app, 'POST /cti/profiles/{id}', $superadmin, $profile, ['id' => $id]);
        check($status === 200 && $body === '{"status":true}' && $created === [$profile], 'the superadmin must edit the profile as before: ' . json_encode([$id, $profile, $status, $body, $created]));
    }
    foreach ([['9', ['name' => 'Ghost'], 404], ['1', ['name' => ''], 422], ['1', ['name' => '  '], 422], ['1', ['name' => 'Advanced'], 409], ['1', ['name' => ' Advanced '], 409], ['5', ['name' => 'Reception'], 422], ['1', ['name' => 'Hotel'], 422]] as [$id, $profile, $expected]) {
        $created = [];
        [$status] = call($app, 'POST /cti/profiles/{id}', $userer, $profile, ['id' => $id]);
        check($status === $expected && $created === [], json_encode([$id, $profile]) . " from a limited administrator: expected $expected, got $status");
    }
    foreach ([[['macro_permissions' => []], ['macro_permissions' => [], 'name' => 'Base']], [['name' => ' Sales '], ['name' => 'Sales']]] as [$profile, $expected]) {
        $created = [];
        [$status] = call($app, 'POST /cti/profiles/{id}', $userer, $profile, ['id' => '1']);
        check($status === 200 && $created === [$expected], 'a limited administrator must edit the profile with a checked name: ' . json_encode([$status, $created]));
    }
    touch($lock);
    try {
        foreach ([$superadmin, $userer] as $permissions) {
            $created = [];
            [$status, $body] = call($app, 'POST /cti/profiles/{id}', $permissions, ['name' => 'Base'], ['id' => '1']);
            check($status === 423 && $created === [], 'a locked profile change must answer 423 to ' . json_encode($permissions) . ": $status $body");
        }
    } finally {
        unlink($lock);
    }
    touch($lock, time() - 60);
    $created = [];
    [$status, $body] = call($app, 'POST /cti/profiles/{id}', $userer, ['name' => 'Base'], ['id' => '1']);
    check($status === 200 && $created === [['name' => 'Base']] && !file_exists($lock), "a stale profile lock must be replaced and released: $status $body");
    foreach (['directory', 'dangling link'] as $kind) {
        $kind === 'directory' ? mkdir($lock) : symlink("$lock.missing/contextLock", $lock);
        if ($kind === 'directory') {
            touch($lock, time() - 60);
        }
        try {
            $created = [];
            [$status, $body] = call($app, 'POST /cti/profiles/{id}', $superadmin, ['name' => 'Base'], ['id' => '1']);
            check($status === 423 && $created === [], "a profile lock ($kind) that cannot be taken must answer 423: $status $body");
        } finally {
            $kind === 'directory' ? rmdir($lock) : unlink($lock);
        }
    }
};

$tests['video sources of limited administrators never reach the PBX node'] = function () use ($app, $superadmin, $integrator) {
    $node = ['192.0.2.5', '2001:db8::5', '10.5.4.0/24'];
    $resolve = fn(string $host) => ['camera.example.test' => ['192.0.2.5'], 'yard.example.test' => ['198.51.100.7'], 'vpn.example.test' => ['198.51.100.8', '10.5.4.2']][$host] ?? [$host];
    $source = fn(string $url, array $gates = []) => ['url' => $url, 'gates' => $gates];
    $refused = function (array $source) use ($resolve, $node) {
        try {
            ctiStreamingCheckNodeDestinations($source, $resolve, $node);
            return null;
        } catch (StreamingValidationException $e) {
            return $e->getField();
        }
    };
    check($refused($source('http://198.51.100.7/snap.jpg')) === null, 'a LAN device was refused');
    check($refused($source('rtsp://yard.example.test/live')) === null, 'a device name was refused');
    check($refused($source('http://192.0.2.5/snap.jpg')) === 'url', 'a node address was accepted');
    check($refused($source('rtsp://camera.example.test:8554/live')) === 'url', 'a name of the node was accepted');
    check($refused($source('rtsps://[2001:db8::5]/live')) === 'url', 'an IPv6 node address was accepted');
    check($refused($source('http://[::ffff:192.0.2.5]/snap.jpg')) === 'url', 'an IPv4-mapped node address was accepted');
    check($refused($source('http://vpn.example.test/snap.jpg')) === 'url', 'a name with a cluster VPN address was accepted');
    $gates = [['type' => 'dtmf', 'code' => '*1', 'url' => null], ['type' => 'url', 'url' => 'http://198.51.100.7/open'], ['type' => 'url', 'url' => 'https://camera.example.test/relay']];
    check($refused($source('rtsp://198.51.100.7/live', $gates)) === 'gates[2].url', 'a gate of the node was accepted');
    check(ctiStreamingNodeSource($source('rtsp://198.51.100.7/live', $gates), $resolve, $node), 'a source with a gate of the node is not flagged for the list');
    check(ctiStreamingNodeSource($source('http://192.0.2.5/snap.jpg'), $resolve, $node), 'a source of the node is not flagged for the list');
    check(!ctiStreamingNodeSource($source('rtsp://yard.example.test/live', array_slice($gates, 0, 2)), $resolve, $node), 'a LAN source is flagged for the list');

    $nodeAddress = null;
    foreach (streaming_node_networks() as $network) {
        if (!str_contains($network, '/') && !streaming_ip_blocked($network)) {
            $nodeAddress = $network;
            break;
        }
    }
    if ($nodeAddress !== null) {
        $host = str_contains($nodeAddress, ':') ? "[$nodeAddress]" : $nodeAddress;
        [$status, $body] = call($app, 'POST /cti/streaming', $integrator, ['descr' => 'Door', 'url' => "http://$host:9/door.jpg", 'profiles' => []]);
        check($status === 400 && json_decode($body, true) === ['status' => 'the device address is not allowed: the addresses of the PBX node are refused', 'field' => 'url'], "a limited administrator saved a source of the node: $status $body");
        [$status, $body] = call($app, 'POST /cti/streaming', $integrator, ['descr' => 'Door', 'url' => 'rtsp://198.51.100.7/live', 'gates' => [['type' => 'url', 'url' => "http://$host:9/open"]], 'profiles' => []]);
        check($status === 400 && json_decode($body, true)['field'] === 'gates[0].url', "a limited administrator saved a gate of the node: $status $body");
        [$status, $body] = call($app, 'PUT /cti/streaming/{descr}', $integrator, ['descr' => 'Door', 'url' => "http://$host:9/door.jpg"], ['descr' => 'Door']);
        check($status !== 200, "a limited administrator updated a source of the node: $status $body");
        [$status, $body] = call($app, 'POST /cti/sources/test', $integrator, ['url' => "http://$host:9/door.jpg", 'details' => true]);
        $result = json_decode($body, true);
        check($status === 200 && $result['success'] === false && $result['reason'] === 'address_not_allowed', "a limited administrator tested a source of the node: $status $body");
        [$status, $body] = call($app, 'POST /cti/sources/test', $superadmin, ['url' => "http://$host:9/door.jpg", 'details' => true]);
        $result = json_decode($body, true);
        check($status === 200 && $result['reason'] !== 'address_not_allowed', "the superadmin cannot test a source of the node as on main: $status $body");
    }
};

$tests['only the superadmin sends the door phone password to a confirmed address'] = function () use ($app, $superadmin, $integrator) {
    $refused = ['status' => 'only the superadmin can confirm the address of a door phone: type the password', 'field' => 'door_phone_confirm_address'];
    $source = ['descr' => 'Door', 'url' => 'rtsp://203.0.113.9:555/h264/stream.live0', 'user' => 'admin', 'door_phone' => '0C-38-3E-32-6B-84', 'door_phone_confirm_address' => true, 'profiles' => []];
    $check = ['url' => $source['url'], 'user' => 'admin', 'door_phone' => $source['door_phone'], 'door_phone_confirm_address' => true, 'details' => true];
    foreach ([true, 'true', 1] as $confirm) {
        [$status, $body] = call($app, 'POST /cti/streaming', $integrator, array_merge($source, ['door_phone_confirm_address' => $confirm]));
        check($status === 400 && json_decode($body, true) === $refused, 'a limited administrator confirmed the address of a door phone with ' . json_encode($confirm) . ": $status $body");
    }
    [$status, $body] = call($app, 'PUT /cti/streaming/{descr}', $integrator, $source, ['descr' => 'Door']);
    check($status === 400 && json_decode($body, true) === $refused, "a limited administrator confirmed the address of a door phone on a change: $status $body");
    [$status, $body] = call($app, 'POST /cti/sources/test', $integrator, $check);
    check($status === 400 && json_decode($body, true) === $refused, "a limited administrator confirmed the address of a door phone in a check: $status $body");

    $invalid = ['door_phone' => 'not-a-mac'];
    [$status, $body] = call($app, 'POST /cti/streaming', $integrator, array_merge($source, $invalid, ['door_phone_confirm_address' => false]));
    check($status === 400 && json_decode($body, true)['field'] === 'door_phone', "a limited administrator without the confirmation was refused: $status $body");
    [$status, $body] = call($app, 'POST /cti/streaming', $superadmin, array_merge($source, $invalid));
    check($status === 400 && json_decode($body, true)['field'] === 'door_phone', "the superadmin cannot confirm the address of a door phone: $status $body");
    [$status, $body] = call($app, 'POST /cti/sources/test', $superadmin, array_merge($check, $invalid));
    check($status === 400 && json_decode($body, true)['field'] === 'door_phone', "the superadmin cannot confirm the address of a door phone in a check: $status $body");
};

$tests['source checks of limited administrators are rate limited'] = function () use ($app, $superadmin, $integrator) {
    $file = sys_get_temp_dir() . '/nethvoice-streaming-source-test.json';
    $saved = is_file($file) ? file_get_contents($file) : null;
    try {
        file_put_contents($file, json_encode(array_fill(0, STREAMING_REACHABILITY_LIMIT, time())));
        [$status, $body] = call($app, 'POST /cti/sources/test', $integrator, ['url' => 'http://127.0.0.1:9/door.jpg', 'details' => true]);
        check($status === 429 && json_decode($body, true) === ['status' => 'too many source checks, try again in a minute'], "a limited administrator passed the limit: $status $body");
        [$status, $body] = call($app, 'POST /cti/sources/test', $integrator, ['url' => 'not a url']);
        check($status === 400, "an invalid URL was counted before the validation: $status $body");
        [$status, $body] = call($app, 'POST /cti/sources/test', $superadmin, ['url' => 'http://127.0.0.1:9/door.jpg', 'details' => true]);
        check($status === 200 && json_decode($body, true)['reason'] === 'address_not_allowed', "the superadmin is rate limited: $status $body");
        file_put_contents($file, json_encode(array_fill(0, STREAMING_REACHABILITY_LIMIT - 1, time())));
        [$status, $body] = call($app, 'POST /cti/sources/test', $integrator, ['url' => 'http://127.0.0.1:9/door.jpg', 'details' => true]);
        check($status === 200 && json_decode($body, true)['reason'] === 'address_not_allowed', "a limited administrator refused within the limit: $status $body");
        check(count(json_decode(file_get_contents($file), true)) === STREAMING_REACHABILITY_LIMIT, 'the check was not counted');
    } finally {
        $saved === null ? @unlink($file) : file_put_contents($file, $saved);
    }
};

$tests['video sources saved by limited administrators are marked for the address guard'] = function () {
    $current = ['url' => 'http://192.0.2.30/door.jpg', 'gates' => [['type' => 'url', 'url' => 'http://192.0.2.31/open']], 'guard_addresses' => '0'];
    check(ctiStreamingGuardAddresses(true, ['url' => 'http://192.0.2.32/door.jpg', 'gates' => []]) === 0, 'a source of the superadmin is guarded');
    check(ctiStreamingGuardAddresses(true, ['url' => 'http://192.0.2.32/door.jpg', 'gates' => []], array_merge($current, ['guard_addresses' => '1'])) === 0, 'a save of the superadmin kept the guard');
    check(ctiStreamingGuardAddresses(false, ['url' => 'http://192.0.2.32/door.jpg', 'gates' => []]) === 1, 'a source of a limited administrator is not guarded');
    check(ctiStreamingGuardAddresses(false, ['url' => $current['url'], 'gates' => $current['gates']], $current) === 0, 'a limited administrator who kept the addresses guarded a source of the superadmin');
    check(ctiStreamingGuardAddresses(false, ['url' => 'http://192.0.2.32/door.jpg', 'gates' => $current['gates']], $current) === 1, 'a URL changed by a limited administrator is not guarded');
    check(ctiStreamingGuardAddresses(false, ['url' => $current['url'], 'gates' => [['type' => 'url', 'url' => 'http://192.0.2.33/open']]], $current) === 1, 'a gate changed by a limited administrator is not guarded');
    check(ctiStreamingGuardAddresses(false, ['url' => $current['url'], 'gates' => $current['gates']], array_merge($current, ['guard_addresses' => '1'])) === 1, 'a limited administrator removed the guard');

    $db = sqlite([
        "CREATE TABLE rest_cti_permissions (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL DEFAULT '' UNIQUE, displayname TEXT NOT NULL DEFAULT '', description TEXT NOT NULL DEFAULT '')",
        'CREATE TABLE rest_cti_profiles_permissions (profile_id INTEGER NOT NULL, permission_id INTEGER NOT NULL)',
        "CREATE TABLE rest_cti_streaming (descr TEXT PRIMARY KEY, type TEXT, url TEXT, user TEXT, secret TEXT, `frame-rate` INTEGER, exten INTEGER, open TEXT, guard_addresses INTEGER NOT NULL DEFAULT 0, tls_skip_verify INTEGER NOT NULL DEFAULT 0, tls_fingerprint TEXT, door_phone TEXT)",
        'CREATE TABLE rest_cti_streaming_gates (id INTEGER PRIMARY KEY AUTOINCREMENT, source TEXT, position INTEGER, name TEXT, type TEXT, code TEXT, url TEXT, method TEXT, username TEXT, password TEXT, tls_fingerprint TEXT)',
        "INSERT INTO rest_cti_permissions (id, name, displayname) VALUES (4003, 'vs_gate', 'Gate')",
        "INSERT INTO rest_cti_streaming (descr, type, url, user, secret, `frame-rate`, open) VALUES ('Gate', 'image', 'http://192.0.2.20/gate.jpg', '', '', 1000, '')",
    ]);
    $source = streaming_normalize_source(['descr' => 'Gate 2', 'url' => 'http://198.51.100.20/gate.jpg', 'gates' => []], ['descr' => 'Gate', 'url' => 'http://192.0.2.20/gate.jpg', 'user' => '', 'secret' => '', 'gates' => []], fn() => ['198.51.100.20']);
    ctiStoreStreamingSource($db, $source, [1], 1, 'Gate');
    check($db->query("SELECT descr || ' ' || guard_addresses FROM rest_cti_streaming")->fetchColumn() === 'Gate 2 1', 'the guard of a renamed source was not stored');
    ctiStoreStreamingSource($db, $source, [1], 0, 'Gate 2');
    check($db->query('SELECT guard_addresses FROM rest_cti_streaming')->fetchColumn() == 0, 'the guard was not removed by the superadmin');
    try {
        ctiStoreStreamingSource($db, array_merge($source, ['descr' => 'Gate 3']), [1], 1, 'Missing');
        check(false, 'a missing source was stored');
    } catch (StreamingNotFoundException $e) {
        check(!$db->inTransaction(), 'the transaction is still open');
    }

    $cti = streaming_cti_config([
        'Guarded' => ['descr' => 'Guarded', 'type' => 'image', 'url' => 'http://198.51.100.20/a.jpg', 'user' => '', 'secret' => '', 'gates' => [], 'guard_addresses' => '1'],
        'Open' => ['descr' => 'Open', 'type' => 'image', 'url' => 'http://198.51.100.21/b.jpg', 'user' => '', 'secret' => '', 'gates' => [], 'guard_addresses' => '0'],
        'Legacy' => ['descr' => 'Legacy', 'type' => 'image', 'url' => 'http://198.51.100.22/c.jpg', 'user' => '', 'secret' => '', 'gates' => []],
    ]);
    check($cti['vs_guarded']['guard_addresses'] === true && $cti['vs_open']['guard_addresses'] === false && $cti['vs_legacy']['guard_addresses'] === false, 'the guard is not written for nethcti-server: ' . json_encode($cti));
    check(!array_key_exists('guard_addresses', streaming_public_source(['descr' => 'Guarded', 'type' => 'image', 'url' => 'http://198.51.100.20/a.jpg', 'user' => '', 'secret' => '', 'gates' => [], 'guard_addresses' => '1'])), 'the guard is listed by the REST API');
};

$failures = 0;
foreach ($tests as $name => $test) {
    try {
        $test();
        echo "ok - $name\n";
    } catch (Throwable $e) {
        $failures++;
        echo "not ok - $name: {$e->getMessage()} ({$e->getFile()}:{$e->getLine()})\n";
    }
}
if ($failures > 0) {
    echo "FAIL: $failures of " . count($tests) . " tests\n";
    exit(1);
}
echo 'PASS: ' . count($tests) . " tests\n";
