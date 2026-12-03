<?php
// SPDX-License-Identifier: GPL-3.0-or-later

$root = '/var/www/html/freepbx';
require_once $root . '/admin/libraries/BMO/View.class.php';
require_once $root . '/admin/libraries/BMO/Destinations.class.php';
require_once $root . '/admin/modules/satellite/functions.inc.php';

class modgettext
{
    public static function _(string $text, string $domain): string { return $text; }
    public static function push_textdomain(string $domain): void {}
    public static function pop_textdomain(): void {}
}

class FreePBX
{
    public static \FreePBX\Destinations $destinations;
    public static function Destinations(): \FreePBX\Destinations { return self::$destinations; }
}

$selected = 'voice-agent-receptionist,s,1';
$configuration = tempnam(sys_get_temp_dir(), 'agent-destinations-');
file_put_contents($configuration, "VOICE_AGENT_ENABLED=false\n");
putenv('VOICE_AGENT_SETTINGS_FILE=' . $configuration);
assert(satellite_destinations() === []);
unlink($configuration);

$freepbx = (object) [
    'Notifications' => new stdClass(),
    'Modules' => new class {
        public function getActiveModules(): array { return ['satellite' => ['name' => 'Satellite']]; }
        public function checkStatus(string $module): bool { return $module === 'satellite'; }
        public function getInfo(string $module): array { return $this->getActiveModules(); }
        public function loadFunctionsInc(string $module): void {}
    },
    'Hooks' => new class {
        public function processHooksByModule(string $module, mixed $argument = null): array { return []; }
    },
];
$freepbx->Destinations = FreePBX::$destinations = new class($freepbx, $selected) extends \FreePBX\Destinations {
    public function __construct(object $freepbx, private string $savedDestination) { parent::__construct($freepbx); }
    public function getAllInUseDestinations($destination = true): array
    {
        return ['core' => [['dest' => $this->savedDestination]]];
    }
};

$view = new \FreePBX\View($freepbx);
$saved = $view->destinationDrawSelect($selected, 0);
assert(str_contains($saved, 'Agent: receptionist'));
assert(str_contains($saved, 'value="' . $selected . '" SELECTED'));
assert(!str_contains($saved, 'Bad Dest'));
assert(!str_contains($view->destinationDrawSelect('', 1), $selected));
assert(!str_contains($view->destinationDrawSelect('', 0), $selected));
assert(str_contains($view->destinationDrawSelect('voice-agent-unknown,s,1', 2), 'Bad Dest'));
assert(str_contains($view->destinationDrawSelect('from-did-direct,299,1', 3), 'Bad Dest'));
assert(str_contains($view->destinationDrawSelect($selected, 4, ['satellite' => []]), 'Bad Dest'));
$array = $view->destinationDrawSelect($selected, 5, output_array: true);
assert($array['Saved Agent'][0]['selected'] === true);
assert($array['Saved Agent'][0]['destination'] === $selected);
assert($freepbx->Destinations->getAll() === []);
echo "Preview-off Agent destination stays selected only in its native field\n";

define('BASEPATH', $root . '/admin');
require_once BASEPATH . '/helpers/Table.php';
require_once BASEPATH . '/helpers/form_helper.php';
function drawselects(string $destination, string|int $index, array|bool $restrictModules, bool $table): string
{
    return $GLOBALS['view']->destinationDrawSelect($destination, $index, $restrictModules, $table);
}

$headers = [['Digits', 'Destination', 'Return', 'Delete']];
$entries = [['selection' => '1', 'dest' => $selected, 'ivr_ret' => false]];
$restrict_mods = false;
ob_start();
require BASEPATH . '/modules/ivr/views/entries.php';
$ivr = ob_get_clean();
assert(preg_match('/<template id="ivr_new_destination">(.*?)<\/template>/s', $ivr, $template) === 1);
assert(str_contains($ivr, 'Agent: receptionist'));
assert(str_contains($template[1], 'name="gotoDESTID"'));
assert(str_contains($template[1], 'name="entries[goto][]"'));
assert(!str_contains($template[1], $selected));
assert(!str_contains($template[1], 'Saved Agent'));
echo "New IVR option template contains only fresh destinations\n";
