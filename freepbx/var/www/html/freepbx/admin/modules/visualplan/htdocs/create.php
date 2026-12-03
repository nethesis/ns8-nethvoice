<?php

if (!@include_once(getenv('FREEPBX_CONF') ? getenv('FREEPBX_CONF') : '/etc/freepbx.conf')) {
    include_once('/etc/asterisk/freepbx.conf');
}

/*check auth*/
session_start();
if (!isset($_SESSION['AMP_user']) || !$_SESSION['AMP_user']->checkSection('visualplan')) {
    exit(1);
}

// bypass freepbx authentication
define('FREEPBX_IS_AUTH', 1);

// Include all installed modules class
if ($handle = opendir(__DIR__. '/../..')) {
    while (false !== ($entry = readdir($handle))) {
        if ($entry != "." && $entry != "..") {
            $moduleClass = __DIR__. '/../../'. $entry. '/'. ucfirst($entry). '.class.php';
            $funcFile = __DIR__. '/../../'. $entry. '/functions.inc.php';

            // include main module class
            if (is_file($moduleClass)) {
                include_once($moduleClass);
            }

            // include functions.inc.php (deprecated but neeeded for some modules)
            if (is_file($funcFile)) {
                include_once($funcFile);
            }
        }
    }
    closedir($handle);
}

$json = file_get_contents("php://input");
$jsonArray = json_decode($json, true);

// Any agent reference, including a raw voice-agent node, needs the wildcard grant.
require_once dirname(__DIR__, 2) . '/satellite/lib/AgentDestinationGuard.php';
\NethVoice\Agents\AgentDestinationGuard::check(is_array($jsonArray) ? $jsonArray : []);

$widgetArray = array_filter(
    $jsonArray,
    function ($w) {
        return $w['type'] == "Base";
    }
);

// A placeholder lacks the data needed to safely recreate or update PBX settings.
foreach ($widgetArray as $widget) {
    if (!empty($widget['userData']['visualplanError'])) {
        http_response_code(422);
        header('Content-Type: application/json');
        echo json_encode(['error' => 'visualplan_error_blocks']);
        exit;
    }
}

$connectionArray = array_filter(
    $jsonArray,
    function ($w) {
        return $w['type'] == "MyConnection";
    }
);

// Validate all agent references before any route or PBX write.
require_once dirname(__DIR__, 4) . '/rest/lib/agents/VisualPlan.php';
require_once dirname(__DIR__, 4) . '/rest/lib/agents/Service.php';
$previewEnabled=\NethVoice\Agents\Preview::enabled();
try {
    $hasAgent=false;
    foreach ($widgetArray as $widget) $hasAgent=$hasAgent || str_starts_with($widget['id']??'', 'satellite-agent-destination%');
    foreach ($connectionArray as $connection) foreach (['source','target'] as $end) $hasAgent=$hasAgent || str_starts_with($connection[$end]['node']??'', 'satellite-agent-destination%');
    if ($hasAgent) {
        $user = $_SESSION['AMP_user'];
        if ($user->getMode() !== 'database' || !$user->checkSection('*')) throw new RuntimeException('forbidden', 403);
        if ($_SERVER['REQUEST_METHOD'] !== 'POST' || empty($_SESSION['visualplan_agent_csrf']) ||
            !hash_equals($_SESSION['visualplan_agent_csrf'], $_SERVER['HTTP_X_VISUALPLAN_AGENT_CSRF'] ?? '')) throw new RuntimeException('forbidden', 403);
        // Fallback changes can publish a revision, so verify the current ampusers grant.
        $sections = $user->getAmpUser($user->username)['sections'] ?? [];
        if (!in_array('*', $sections, true)) throw new RuntimeException('forbidden', 403);
        if ($previewEnabled) {
            foreach ($widgetArray as $widget) {
                if (!str_starts_with($widget['id']??'','satellite-agent-destination%')) continue;
                $agent=(new \NethVoice\Agents\Service(FreePBX::Database()))->get($widget['userData']['agent_id']??'');
                if (!is_int($widget['userData']['revision']??null) || $widget['userData']['revision']!==$agent['revision']) throw new RuntimeException('revision_conflict',409);
            }
            \NethVoice\Agents\VisualPlan::validateGraph($widgetArray,$connectionArray, function($id) {
                foreach (FreePBX::Satellite()->agentDestinations() as $agent) if ($agent['agent_id'] === $id) return $agent;
                throw new RuntimeException('agent_not_found', 404);
            });
        }
    }
} catch (Throwable $error) {
    http_response_code(in_array($error->getCode(), [403,404,409,422], true) ? $error->getCode() : 422);
    header('Content-Type: application/json');
    $reason = $error->getMessage();
    $code = $error->getCode() === 409 ? 'agent_revision_conflict' : 'agent_reference_unavailable';
    echo json_encode(['error' => in_array($reason, ['agent_preview_disabled','agent_not_found','agent_not_ready','fallback_cycle','forbidden'], true) ? $reason : $code]);
    exit;
}

$currentCreated = array();
$currentVisited = array();
$returnedIdArray = array();

