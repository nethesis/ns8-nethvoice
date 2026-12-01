<?php
// Agent destinations need the ampusers wildcard grant on every FreePBX page.
require_once __DIR__.'/../../var/www/html/freepbx/admin/modules/satellite/lib/AgentDestinationGuard.php';
use NethVoice\Agents\AgentDestinationGuard as Guard;

final class SyntheticAmpUser
{
    public string $username = 'synthetic';
    public function __construct(private array $session, private array $stored, private string $mode = 'database') {}
    public function getMode(): string { return $this->mode; }
    public function checkSection(string $section): bool { return in_array('*', $this->session, true) || in_array($section, $this->session, true); }
    public function getAmpUser(string $name): array { return ['sections' => $this->stored]; }
}

// A DID-only admin saving an inbound route to an agent, as in the lab test.
$didRoute = ['display' => 'did', 'action' => 'addIncoming', 'goto0' => 'Satellite_Module',
    'Satellite_Module0' => 'voice-agent-agent_ebf16979c39bfab9,s,1'];
$plainRoute = ['display' => 'did', 'action' => 'addIncoming', 'goto0' => 'Extensions', 'Extensions0' => 'from-did-direct,201,1'];
$visualPlanNode = [['type' => 'Base', 'id' => 'voice-agent-receptionist', 'userData' => []]];

$_SESSION = [];
assert(!Guard::userMayRoute() && Guard::denied($didRoute) && !Guard::denied($plainRoute));
assert(!Guard::hidden('cli') && !Guard::hidden('apache2handler'));

$_SESSION['AMP_user'] = new SyntheticAmpUser(['did'], ['did']);
assert(Guard::denied([], $didRoute) && Guard::denied($visualPlanNode) && !Guard::denied($plainRoute));
assert(Guard::hidden('apache2handler') && !Guard::hidden('cli'));

// A revoked grant still in the session copy, and a non-database login, are denied.
$_SESSION['AMP_user'] = new SyntheticAmpUser(['*'], ['did']);
assert(Guard::denied($didRoute));
$_SESSION['AMP_user'] = new SyntheticAmpUser(['*'], ['*'], 'webserver');
assert(Guard::denied($didRoute));

$_SESSION['AMP_user'] = new SyntheticAmpUser(['*'], ['*']);
assert(!Guard::denied($didRoute) && !Guard::denied($visualPlanNode) && !Guard::hidden('apache2handler'));

// Agent names in free text are not destinations.
assert(!Guard::mentionsAgent('voice-agents preview') && !Guard::mentionsAgent('my voice-agent'));
assert(Guard::mentionsAgent(['nested' => ['voice-agent-sales,s,1']]) && Guard::mentionsAgent(['voice-agent-sales,s,1' => 'on']));
echo "Agent destinations need the wildcard grant on every page\n";
