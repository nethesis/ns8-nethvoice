<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// Recording fakes of FreePBX, the database, the Asterisk manager and the shell, and a sandbox copy of the REST sources that uses them.

$rest = realpath(__DIR__ . '/../../var/www/html/freepbx/rest');
require $rest . '/vendor/autoload.php';
ini_set('error_log', '/dev/null');
error_reporting(E_ALL & ~E_WARNING & ~E_DEPRECATED & ~E_NOTICE);

function check($condition, $message) {
    if (!$condition) { throw new RuntimeException($message); }
}

final class Recorder {
    public static array $log = [];
    public static array $rows = [];
    public static array $returns = [];
    public static array $processes = [];
    public static int $insertId = 0;

    public static function reset(array $case): void {
        self::$log = [];
        self::$rows = $case['rows'] ?? [];
        self::$returns = $case['returns'] ?? [];
        self::$processes = $case['processes'] ?? [];
        self::$insertId = 0;
    }

    public static function rowsFor(string $sql, array $params) {
        foreach (self::$rows as [$pattern, $rows]) {
            if (preg_match($pattern, $sql) === 1) {
                return is_callable($rows) ? $rows($sql, $params) : $rows;
            }
        }
        return [];
    }

    public static function call(string $module, string $method, array $args) {
        self::$log[] = ['call', $module, $method, self::plain($args)];
        $value = self::$returns[$module][$method] ?? null;
        return is_callable($value) && !is_string($value) ? $value(...$args) : $value;
    }

    public static function plain($value) {
        if (is_object($value)) {
            return ['object' => get_class($value)];
        }
        if (is_array($value)) {
            return array_map([self::class, 'plain'], $value);
        }
        return $value;
    }
}

class FakeStatement {
    private array $result = [];
    public function __construct(private string $sql) {}
    public function execute($params = []) {
        Recorder::$log[] = ['execute', $this->sql, Recorder::plain($params ?? [])];
        $this->result = array_values(Recorder::rowsFor($this->sql, $params ?? []));
        return true;
    }
    public function fetchAll($mode = null, ...$rest) {
        $rows = $this->result;
        $this->result = [];
        if ($mode === PDO::FETCH_COLUMN) {
            return array_map(fn($row) => is_array($row) ? reset($row) : $row, $rows);
        }
        if ($mode === PDO::FETCH_OBJ) {
            return array_map(fn($row) => (object) $row, $rows);
        }
        return $rows;
    }
    public function fetch($mode = null) {
        $row = array_shift($this->result);
        if ($row === null) {
            return false;
        }
        return $mode === PDO::FETCH_OBJ ? (object) $row : $row;
    }
    public function fetchObject() {
        $row = array_shift($this->result);
        return $row === null ? false : (object) $row;
    }
    public function fetchColumn($column = 0) {
        $row = array_shift($this->result);
        if ($row === null) {
            return false;
        }
        return is_array($row) ? array_values($row)[$column] ?? false : $row;
    }
    public function rowCount() { return count($this->result); }
    public function closeCursor() { return true; }
    public function errorInfo() { return ['00000', null, null]; }
}

class FakeDatabase {
    public function prepare($sql, $options = []) {
        Recorder::$log[] = ['prepare', $sql];
        return new FakeStatement($sql);
    }
    public function query($sql, ...$rest) {
        $statement = new FakeStatement($sql);
        $statement->execute([]);
        return $statement;
    }
    public function sql($sql, $type = 'query', $mode = null) {
        Recorder::$log[] = ['sql', $sql, $type];
        $rows = array_values(Recorder::rowsFor($sql, []));
        return match ($type) {
            'getAll' => $rows,
            'getRow' => $rows[0] ?? false,
            'getOne' => $rows ? (is_array($rows[0]) ? reset($rows[0]) : $rows[0]) : false,
            default => true,
        };
    }
    public function exec($sql) {
        Recorder::$log[] = ['exec', $sql];
        return 0;
    }
    public function lastInsertId($name = null) { return (string) (++Recorder::$insertId); }
    public function beginTransaction() { Recorder::$log[] = ['begin']; return true; }
    public function commit() { Recorder::$log[] = ['commit']; return true; }
    public function rollBack() { Recorder::$log[] = ['rollback']; return true; }
    public function inTransaction() { return false; }
    public function quote($value) { return "'" . addslashes((string) $value) . "'"; }
    public function setAttribute($attribute, $value) { return true; }
    public function getAttribute($attribute) { return null; }
}

