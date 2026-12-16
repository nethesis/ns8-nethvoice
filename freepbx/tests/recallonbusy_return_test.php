#!/usr/bin/env php
<?php
// Run in the FreePBX image (or mount REST at /var/www/html/freepbx/rest).
// Usage: php recallonbusy_return_test.php <core-dir> <framework-dir>
if ($argc !== 3) { exit(2); }
$framework = is_file($argv[2].'/admin/libraries/extensions.class.php')
    ? $argv[2] : $argv[2].'/amp_conf/htdocs';
require $framework.'/admin/libraries/extensions.class.php';
class featurecode {
    public function __construct(...$args) {}
    public function getCodeActive() { return ''; }
}
interface BMO {}
class FreePBX_Helpers {}
class FreePBX {
    public static function Core() { return new self(); }
    public static function Modules() { return new self(); }
    public function getAllUsers() { return ['202' => [], '201' => []]; }
    public function moduleHasMethod(...$args) { return false; }
}
require __DIR__.'/../var/www/html/freepbx/admin/modules/recallonbusy/Recallonbusy.class.php';
require __DIR__.'/../var/www/html/freepbx/admin/modules/nethcti3/functions.inc.php';
class TestRecallonbusy extends FreePBX\modules\Recallonbusy {
    public string $default = 'enabled';
    public function getConfig($key) { return $this->default; }
}
function check($condition, $message) {
    if (!$condition) { throw new RuntimeException($message); }
}
$core = file_get_contents($argv[1].'/functions.inc.php');
check(str_contains($core, "new ext_macro('exten-vm',"), 'core no longer calls exten-vm through the framework adapter');
check((new ext_macro('exten-vm', 'novm,201'))->output() === 'Gosub(macro-exten-vm,s,1(novm,201))', 'Recall exit context is no longer a Gosub');
$hook = new TestRecallonbusy();
foreach (['enabled', 'disabled'] as $default) {
    $hook->default = $default;
    $ext = new extensions();
    $ext->add('ext-local', '201', 'dest', new ext_noop('destination'));
    $amp_conf = ['DIVERSIONHEADER' => false, 'AMPUSER' => '', 'NOOPTRACE' => '0'];
    $start = strpos($core, "\t\$mcontext = 'macro-exten-vm';");
    $end = strpos($core, '/* macro-exten-vm  */', $start);
    eval(substr($core, $start, $end - $start));
    $hook->doDialplanHook($ext, 'asterisk', 100);
    nethcti3_configure_local_names($ext, [['202'], ['201']]);
    check(!isset($ext->_exts['ext-local'][' 202 ']), 'missing extensions must not acquire partial routes');
    $local = array_map(fn($step) => $step['cmd']->output(), $ext->_exts['ext-local'][' 201 ']);
    check(count($local) === 5 && str_contains(implode(' ', $local), 'recall-on-busy,s,1')
        && str_contains(implode(' ', $local), 'CDR(dst_cnam)'), 'existing extension lost its hooks');
    $commands = array_map(fn($step) => $step['cmd']->output(), $ext->_exts['macro-exten-vm'][' s ']);
    $voicemail = array_search('GotoIf($["${ARG1}"="novm"]?s-${DIALSTATUS},1)', $commands, true);
    check($voicemail !== false && str_ends_with($commands[$voicemail-1], '?Return())'), 'busy exit must precede the real Core voicemail branch');
    check(str_contains($commands[$voicemail-1], '${DIALSTATUS}') && str_contains($commands[$voicemail-1], '${DB(ROBconfig/${AMPUSER})}'), 'busy exit lost its eligibility checks');
    $recall = array_map(fn($step) => $step['cmd']->output(), $ext->_exts['recall-on-busy'][' s ']);
    check($recall === ['AGI(recallonbusy_set.php,${EXTTOCALL})', 'Return()'], 'recall subroutine no longer returns to its caller');
}
echo "PASS: RecallOnBusy returns from the FreePBX 17 Gosub context\n";