try {
    if (!$previewEnabled) {
        $preserveCanvas=static function() use ($widgetArray,$connectionArray) {
            \NethVoice\Agents\VisualPlan::validatePreviewOff($widgetArray,$connectionArray);
            nethvplan_extraction($widgetArray,$connectionArray,false);
        };
        if ($hasAgent) {
            (new \NethVoice\Agents\Service(FreePBX::Database()))->saveVisualPlan([],$preserveCanvas);
        } else {
            $preserveCanvas();
        }
    } elseif ($hasAgent) {
        $revisions=[];
        foreach ($widgetArray as $widget) {
            if (str_starts_with($widget['id']??'','satellite-agent-destination%')) {
                $revisions[$widget['userData']['agent_id']]=$widget['userData']['revision'];
            }
        }
        (new \NethVoice\Agents\Service(FreePBX::Database()))->saveVisualPlan($revisions,
            fn()=>nethvplan_extraction($widgetArray,$connectionArray));
    } else {
        nethvplan_extraction($widgetArray,$connectionArray);
    }
} catch (Throwable $error) {
    http_response_code(in_array($error->getCode(),[403,404,409,422],true)?$error->getCode():503);
    header('Content-Type: application/json');
    $reason = $error->getMessage();
    $code = $error->getCode() === 409 ? 'agent_revision_conflict' : 'agent_fallback_unavailable';
    if ($hasAgent && in_array($reason, ['fallback_cycle','destination_unavailable','agent_not_ready'], true)) $code = $reason;
    echo json_encode(['error' => $reason === 'agent_preview_disabled' ? $reason : ($hasAgent ? $code : 'visualplan_save_failed')]);
    exit;
}

function nethvplan_extraction($dataArray, $connectionArray, bool $writeAgentFallbacks = true)
{
    foreach ($dataArray as $key => $value) {
        // get type of widget
        $explodeId = explode("%", $value['id']);
        $wType = $explodeId[0];
    
        // create object
        nethvplan_switchCreate($wType, $value, $connectionArray);
    }
    $changes=[];
    foreach ($dataArray as $widget) {
        if (!$writeAgentFallbacks) break;
        if (!str_starts_with($widget['id']??'','satellite-agent-destination%')) continue;
        $id=$widget['userData']['agent_id'];
        $targets=nethvplan_getDestination($widget,$connectionArray);
        $target=$targets['output_agent_fallback%'.$id]??'app-blackhole,hangup,1';
        if ($target==='app-blackhole,hangup,1') $target='hangup';
        elseif (preg_match('/^from-did-direct,([0-9]{1,20}),1$/D',$target,$m)) $target='extension:'.$m[1];
        else $target='native:'.$target;
        $changes[$id]=['expected_revision'=>$widget['userData']['revision'],'destination_id'=>$target];
    }
    if ($changes) {
        require_once dirname(__DIR__,4).'/rest/lib/agents/Service.php';
        (new \NethVoice\Agents\Service(FreePBX::Database()))->setFallbacks($changes,$_SESSION['AMP_user']->username??'visualplan-admin');
    }
    system('/var/www/html/freepbx/rest/lib/retrieveHelper.sh > /dev/null &');
}

$returnedIdArray = array("success" => $returnedIdArray);
print_r(/*json_pretty(*/json_encode($returnedIdArray, true));

function nethvplan_randomPassword()
{
    $length = 18;
    $chars = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890";
    $maxlength = strlen($chars);
    $plength = 0;
    $password = '';
    while ($plength < $length) {
        $char=substr($chars, mt_rand(0, $maxlength - 1), 1);
        $password .= $char;
        $plength++;
    }
    return $password;
}

