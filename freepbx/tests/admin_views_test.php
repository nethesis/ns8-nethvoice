<?php
// Exercise the pinned admin modules with the list and form requests sent by FreePBX.
interface BMO {}
class FreePBX_Helpers {}
function load_view($file, $data) { return basename($file); }
if (!function_exists('_')) {
    function _($text) { return $text; }
}
set_error_handler(function ($severity, $message) {
    throw new ErrorException($message, 0, $severity);
}, E_WARNING);
foreach (['daynight', 'queueprio', 'queues', 'ringgroups', 'timeconditions'] as $name) {
    $class = ucfirst($name);
    require "$argv[1]/$name/$class.class.php";
    $module = (new ReflectionClass("FreePBX\\modules\\$class"))->newInstanceWithoutConstructor();
    $list = ['display' => $name];
    $form = $list + ['view' => 'form'];
    if ($name === 'ringgroups' || $name === 'timeconditions') {
        if ($module->getActionBar($list) !== [] || !isset($module->getActionBar($form)['submit'])) {
            throw new RuntimeException("Unexpected action bar for $name");
        }
    }
    if ($name !== 'ringgroups' && ($module->getRightNav($list) || !$module->getRightNav($form))) {
        throw new RuntimeException("Unexpected navigation for $name");
    }
}
echo "PASS: FreePBX admin list and form views\n";
