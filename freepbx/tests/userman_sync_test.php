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
    public static function create() { return (object)['Userman' => self::$provider]; }
    public static function Config() { return new self(); }
    public function get($key) { return $key === 'ASTRUNDIR' ? self::$runDir : false; }
}

class TestDirectories {
    public $fail = true;
    public $locked = [];
    public $finished = [];
    public function getAllDirectories() {
        return [
            ['id' => 1, 'name' => 'first', 'active' => true, 'config' => ['sync' => '']],
            ['id' => 2, 'name' => 'second', 'active' => true, 'config' => ['sync' => '']],
            ['id' => 3, 'name' => 'disabled', 'active' => false],
        ];
    }
    public function getDirectoryByID($id) { return $this->getAllDirectories()[$id - 1]; }
    public function getDirectoryObjectByID($id) {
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
    $provider = FreePBX::$provider = new TestDirectories();
    $provider->fail = false;
    $options = $argv[4] === 'all' ? ['--syncall' => true] : ['--sync' => '1'];
    echo "ready\n";
    $status = (new Userman())->run(new ArrayInput($options + ['--force' => true]), new BufferedOutput());
    exit($status === 0 && $provider->finished === ($argv[4] === 'all' ? [1, 2] : [1]) ? 0 : 1);
}

FreePBX::$runDir = sys_get_temp_dir().'/userman-sync-'.bin2hex(random_bytes(8));
mkdir(FreePBX::$runDir);
$provider = FreePBX::$provider = new TestDirectories();
try {
    $lock = fopen(FreePBX::$runDir.'/userman.lock', 'ce');
    fwrite($lock, (string)getmypid());
    fflush($lock);
    foreach (['all', 'one'] as $mode) {
        if (!flock($lock, LOCK_EX | LOCK_NB)) {
            throw new RuntimeException('Cannot acquire test lock');
        }
        $child = proc_open([PHP_BINARY, __FILE__, $argv[1], $argv[2], FreePBX::$runDir, $mode],
            [1 => ['pipe', 'w']], $pipes);
        try {
            if (fgets($pipes[1]) !== "ready\n") {
                throw new RuntimeException('Userman test process failed to start');
            }
            $read = [$pipes[1]];
            $write = $except = [];
            if (stream_select($read, $write, $except, 0, 150000) !== 0) {
                throw new RuntimeException('Concurrent sync did not wait for the lock');
            }
        } finally {
            flock($lock, LOCK_UN);
            fclose($pipes[1]);
            $status = proc_close($child);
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
echo "PASS: Userman serializes syncs and reports directory failures\n";