function nethvplan_switchCreate($wType, $value, $connectionArray)
{
    $idReturn = "";
    global $currentCreated;
    global $returnedIdArray;

    switch ($wType) {
        case "incoming":
            $partsNum = explode("(", $value['entities'][0]['text']);
            $extensionParts = explode("/", $partsNum[0]);
            $extension = trim($extensionParts[0]);
            $cidnum = trim($extensionParts[1]);
            $descriptionParts = explode(")", $partsNum[1]);
            $description = trim($descriptionParts[0]);
            $destinations = nethvplan_getDestination($value, $connectionArray);
            $destination = trim($destinations["output_".$value['entities'][0]['id']] ?? "");
            $exists = core_did_get($extension, $cidnum);
            $did = $extension."/".$cidnum;

            if ($exists) {
                core_did_del($extension, $cidnum);
                core_did_add(array(
                    "extension" => $extension,
                    "cidnum" => $cidnum,
                    "alertinfo" => $exists["alertinfo"],
                    "description" => $description,
                    "destination" => $destination,
                    "mohclass" => $exists["mohclass"],
                    "rvolume" => $exists["rvolume"],
                    "privacyman" => $exists["privacyman"],
                    "pmmaxretries" => $exists["pmmaxretries"],
                    "pmminlength" => $exists["pmminlength"],
                    "ringing" => $exists["ringing"],
                    "fanswer" => $exists["fanswer"],
                    "reversal" => $exists["reversal"],
                    "grppre" => $exists["grppre"],
                    "delay_answer" => $exists["delay_answer"],
                    "pricid" => $exists["pricid"],
                    "indication_zone" => $exists["indication_zone"]
                ), $destination);
            } else {
                core_did_add(array(
                    "extension" => $extension,
                    "cidnum" => $cidnum,
                    "alertinfo" => "<http://www.notused.com>\;info=ring2",
                    "description" => $description,
                    "destination" => $destination,
                    "mohclass" => "default",
                    "ringing" => "CHECKED",
                    "fanswer" => "CHECKED"
                ), $destination);
            }
        break;

        // from-did-direct = extension
        case 'satellite-agent-destination':
            return explode('%', $value['id'])[1];
        break;

        case "from-did-direct":
            $parts = explode("(", $value['entities'][0]['text']);
            $name = trim($parts[0]);
            $extParts = explode(")", $parts[1]);
            $extension = trim($extParts[0]);

            $exists = core_users_get($extension);
            if (empty($exists)) {
                core_users_add(array(
                    "extension" => $extension,
                    "name" => $name,
                    "password" => nethvplan_randomPassword()
                ));
                $_REQUEST['secret'] = nethvplan_randomPassword();
                core_devices_add(
                    $extension,
                    "sip",
                    "",
                    "fixed",
                    $extension,
                    $name,
                    ""
                );
            } else {
                $exists["dialopts"] = isset($exists["dialopts"]) ? $exists["dialopts"] : false;
                if ($exists["dialopts"] === false) {
                    unset($exists["dialopts"]);
                }
                core_users_edit($extension, $exists);
            }
        break;

        // ext-local = voice mail
        case "ext-local":
            $parts = explode("-", $value['entities'][0]['text']);
            $parts = explode("(", $parts[0]);
            $name = trim($parts[0]);
            $extParts = explode(")", $parts[1]);
            $extension = trim($extParts[0]);

            $exists = voicemail_mailbox_get($extension);
            if (empty($exists)) {
                $user = FreePBX::create()->Userman->getUserByDefaultExtension($extension);
                $tech = 'pjsip';
                $data = array();
                $data['name'] = $name;
                $data['vmpwd'] = rand(0, 9).rand(0, 9).rand(0, 9).rand(0, 9);
                $data['email'] = $user['email'];
                $data['vm'] = 'yes';
                FreePBX::create()->Voicemail->processQuickCreate($tech, $extension, $data);
            }
        break;

        // ext-meetme = conference
        case "ext-meetme":
            $name = $value['userData']['name'];
            $extension = $value['userData']['extension'];

            $exists = conferences_get($extension);
            if (empty($exists)) {
                FreePBX::Conferences()->addConference($extension, $name,'','','');
            } else {
                conferences_del($extension);
                FreePBX::Conferences()->addConference($extension, $name, $exists['userpin'], $exists['adminpin'], $exists['options'], $exists['joinmsg_id'], $exists['music'], $exists['users'], $exists['language'], $exists['timeout']);
            }
        break;

        // ext-group = groups
        case "ext-group":
            $name = $value['userData']['name'];
            $extension = $value['userData']['extension'];
            $list = preg_replace('/\s+/', '-', $value['userData']['list']);
            $strategy = $value['userData']['strategy'];
            $grpTime = (int)$value['userData']['ringtime'];
            $destinations = nethvplan_getDestination($value, $connectionArray, $currentCreated, $wType);
            $destination = trim($destinations["output_".$value['entities'][5]['id']] ?? "");
            $exists = ringgroups_get($extension);

            if (count($exists) <= 5) {
                ringgroups_add(
                    $extension,
                    $strategy,
                    $grpTime,
                    $list,
                    $destination,
                    $name,
                    '',
                    '',
                    '',
                    '',
                    '',
                    '',
                    'Ring',
                    '',
                    '',
                    '',
                    '',
                    'CHECKED', // enable Enable Call Pickup
                    'dontcare',
                    'no',
                    'yes', // enable Mark Answered Elsewhere
                    ''
                );
            } else {
                ringgroups_del($extension);
                ringgroups_add(
                    $extension,
                    $strategy,
                    $grpTime,
                    $list,
                    $destination,
                    $name,
                    $exists['grppre'],
                    $exists['annmsg_id'],
                    $exists['alertinfo'],
                    $exists['needsconf'],
                    $exists['remotealert_id'],
                    $exists['toolate_id'],
                    $exists['ringing'],
                    $exists['cwignore'],
                    $exists['cfignore'],
                    $exists['changecid'],
                    $exists['fixedcid'],
                    $exists['cpickup'],
                    $exists['recording'],
                    $exists['progress'],
                    $exists['elsewhere'],
                    $exists['rvolume']
                );
            }
        break;

        // ext-queues = queues
        case "ext-queues":
            $name = $value['userData']['name'];
            $extension = $value['userData']['extension'];
            $listStaticArr = explode("\n", $value['userData']['staticExt']);
            $listStatic = [];
            if (count($listStaticArr) > 0 && $listStaticArr[0] !== "") {
                foreach ($listStaticArr as $k => $v) {
                    $tmp = explode(",", $v);
                    if (!isset($tmp[1])) {
                        $tmp[1] = "0";
                    }
                    $listStatic[$k] = "Local/".$tmp[0]."@from-queue/n,".$tmp[1];
                }
            }
            $listDynamic = explode("\n", $value['userData']['dynamicExt']);
            $strategy = $value['userData']['strategy'];
            $timeout = $value['userData']['timeout'];
            $maxwait = $value['userData']['maxwait'];

            $destinations = nethvplan_getDestination($value, $connectionArray, $currentCreated, $wType);
            $destination = trim($destinations["output_".$value['entities'][8]['id']] ?? "");
            $exists = queues_get($extension);
            if (empty($exists)) {
                $_REQUEST['maxlen'] = "0";
                $_REQUEST['joinempty'] = "yes";
                $_REQUEST['leavewhenempty'] = "no";
                $_REQUEST['strategy'] = $strategy;
                $_REQUEST['timeout'] = $timeout;
                $_REQUEST['wrapuptime'] = "0";
                $_REQUEST['announcefreq'] = "0";
                $_REQUEST['min-announce'] = "15";
                $_REQUEST['announceholdtime'] = "no";
                $_REQUEST['announceposition'] = "no";
                $_REQUEST['answered_elsewhere'] = "1";
                $_REQUEST['recording'] = "dontcare";
                queues_add(
                    $extension,
                    $name,
                    "",             //password
                    "",             //prefix
                    $destination,   //goto
                    "",             //agentannounce_id
                    $listStatic,    //members
                    "",             //joinannounce_id
                    $maxwait,       //maxwait
                    "",             //alertinfo
                    "1",            //cwignore - skip busy agents
                    "",             //qregex
                    "0",            //queuewait
                    "0",            //use_queue_context
                    $listDynamic,   //dynmembers
                    "no",           //dynmemberonly
                    "0",            //togglehint
                    "0",            //qnoanswer
                    "0",            //callconfirm
                    "",             //callconfirm_id
                    "",             //monitor_type
                    "0",            //monitor_heard
                    "0",            //monitor_spoken
                    "1",            //mark calls answered elsewhere
                    "dontcare",     //recording
                    "",             //rvolume
                    ""              //rvol_mode
                );
                    
            } else {
                $queueDefaults = array(
                    'maxlen' => '0',
                    'joinempty' => 'yes',
                    'leavewhenempty' => 'no',
                    'autopause' => 'no',
                    'retry' => '5',
                    'wrapuptime' => '0',
                    'announce-frequency' => '0',
                    'announce-holdtime' => 'no',
                    'announce-position' => 'no',
                    'queue-youarenext' => 'silence/1',
                    'queue-thereare' => 'silence/1',
                    'queue-callswaiting' => 'silence/1',
                    'queue-thankyou' => '',
                    'periodic-announce-frequency' => '0',
                    'monitor-format' => '',
                    'monitor-join' => 'yes',
                    'eventwhencalled' => '',
                    'eventmemberstatus' => 'no',
                    'music' => 'inherit',
                    'weight' => '0',
                    'autofill' => 'no',
                    'ringinuse' => 'yes',
                    'reportholdtime' => 'no',
                    'servicelevel' => '60',
                    'memberdelay' => '0',
                    'timeoutrestart' => 'no',
                    'recording' => 'dontcare',
                    'rvolume' => '',
                    'rvol_mode' => '',
                    'rtone' => '0',
                    'skip_joinannounce' => '',
                    'answered_elsewhere' => '0',
                    'timeoutpriority' => 'app',
                    'autopausebusy' => 'no',
                    'autopauseunavail' => 'no',
                    'autopausedelay' => '0',
                    'penaltymemberslimit' => '0',
                    'announcemenu' => 'none',
                    'min-announce-frequency' => '15',
                    'lazymembers' => '',
                    'password' => '',
                    'prefix' => '',
                    'agentannounce_id' => '',
                    'joinannounce_id' => '',
                    'alertinfo' => '',
                    'cwignore' => '1',
                    'qregex' => '',
                    'queuewait' => '0',
                    'use_queue_context' => '0',
                    'dynmemberonly' => 'no',
                    'togglehint' => '0',
                    'qnoanswer' => '0',
                    'callconfirm' => '0',
                    'callconfirm_id' => '',
                    'monitor_type' => '',
                    'monitor_heard' => '0',
                    'monitor_spoken' => '0'
                );
                $exists = array_merge($queueDefaults, $exists);
                queues_del($extension);
                $_REQUEST['maxlen'] = $exists['maxlen'];
                $_REQUEST['joinempty'] = $exists['joinempty'];
                $_REQUEST['leavewhenempty'] = $exists['leavewhenempty'];
                $_REQUEST['strategy'] = $strategy;
                $_REQUEST['timeout'] = $timeout;
                $_REQUEST['autopause'] = $exists['autopause'];
                $_REQUEST['retry'] = $exists['retry'];
                $_REQUEST['wrapuptime'] = $exists['wrapuptime'];
                $_REQUEST['announcefreq'] = $exists['announce-frequency'];
                $_REQUEST['announceholdtime'] = $exists['announce-holdtime'];
                $_REQUEST['announceposition'] = $exists['announce-position'];
                $_REQUEST['queue-youarenext'] = $exists['queue-youarenext'];
                $_REQUEST['queue-thereare'] = $exists['queue-thereare'];
                $_REQUEST['queue-callswaiting'] = $exists['queue-callswaiting'];
                $_REQUEST['queue-thankyou'] = $exists['queue-thankyou'];
                $_REQUEST['pannouncefreq'] = $exists['periodic-announce-frequency'];
                $_REQUEST['monitor-format'] = $exists['monitor-format'];
                $_REQUEST['monitor-join'] = $exists['monitor-join'];
                $_REQUEST['eventwhencalled'] = $exists['eventwhencalled'];
                $_REQUEST['eventmemberstatus'] = $exists['eventmemberstatus'];
                $_REQUEST['music'] = isset($exists['music']) ? $exists['music'] : 'inherit';
                $_REQUEST['weight'] = $exists['weight'];
                $_REQUEST['autofill'] = ($exists['autofill']==='yes')?$exists['autofill']:'';
                $_REQUEST['ringinuse'] = $exists['ringinuse'];
                $_REQUEST['reportholdtime'] = $exists['reportholdtime'];
                $_REQUEST['servicelevel'] = $exists['servicelevel'];
                $_REQUEST['memberdelay'] = $exists['memberdelay'];
                $_REQUEST['timeoutrestart'] = $exists['timeoutrestart'];
                $_REQUEST['recording'] = $exists['recording'];
                $_REQUEST['rvolume'] = $exists['rvolume'];
                $_REQUEST['rvol_mode'] = $exists['rvol_mode'];
                $_REQUEST['rtone'] = $exists['rtone'];
                $_REQUEST['skip_joinannounce'] = $exists['skip_joinannounce'];
                $_REQUEST['answered_elsewhere'] = $exists['answered_elsewhere'];
                $_REQUEST['timeoutpriority'] = $exists['timeoutpriority'];
                $_REQUEST['autopausebusy'] = $exists['autopausebusy'];
                $_REQUEST['autopauseunavail'] = $exists['autopauseunavail'];
                $_REQUEST['autopausedelay'] = $exists['autopausedelay'];
                $_REQUEST['penaltymemberslimit'] = $exists['penaltymemberslimit'];
                $_REQUEST['announcemenu'] = $exists['announcemenu'];
                $_REQUEST['min-announce'] = $exists['min-announce-frequency'];
                $_REQUEST['cron_schedule'] = (isset($exists['cron_schedule'])) ? $exists['cron_schedule'] : '';
                $_REQUEST['cron_random'] = (isset($exists['cron_random'])) ? $exists['cron_random'] : '';
                $_REQUEST['cron_month'] = (isset($exists['cron_month'])) ? $exists['cron_month'] : '';
                $_REQUEST['cron_minute'] = (isset($exists['cron_minute'])) ? $exists['cron_minute'] : '';
                $_REQUEST['cron_hour'] = (isset($exists['cron_hour'])) ? $exists['cron_hour'] : '';
                $_REQUEST['cron_dow'] = (isset($exists['cron_dow'])) ? $exists['cron_dow'] : '';
                $_REQUEST['cron_dom'] = (isset($exists['cron_dom'])) ? $exists['cron_dom'] : '';

                queues_add(
                    $extension,
                    $name,
                    $exists['password'],
                    $exists['prefix'],
                    $destination,
                    $exists['agentannounce_id'],
                    $listStatic,
                    $exists['joinannounce_id'],
                    $maxwait,
                    $exists['alertinfo'],
                    $exists['cwignore'],
                    $exists['qregex'],
                    $exists['queuewait'],
                    $exists['use_queue_context'],
                    $listDynamic,
                    $exists['dynmemberonly'],
                    $exists['togglehint'],
                    $exists['qnoanswer'],
                    $exists['callconfirm'],
                    $exists['callconfirm_id'],
                    $exists['monitor_type'],
                    $exists['monitor_heard'],
                    $exists['monitor_spoken'],
                    $exists['answered_elsewhere'],
                    $exists['recording'],
                    $exists['rvolume'],
                    $exists['rvol_mode']
                );
                // queues_add() does not persist Queue Options fields. Restore
                // this option only after it has replaced the queue's rows.
                \FreePBX::Queueoptions()->setLazyMembers($extension, $exists['lazymembers'] === 'yes');
            }
        break;

        case "app-announcement":
            $id = $value['userData']['id'] ?? "";
            $name = $value['userData']['description'];
            $rec_id = $value['userData']['announcement'];

            if (!array_key_exists($value['id'], $currentCreated)) {
                if (empty($id)) {
                    $idAnn = announcement_add($name, $rec_id, "", "", 0, 0, "");
                    $idReturn = $idAnn;
                    $currentCreated[$value['id']] = $idReturn;
                    $destinations = nethvplan_getDestination($value, $connectionArray);
                    $destination = trim($destinations["output_".$value['entities'][2]['id']] ?? "");
                    announcement_edit($idReturn, $name, $rec_id, "", $destination, 0, 0, "");
                } else {
                    $currentCreated[$value['id']] = $id;
                    $destinations = nethvplan_getDestination($value, $connectionArray);
                    $destination = trim($destinations["output_".$value['entities'][2]['id']] ?? "");
                    $exists = announcement_get($id);
                    announcement_edit($id, $name, $rec_id, $exists['allow_skip'], $destination, $exists['return_ivr'], $exists['noanswer'], $exists['repeat_msg']);
                    $idReturn = $id;
                }
            }
        break;

        case "ivr":
            $id = $value['userData']['id'] ?? "";
            $name = $value['userData']['name'];
            $description = $value['userData']['description'];
            $announcement = $value['userData']['announcement'];
            $invDest = "";
            $timeDest = "";
            $ext = array();
            $goto = array();

            if (!array_key_exists($value['id'], $currentCreated)) {
                if (empty($id)) {
                    $idIVR = ivr_save_details(array(
                        "id" => "",
                        "name" => $name,
                        "description" => $description,
                        "announcement" => $announcement,
                        "directdial" => "ext-local",
                        "invalid_loops" => 0,
                        "invalid_retry_recording" => "default",
                        "invalid_destination" => $invDest,
                        "invalid_recording" => "",
                        "retvm" => "",
                        "timeout_time" => 10,
                        "timeout_recording" => "default",
                        "timeout_retry_recording" => "default",
                        "timeout_destination" => $timeDest,
                        "timeout_loops" => 0,
                        "timeout_append_announce" => 0,
                        "invalid_append_announce" => 0,
                        "timeout_ivr_ret" => 0,
                        "invalid_ivr_ret" => 0,
                        "alertinfo" => "",
                        "rvolume" => ""
                    ));
                    $idReturn = $idIVR;
                    $currentCreated[$value['id']] = $idIVR;
                    $destinations = nethvplan_getDestination($value, $connectionArray, $currentCreated, $wType);
                    $invDest = trim($destinations["output_".$value['entities'][2]['id']] ?? "");
                    $timeDest = trim($destinations["output_".$value['entities'][3]['id']] ?? "");
                    $idIVR = ivr_save_details(array(
                        "id" => $idIVR,
                        "name" => $name,
                        "description" => $description,
                        "announcement" => $announcement,
                        "directdial" => "ext-local",
                        "invalid_loops" => 0,
                        "invalid_retry_recording" => "default",
                        "invalid_destination" => $invDest,
                        "invalid_recording" => "",
                        "retvm" => "",
                        "timeout_time" => 10,
                        "timeout_recording" => "default",
                        "timeout_retry_recording" => "default",
                        "timeout_destination" => $timeDest,
                        "timeout_loops" => 0,
                        "timeout_append_announce" => 0,
                        "invalid_append_announce" => 0,
                        "timeout_ivr_ret" => 0,
                        "invalid_ivr_ret" => 0,
                        "alertinfo" => "",
                        "rvolume" => ""
                    ));
                } else {
                    $currentCreated[$value['id']] = $id;
                    $destinations = nethvplan_getDestination($value, $connectionArray, $currentCreated, $wType);
                    $invDest = trim($destinations["output_".$value['entities'][2]['id']] ?? "");
                    $timeDest = trim($destinations["output_".$value['entities'][3]['id']] ?? "");
                    $exists = ivr_get_details($id);
                    $idIVR = ivr_save_details(array(
                        "id" => $id,
                        "name" => $name,
                        "description" => $description,
                        "announcement" => $announcement,
                        "directdial" => $exists['directdial'],
                        "invalid_loops" => $exists['invalid_loops'],
                        "invalid_retry_recording" => $exists['invalid_retry_recording'],
                        "invalid_destination" => $invDest,
                        "invalid_recording" => $exists['invalid_recording'],
                        "retvm" => $exists['retvm'],
                        "timeout_time" => $exists['timeout_time'],
                        "timeout_recording" => $exists['timeout_recording'],
                        "timeout_retry_recording" => $exists['timeout_retry_recording'],
                        "timeout_destination" => $timeDest,
                        "timeout_loops" => $exists['timeout_loops'],
                        "timeout_append_announce" => $exists['timeout_append_announce'],
                        "invalid_append_announce" => $exists['invalid_append_announce'],
                        "timeout_ivr_ret" => $exists['timeout_ivr_ret'],
                        "invalid_ivr_ret" => $exists['invalid_ivr_ret'],
                        "alertinfo" => $exists['alertinfo'],
                        "rvolume" => $exists['rvolume']
                    ));
                    $idReturn = $idIVR;
                }
                $ivrArray = array();
                $ivrArray['ivr_ret'] = array();
                foreach ($value['entities'] as $k => $v) {
                    if ($k < 4) {
                        continue;
                    }
                    $ext[] = $v['text'];
                    $goto[] = trim($destinations["output_".$v['id']] ?? "");
                }
                $ivrArray['ext'] = $ext;
                $ivrArray['goto'] = $goto;
                ivr_save_entries($idIVR, $ivrArray);
            }
        break;

        case "cqr":
            $id = $value['userData']['id'] ?? "";
            $name = $value['userData']['name'];
            $description = $value['userData']['description'];
            $announcement = $value['userData']['announcement'];
            $defDest = "";
            $pos = array();
            $cond = array();
            $goto = array();

            if (empty($id)) {
                $existingCqrs = nethcqr_get_details();
                if (is_array($existingCqrs)) {
                    foreach ($existingCqrs as $existingCqr) {
                        if (($existingCqr['name'] ?? null) === $name) {
                            $id = $existingCqr['id_cqr'] ?? "";
                            break;
                        }
                    }
                }
            }

            if (!array_key_exists($value['id'], $currentCreated)) {
                if (empty($id)) {
                    $idCQR = nethcqr_save_details(array(
                        "id_cqr" => "",
                        "name" => $name,
                        "description" => $description,
                        "announcement" => $announcement,
                        "use_code" => "on",
                        "use_workphone" => "on",
                        "manual_code" => "on",
                        "cod_cli_announcement" => "",
                        "err_announcement" => "",
                        "code_length" => 5,
                        "code_retries" => 3,
                        "default_destination" => $defDest,
                        "db_type" => "mysql",
                        "db_url" => "localhost",
                        "db_name" => "",
                        "db_user" => "",
                        "db_pass" => "",
                        "query" => "",
                        "cc_db_type" => "mysql",
                        "cc_db_url" => "localhost",
                        "cc_db_name" => "",
                        "cc_db_user" => "",
                        "cc_db_pass" => "",
                        "cc_query" => "",
                        "ccc_query" => ""
                    ));
                    $idReturn = $idCQR;
                    $currentCreated[$value['id']] = $idCQR;
                    $destinations = nethvplan_getDestination($value, $connectionArray, $currentCreated, $wType);
                    $defDest = trim($destinations["output_".$value['entities'][2]['id']] ?? "");
                    $idCQR = nethcqr_save_details(array(
                        "id_cqr" => $idReturn,
                        "name" => $name,
                        "description" => $description,
                        "announcement" => $announcement,
                        "use_code" => "on",
                        "use_workphone" => "on",
                        "manual_code" => "on",
                        "cod_cli_announcement" => "",
                        "err_announcement" => "",
                        "code_length" => 5,
                        "code_retries" => 3,
                        "default_destination" => $defDest,
                        "db_type" => "mysql",
                        "db_url" => "localhost",
                        "db_name" => "",
                        "db_user" => "",
                        "db_pass" => "",
                        "query" => "",
                        "cc_db_type" => "mysql",
                        "cc_db_url" => "localhost",
                        "cc_db_name" => "",
                        "cc_db_user" => "",
                        "cc_db_pass" => "",
                        "cc_query" => "",
                        "ccc_query" => ""
                    ));
                } else {
                    $exists = nethcqr_get_details($id);
                    if ($exists[0]["use_code"]==1) {
                        $exists[0]["use_code"] = 'on';
                    }
                    if ($exists[0]["use_workphone"]==1) {
                        $exists[0]["use_workphone"] = 'on';
                    }
                    if ($exists[0]["manual_code"]==1) {
                        $exists[0]["manual_code"] = 'on';
                    }
                    $idCQR = nethcqr_save_details(array(
                        "id_cqr" => $id,
                        "name" => $name,
                        "description" => $description,
                        "announcement" => $announcement,
                        "use_code" => $exists[0]['use_code'],
                        "use_workphone" => $exists[0]['use_workphone'],
                        "manual_code" => $exists[0]['manual_code'],
                        "cod_cli_announcement" => $exists[0]['cod_cli_announcement'],
                        "err_announcement" => $exists[0]['err_announcement'],
                        "code_length" => $exists[0]['code_length'],
                        "code_retries" => $exists[0]['code_retries'],
                        "default_destination" => $defDest,
                        "db_type" => $exists[0]['db_type'],
                        "db_url" => $exists[0]['db_url'],
                        "db_name" => $exists[0]['db_name'],
                        "db_user" => $exists[0]['db_user'],
                        "db_pass" => $exists[0]['db_pass'],
                        "query" => $exists[0]['query'],
                        "cc_db_type" => $exists[0]['cc_db_type'],
                        "cc_db_url" => $exists[0]['cc_db_url'],
                        "cc_db_name" => $exists[0]['cc_db_name'],
                        "cc_db_user" => $exists[0]['cc_db_user'],
                        "cc_db_pass" => $exists[0]['cc_db_pass'],
                        "cc_query" => $exists[0]['cc_query'],
                        "ccc_query" => $exists[0]['ccc_query']
                    ));
                    $currentCreated[$value['id']] = $idCQR;
                    $destinations = nethvplan_getDestination($value, $connectionArray, $currentCreated, $wType);
                    $defDest = trim($destinations["output_".$value['entities'][2]['id']] ?? "");
                    $idCQR = nethcqr_save_details(array(
                        "id_cqr" => $idCQR,
                        "name" => $name,
                        "description" => $description,
                        "announcement" => $announcement,
                        "use_code" => $exists[0]['use_code'],
                        "use_workphone" => $exists[0]['use_workphone'],
                        "manual_code" => $exists[0]['manual_code'],
                        "cod_cli_announcement" => $exists[0]['cod_cli_announcement'],
                        "err_announcement" => $exists[0]['err_announcement'],
                        "code_length" => $exists[0]['code_length'],
                        "code_retries" => $exists[0]['code_retries'],
                        "default_destination" => $defDest,
                        "db_type" => $exists[0]['db_type'],
                        "db_url" => $exists[0]['db_url'],
                        "db_name" => $exists[0]['db_name'],
                        "db_user" => $exists[0]['db_user'],
                        "db_pass" => $exists[0]['db_pass'],
                        "query" => $exists[0]['query'],
                        "cc_db_type" => $exists[0]['cc_db_type'],
                        "cc_db_url" => $exists[0]['cc_db_url'],
                        "cc_db_name" => $exists[0]['cc_db_name'],
                        "cc_db_user" => $exists[0]['cc_db_user'],
                        "cc_db_pass" => $exists[0]['cc_db_pass'],
                        "cc_query" => $exists[0]['cc_query'],
                        "ccc_query" => $exists[0]['ccc_query']
                    ));
                    $idReturn = $idCQR;
                }
                $cqrArray = array();
                $savedEntries = !\NethVoice\Agents\Preview::enabled() && $id ? nethcqr_get_entries($id) : [];
                foreach (\NethVoice\Agents\VisualPlan::cqrOptionPositions($value['entities'], $savedEntries ?: []) as $index => $position) {
                    $v=$value['entities'][$index];
                    $pos[] = $position;
                    $cond[] = $v['text'];
                    $goto[] = trim($destinations["output_".$v['id']] ?? "");
                }
                $cqrArray['position'] = $pos;
                $cqrArray['condition'] = $cond;
                $cqrArray['goto'] = $goto;
                nethcqr_save_entries($idCQR, $cqrArray);
            }
        break;

        case "timeconditions":
            $id = $value['userData']['id'] ?? "";
            $name = $value['userData']['name'];
            $time = $value['userData']['time'];
            if (!array_key_exists($value['id'], $currentCreated)) {
                if (empty($id)) {
                    $idTime = timeconditions_add(array(
                        "displayname" => $name,
                        "time" => $time,
                        "timezone" => "",
                        "goto1" => "truegoto",
                        "goto0" => "falsegoto",
                        "invert_hint" => "",
                        "fcc_password" => "",
                        "deptname" => "",
                        "generate_hint" => "",
                        "mode" => "time-group",
                        "calendar_id" => "",
                        "calendar_group_id" => ""
                    ));
                    $idReturn = $idTime;
                    $currentCreated[$value['id']] = $idReturn;
                    $destinations = nethvplan_getDestination($value, $connectionArray, $currentCreated, $wType);
                    timeconditions_edit($idReturn, array(
                        "displayname" => $name,
                        "time" => $time,
                        "timezone" => "",
                        "falsegoto0" => trim($destinations["output_".$value['entities'][2]['id']] ?? ""),
                        "truegoto1" => trim($destinations["output_".$value['entities'][3]['id']] ?? ""),
                        "goto1" => "truegoto",
                        "goto0" => "falsegoto",
                        "invert_hint" => "",
                        "fcc_password" => "",
                        "deptname" => "",
                        "generate_hint" => "",
                        "tcstate_new" => "unchanged",
                        "mode" => "time-group",
                        "calendar_id" => "",
                        "calendar_group_id" => ""
                    ));
                } else {
                    $currentCreated[$value['id']] = $id;
                    $destinations = nethvplan_getDestination($value, $connectionArray, $currentCreated, $wType);
                    $exists = timeconditions_get($id);
                    timeconditions_edit($id, array(
                        "displayname" => $name,
                        "time" => $time,
                        "timezone" => $exists['timezone'],
                        "falsegoto0" => trim($destinations["output_".$value['entities'][2]['id']] ?? ""),
                        "truegoto1" => trim($destinations["output_".$value['entities'][3]['id']] ?? ""),
                        "goto1" => "truegoto",
                        "goto0" => "falsegoto",
                        "invert_hint" => $exists['invert_hint'],
                        "fcc_password" => $exists['fcc_password'],
                        "deptname" => $exists['deptname'],
                        "generate_hint" => $exists['generate_hint'],
                        "tcstate_new" => "unchanged",
                        "mode" => $exists['mode'],
                        "calendar_id" => $exists['calendar_id'],
                        "calendar_group_id" => $exists['calendar_group_id']
                    ));
                    $idReturn = $id;
                }
            }
        break;

        case "app-daynight":
            $name = $value['userData']['name'];
            $controlCode = $value['userData']['code'];
            $destinations = nethvplan_getDestination($value, $connectionArray, $currentCreated, $wType);
            $exists = daynight_get_obj($controlCode);
            if (!is_array($exists)) {
                $exists = array();
            }
            $existingSettings = $exists;
            unset($existingSettings['state']);
            $state = $exists['state'] ?? '';
            daynight_edit(array(
                "action" => empty($existingSettings) ? "add" : "edit",
                "day_recording_id" => $exists['day_recording_id'] ?? "",
                "night_recording_id" => $exists['night_recording_id'] ?? "",
                "password" => $exists['password'] ?? "",
                "state" => in_array($state, array("DAY", "NIGHT"), true) ? $state : "DAY",
                "fc_description" => $name,
                "goto1" => "truegoto",
                "goto0" => "falsegoto",
                "truegoto1" => trim($destinations["output_".$value['entities'][2]['id']] ?? ""),
                "falsegoto0" => trim($destinations["output_".$value['entities'][1]['id']] ?? "")
            ), $controlCode);
    break;
    }

    if ($idReturn) {
        $returnedIdArray[$value['id']] = array("idElem" => $value['id'], "idObj" => $idReturn);
    }
    return $idReturn;
}

