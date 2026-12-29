<?php
// Run with: php freepbx/tests/nethhotel_agi_test.php
set_error_handler(function ($severity, $message, $file, $line) {
    throw new ErrorException($message, 0, $severity, $file, $line);
});
function check($condition, $message) {
    if (!$condition) throw new RuntimeException($message);
}
$directory = __DIR__.'/../var/www/html/freepbx/admin/modules/nethhotel/agi-bin';
$source = file_get_contents($directory.'/configAlarm.php');
$start = strpos($source, 'function isValidHour(');
eval(substr($source, $start, strpos($source, 'function exitError(', $start) - $start));
foreach (['0000' => '00:00', '0059' => '00:59', '1205' => '12:05', '2359' => '23:59'] as $input => $expected) {
    check(isValidHour((string)$input) === $expected, 'Valid alarm time rejected');
}
foreach (['2400', '2360', '2460', '', '123', '12345', 'ab12', '12:30', "1230\n", '#123'] as $input) {
    check(isValidHour($input) === false, 'Malformed or out-of-range alarm time accepted');
}

define('MAX_TRIES', 3);
$inputs = [];
$enabled = [];
$agi = new class {
    public array $prompts = [];
    public function stream_file($file) { $this->prompts[] = $file; }
};
function requestHour($tries) {
    global $inputs;
    check(count($inputs) > 0, 'Alarm requested an extra unchecked input');
    return array_shift($inputs);
}
function requestStart($tries) { return '2'; }
function neth_debug($message) {}
function enable($extension, $hour, $start) {
    global $enabled;
    $enabled[] = [$extension, $hour, $start];
}
class AgiRejected extends RuntimeException {}
function exitError() { throw new AgiRejected(); }
foreach ([['2359'], ['2460', '2359'], ['2400', '2360', '2359']] as $attempts) {
    $inputs = $attempts;
    $enabled = [];
    edit('88991');
    check($enabled === [['88991', '23:59', '2']] && $inputs === [], 'Alarm correction was not validated before saving');
}
$inputs = ['2460', '2400', '2360'];
$enabled = [];
try {
    edit('88991');
    throw new RuntimeException('Alarm accepted three invalid attempts');
} catch (AgiRejected $e) {
    // Expected after three invalid attempts.
}
check($enabled === [] && $inputs === [], 'Rejected alarm changed the saved configuration');

$source = file_get_contents($directory.'/checkin.php');
$start = strpos($source, '$num =');
$splitAmount = substr($source, $start, strpos($source, ';', $start) - $start + 1);
foreach ([[2, ['2', '00']], [2.50, ['2', '50']], [0.05, ['0', '05']],
    [12.99, ['12', '99']], [1.995, ['2', '00']], [1234.50, ['1234', '50']]] as [$tot, $expected]) {
    eval($splitAmount);
    check($num === $expected, 'Checkout must announce the correct euros and cents');
}

// Run the room routing decision without terminating the test process.
$source = file_get_contents($directory.'/camere.php');
$routing = str_replace('exit(0);', 'return;', substr($source, strpos($source, 'if($numtocall[0]')));
$agi = new class {
    public array $commands = [];
    public function evaluate($command) { $this->commands[] = $command; }
    public function set_variable($name, $value) { $this->commands[] = "SET $name $value"; }
    public function exec($app, $args) { $this->commands[] = "$app $args"; }
};
function findRate($number, $rates) { return $rates[$number] ?? false; }
$target = '88991';
$numtocall = '05550100';
$options = ['prefix' => '0'];
foreach ([[1, 1, 1], [0, 1, 1], [1, 0, 1], [1, 1, 0]] as [$registered, $externalcalls, $enabled]) {
    $rates = ['5550100' => ['enabled' => $enabled]];
    $agi->commands = [];
    $allowed = $registered && $externalcalls && $enabled;
    try {
        eval($routing);
        check($allowed, 'Unauthorized room call was accepted');
    } catch (AgiRejected $e) {
        check(!$allowed, 'Authorized room call was rejected');
    }
    check($agi->commands === ($allowed ? [
        'GOSUB macro-user-callerid s 1 LIMIT,EXTERNAL',
        'SET CDR(cnum) 88991',
        'Goto hotel,05550100,3',
    ] : []), 'Only authorized room calls should initialize caller ID and resume the Hotel route');
}
echo "NethHotel AGI regressions passed\n";