class FakeModule {
    public function __construct(private string $name) {}
    public function __call($method, $args) { return Recorder::call($this->name, $method, $args); }
    public function __get($property) { return new FakeModule($this->name . '.' . $property); }
}

class FreePBX {
    public static function Database() { return new FakeDatabase(); }
    public static function create() { return new FreePBX(); }
    public static function __callStatic($name, $args) { return new FakeModule($name); }
    public function __get($name) { return new FakeModule($name); }
}

function characterizationProcess(string $function, $command, &$first = null, &$second = null) {
    Recorder::$log[] = [$function, (string) $command];
    foreach (Recorder::$processes as $pattern => $code) {
        if (preg_match($pattern, (string) $command) === 1) {
            if ($function === 'exec') {
                $first = [];
                $second = $code;
            } else {
                $first = $code;
            }
            return '';
        }
    }
    if ($function === 'exec') {
        $first = [];
        $second = 0;
    } else {
        $first = 0;
    }
    return '';
}

function characterizationSandbox(string $name, array $modules, bool $withV2 = false): array
{
    $rest = $GLOBALS['rest'];
    $sandbox = sys_get_temp_dir() . "/characterization_{$name}_" . getmypid();
    $run = "$sandbox/run";
    mkdir("$sandbox/rest/modules", 0700, true);
    mkdir($run, 0700, true);
    $copy = function ($from, $to) use (&$copy) {
        if (is_dir($from)) {
            @mkdir($to, 0700, true);
            foreach (array_diff(scandir($from), ['.', '..']) as $entry) { $copy("$from/$entry", "$to/$entry"); }
        } else {
            copy($from, $to);
        }
    };
    $copy("$rest/lib", "$sandbox/rest/lib");
    foreach ($modules as $module) {
        copy("$rest/modules/$module", "$sandbox/rest/modules/$module");
    }
    if ($withV2) {
        $copy("$rest/api-v2", "$sandbox/rest/api-v2");
    }
    $neutralize = function (string $file) use ($run) {
        $source = file_get_contents($file);
        $source = preg_replace('#(include|require)(_once)?\s*\(?\s*([\'"])/(etc|var/www/html/freepbx/admin|var/www/html/freepbx/rest/vendor)/[^\'"]*\3\s*\)?\s*;#', 'null;', $source);
        $source = preg_replace('#(include|require)(_once)?\s*\(?\s*([\'"])/var/www/html/freepbx/rest/lib/([^\'"/]+)\3\s*\)?\s*;#', 'include_once(__DIR__ . \'/../lib/$4\');', $source);
        $source = preg_replace('#(include|require)(_once)?\s*\(?\s*__DIR__\s*\.\s*([\'"])/\.\./\.\./admin/[^\'"]*\3\s*\)?\s*;#', 'null;', $source);
        $source = preg_replace('/(?<![\w>$:\\\\])(system|exec|shell_exec|passthru)\s*\(/', 'characterizationProcess(\'$1\', ', $source);
        $source = str_replace('/var/run/nethvoice/', $run . '/', $source);
        file_put_contents($file, $source);
    };
    $v2Files = $withV2 ? array_merge(glob("$sandbox/rest/api-v2/*.php"), glob("$sandbox/rest/api-v2/*/*.php")) : [];
    foreach (array_merge(glob("$sandbox/rest/lib/*.php"), glob("$sandbox/rest/modules/*.php"), $v2Files) as $file) {
        $neutralize($file);
    }
    register_shutdown_function(function () use ($sandbox) {
        $remove = function ($path) use (&$remove) {
            if (is_dir($path) && !is_link($path)) {
                foreach (array_diff(scandir($path), ['.', '..']) as $entry) { $remove("$path/$entry"); }
                rmdir($path);
            } else {
                unlink($path);
            }
        };
        $remove($sandbox);
    });

    set_include_path("$sandbox/rest");
    chdir("$sandbox/rest");
    $GLOBALS['astman'] = new FakeModule('astman');
    require "$sandbox/rest/lib/JsonResponse.php";
    require_once "$sandbox/rest/lib/Permissions.php";

    return [$sandbox, $run];
}