function nethvplan_checkDestination($destination, $type, $value, $connectionArray)
{
    global $widgetArray;
    global $currentCreated;
    global $currentVisited;
    $currentVals = array();

    foreach ($widgetArray as $k => $v) {
        if ($v['id'] == $destination) {
            $currentVals = $widgetArray[$k];
        }
    }

    if (!array_key_exists($destination, $currentCreated)) {
        $result = nethvplan_switchCreate($type, $currentVals, $connectionArray);
        $currentCreated[$destination] = $result;
        return $result;
    } else {
        $id = $currentCreated[$destination];
        return $id;
    }
}

function nethvplan_getDestination($values, $connectionArray)
{
    $id = $values['id'];
    $destAsterisk = array();
    foreach ($connectionArray as $key => $value) {
        if ($value['source']['node'] == $id) {
            $destination = $value['target']['node'];

            $parts = explode("%", $destination);

            if ($parts[0] === "app-announcement" || $parts[0] === "ivr" || $parts[0] === "cqr" || $parts[0] === "timeconditions") {
                $result = nethvplan_checkDestination($destination, $parts[0], $values, $connectionArray);
            }

            switch ($parts[0]) {
                case 'satellite-agent-destination':
                    $destAsterisk[$value['source']['port']] = satellite_agent_destination_key($parts[1]);
                break;
                case "app-blackhole":
                    $destAsterisk[$value['source']['port']] = "app-blackhole,hangup,1";
                break;

                case "from-did-direct":
                    $destAsterisk[$value['source']['port']] = trim($parts[0]).",".trim($parts[1]).",1";
                break;

                case "ext-local":
                    $d = $value['target']['port'];
                    $p = explode("%", $d);
                    $destAsterisk[$value['source']['port']] = trim($parts[0]).",".trim($p[1]).",1";
                break;

                case "ext-meetme":
                    $destAsterisk[$value['source']['port']] = trim($parts[0]).",".trim($parts[1]).",1";
                break;

                case "ext-group":
                    $destAsterisk[$value['source']['port']] = trim($parts[0]).",".trim($parts[1]).",1";
                break;

                case "ext-queues":
                    $destAsterisk[$value['source']['port']] = trim($parts[0]).",".trim($parts[1]).",1";
                break;

                case "app-announcement":
                    $destAsterisk[$value['source']['port']] = trim($parts[0])."-".trim($result).",s,1";
                break;

                case "ivr":
                    $destAsterisk[$value['source']['port']] = trim($parts[0])."-".trim($result).",s,1";
                break;

                case "cqr":
                    $destAsterisk[$value['source']['port']] = "nethcqr,".$result.",1";
                break;

                case "timeconditions":
                    $destAsterisk[$value['source']['port']] = trim($parts[0]).",".trim($result).",1";
                break;
                
                case "app-daynight":
                    $destAsterisk[$value['source']['port']] = trim($parts[0]).",".trim($parts[1]).",1";
                break;

                default:
                    $destAsterisk[$value['source']['port']] = trim($parts[0]).",".trim($parts[1]).",1";

            }
        }
    }
    return $destAsterisk;
}

function nethvplan_timeZoneOffset()
{
    global $amp_conf;
    try {
        $tz = $amp_conf['timezone'];
        $dtz = new DateTimeZone($tz);
        $dt = new DateTime("now", $dtz);
    } catch (Exception $e) {
        $tz = date_default_timezone_get();
        $dtz = new DateTimeZone($tz);
        $dt = new DateTime("now", $dtz);
    }
    $utc_dtz = new DateTimeZone("UTC");
    $utc_dt = new DateTime("now", $utc_dtz);
    $offset = $dtz->getOffset($dt) - $utc_dtz->getOffset($utc_dt);
    $now = time() + $offset;

    return $offset;
}
