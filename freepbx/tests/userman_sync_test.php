<?php
// Exercise the patched Userman command with the same Symfony Console as fwconsole.
use FreePBX\Console\Command\Userman;
use Symfony\Component\Console\Input\ArrayInput;
use Symfony\Component\Console\Output\BufferedOutput;

require $argv[2].'/amp_conf/htdocs/admin/libraries/Composer/vendor/autoload.php';
require $argv[1].'/Console/Userman.class.php';
if (!function_exists('_')) {
    function _($text) { return $text; }
}

class FreePBX {
    public static $provider;
    public static $runDir;
    public static function create() { return (object)['Userman' => self::$provider ??= new TestDirectories()]; }
    public static function Config() { return new self(); }
    public function get($key) { return $key === 'ASTRUNDIR' ? self::$runDir : false; }
}

class TestDirectories {
    public $fail = false;
    public $locked = [];
    public $finished = [];
    private $directoryIds;
    public function __construct() {
        $this->directoryIds = array_column($this->getAllDirectories(), 'id');
    }
    public function getAllDirectories() {
        $directories = [
            ['id' => 1, 'name' => 'first', 'active' => true, 'config' => ['sync' => '']],
            ['id' => 2, 'name' => 'second', 'active' => true, 'config' => ['sync' => '']],
            ['id' => 3, 'name' => 'disabled', 'active' => false],
        ];
        if (file_exists(FreePBX::$runDir.'/added-directory')) {
            $directories[] = ['id' => 4, 'name' => 'new', 'active' => true, 'config' => ['sync' => '']];
        }
        return $directories;
    }
    public function getDirectoryByID($id) { return $this->getAllDirectories()[$id - 1]; }
    public function getDirectoryObjectByID($id) {
        if (!in_array($id, $this->directoryIds)) {
            return null;
        }
        return new class($this->fail && $id === 1) {
            public function __construct(private bool $fail) {}
            public function sync($output) {
                if ($this->fail) { throw new RuntimeException('Directory unavailable'); }
            }
        };
    }
    public function getConfig($key) { return 0; }
    public function setConfig($key, $value) {}
    public function lockDirectory($id) { $this->locked[$id] = true; }
    public function unlockDirectory($id) { unset($this->locked[$id]); }
    public function syncDisplayNamesAfterDirectorySync($id) {
        $this->finished[] = $id;
        return ['updated' => 0, 'skipped' => 1, 'errors' => ['Display name update skipped']];
    }
}

if (isset($argv[3])) {
    FreePBX::$runDir = $argv[3];
    $options = $argv[4] === 'one' ? ['--sync' => '4'] : ['--syncall' => true];
    if ($argv[4] !== 'busy') {
        $options['--lock-timeout'] = $argv[4] === 'timeout' ? '1' : '5';
    }
    echo "ready\n";
    $output = new BufferedOutput();
    $start = hrtime(true);
    $status = (new Userman())->run(new ArrayInput($options + ['--force' => true]), $output);
    if (in_array($argv[4], ['busy', 'timeout'], true)) {
        $elapsed = (hrtime(true) - $start) / 1000000000;
        $ok = $status === 1 && FreePBX::$provider === null
            && str_contains($output->fetch(), 'User Manager is already syncing')
            && ($argv[4] === 'busy' || $elapsed >= 1);
    } else {
        $ok = $status === 0 && FreePBX::$provider->finished === ($argv[4] === 'all' ? [1, 2, 4] : [4]);
    }
    echo $ok ? "passed\n" : "failed\n";
    exit($ok ? 0 : 1);
}

FreePBX::$runDir = sys_get_temp_dir().'/userman-sync-'.bin2hex(random_bytes(8));
mkdir(FreePBX::$runDir);
$provider = FreePBX::$provider = new TestDirectories();
try {
    $lock = fopen(FreePBX::$runDir.'/userman.lock', 'ce');
    fwrite($lock, (string)getmypid());
    fflush($lock);
    foreach (['busy', 'timeout', 'all', 'one'] as $mode) {
        if (!flock($lock, LOCK_EX | LOCK_NB)) {
            throw new RuntimeException('Cannot acquire test lock');
        }
        $child = proc_open([PHP_BINARY, __FILE__, $argv[1], $argv[2], FreePBX::$runDir, $mode],
            [1 => ['pipe', 'w']], $pipes);
        $waits = in_array($mode, ['all', 'one'], true);
        try {
            stream_set_timeout($pipes[1], $mode === 'busy' ? 1 : 3);
            if (fgets($pipes[1]) !== "ready\n") {
                throw new RuntimeException('Userman test process failed to start');
            }
            if ($waits) {
                $read = [$pipes[1]];
                $write = $except = [];
                if (stream_select($read, $write, $except, 0, 150000) !== 0) {
                    throw new RuntimeException('Concurrent sync did not wait for the lock');
                }
                touch(FreePBX::$runDir.'/added-directory');
                flock($lock, LOCK_UN);
            }
            if (fgets($pipes[1]) !== "passed\n") {
                throw new RuntimeException('Unexpected result for concurrent sync: '.$mode);
            }
        } finally {
            flock($lock, LOCK_UN);
            fclose($pipes[1]);
            $status = proc_close($child);
            if (file_exists(FreePBX::$runDir.'/added-directory')) {
                unlink(FreePBX::$runDir.'/added-directory');
            }
        }
        if ($status !== 0) {
            throw new RuntimeException('Waiting sync failed after lock release');
        }
    }
    foreach ([true, false] as $fail) {
        $provider->fail = $fail;
        $provider->finished = [];
        $output = new BufferedOutput();
        $status = (new Userman())->run(new ArrayInput(['--syncall' => true, '--force' => true]), $output);
        $messages = $output->fetch();
        if ($status !== ($fail ? 1 : 0) || $provider->finished !== ($fail ? [2] : [1, 2])) {
            throw new RuntimeException('Unexpected --syncall result: '.$status.' '.$messages);
        }
        if ($provider->locked || !flock($lock, LOCK_EX | LOCK_NB)) {
            throw new RuntimeException('Userman retained a sync lock');
        }
        flock($lock, LOCK_UN);
        if (!str_contains($messages, 'Display name update skipped')) {
            throw new RuntimeException('Missing display name warning in command output');
        }
        if ($fail && !str_contains($messages, 'Directory unavailable')) {
            throw new RuntimeException('Missing directory error in command output');
        }
    }
} finally {
    fclose($lock);
    if (file_exists(FreePBX::$runDir.'/userman.lock')) { unlink(FreePBX::$runDir.'/userman.lock'); }
    rmdir(FreePBX::$runDir);
}
echo "PASS: Userman bounds lock waits, loads current directories and reports directory failures\n";
