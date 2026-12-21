<?php
require_once dirname(__DIR__,3).'/rest/lib/agents/Preview.php';
require_once __DIR__.'/lib/AgentDestinationGuard.php';

function satellite_get_config($engine) {
    // Intentionally left as a no-op. Configuration handling is done in satellite_get_config_late().
}

function satellite_get_config_late($engine) {
    global $ext;
    global $amp_conf;
    global $db;
    switch($engine) {
        case "asterisk":
        satellite_build_agent_dialplan();
        /* satellite STT real time Transcriptions*/
        if (!empty($_ENV['SATELLITE_CALL_TRANSCRIPTION_ENABLED']) && $_ENV['SATELLITE_CALL_TRANSCRIPTION_ENABLED'] == 'True') {
            $satellite_mixmonitor_options = 'br(/var/run/nethvoice/satellite-r-${UNIQUEID}-${CHANNEL(linkedid)}.wav)t(/var/run/nethvoice/satellite-t-${UNIQUEID}-${CHANNEL(linkedid)}.wav)i(${SATELLITE_LOCAL_MIXMON_ID})';
            $satellite_transcription_command = '/var/lib/asterisk/bin/satellite_transcript -u ${UNIQUEID} -l ${CHANNEL(linkedid)}';

            // Add a call Satellite when call is answered in macro-dial-one adding it in D_OPTIONS variable
            $ext->splice('macro-dial-one','s','dial', new \ext_setvar('D_OPTIONS', '${D_OPTIONS}U(satellite^s^1)'),'', -1);

            // extension-to-extension and trunk-to-extension delivery.
            $ext->splice('macro-exten-vm', 's', 'checkrecord', new ext_gosub('1', 's', 'sub-satellite-record-check', 'exten,${EXTTOCALL},yes'), 'satellite-check', 0);

            if (function_exists('queues_list') && count(queues_list(true)) > 0) {
                foreach (\FreePBX::Queues()->listQueues() as $queue) {
                    if (!isset($queue[0]) || $queue[0] === '') {
                        continue;
                    }

                    // calls an extension makes to a queue.
                    $ext->splice('ext-queues', $queue[0], 'qposition', new ext_gosub('1', 's', 'sub-satellite-record-check', 'q,${EXTEN},yes'), 'satellite-check', 3);
                }

                $sql = "SELECT LENGTH(extension) as len FROM users GROUP BY len";
                $sth = \FreePBX::Database()->prepare($sql);
                $sth->execute();
                $rows = $sth->fetchAll(\PDO::FETCH_ASSOC);
                foreach ($rows as $row) {
                    if (empty($row['len'])) {
                        continue;
                    }

                    $pattern = '_' . str_repeat('X', (int) $row['len']);
                    // queue calls delivered to an extension.
                    $ext->splice('from-queue-exten-only', $pattern, 'qposition', new ext_gosub('1', 's', 'sub-satellite-record-check', 'q,${EXTEN},yes'), 'satellite-check', 3);
                }
            }

            $routes = core_routing_list();
            if (!empty($routes)) {
                foreach ($routes as $route) {
                    $routetrunks = core_routing_getroutetrunksbyid($route['route_id']);
                    if (!empty($routetrunks)) {
                        $ext->splice('macro-dialout-trunk', 's', '', new \ext_setvar('DIAL_TRUNK_OPTIONS', '${DIAL_TRUNK_OPTIONS}U(satellite^s^1)'),'', 28);
                        $ext->splice('macro-dialout-trunk', 's', '', new \ext_gosub('1', 's', 'sub-satellite-record-check', 'out,${DIAL_NUMBER},yes'),'', 28);
                        break;
                    }
                }
            }

            $context = 'satellite-ext-callrecording';
            # TODO list all extension with recording enabled in profile
            foreach (FreePBX::Core()->listUsers(false) as $user) {
                if (!isset($user[0]) || $user[0] === '') {
                    continue;
                }

                $extension = $user[0];
                $ext->add($context, $extension, '', new ext_noop_trace('satellite Call Recording Event'));
                # TODO if transcription is disabled, continue
                $ext->add($context, $extension, '', new ext_gosub('1','s','sub-satellite-record-check','generic,${FROM_DID},yes'));
            }

            /*
            ; ARG1: type
            ;       exten, out, rg, q, conf
            ; ARG2: called_exten
            ; ARG3: action (if we know it)
            ;       yes, no
            */
            $context = 'sub-satellite-record-check';
            $exten = 's';

            $ext->add($context, $exten, '', new ext_gotoif('$["${ARG3}" != "yes"]', 'return'));
            // check if there is a recording for this call already
            $ext->add($context, $exten, '', new ext_gotoif('$["${HASH(SATELLITE_ACTIVE_RECORDINGS,${UNIQUEID})}" != ""]', 'return'));

            // start recording
            $ext->add($context, $exten, 'startrec', new ext_noop('satellite starting recording'));
            // add ${UNIQUEID} to an array of active recordings
            $ext->add($context, $exten, '', new ext_set('HASH(__SATELLITE_ACTIVE_RECORDINGS,${UNIQUEID})', '${CHANNEL(name)}'));
            $ext->add($context, $exten, '', new ext_set('__SATELLITE_LOCAL_MIXMON_ID', '${UNIQUEID}-${CHANNEL(linkedid)}'));
            $ext->add($context, $exten, 'monitorcmd', new \ext_mixmonitor('', $satellite_mixmonitor_options, $satellite_transcription_command));
            $ext->add($context, $exten, 'return', new ext_return(''));

            // Create the satellite real time stt context
            $ext->add('satellite', 's', '', new \ext_noop('satellite STT'));
            // TODO: add a check to see if the user is allowed to use the STT
            // Start Stasis
            $ext->add('satellite', 's', '', new \ext_stasis('satellite'));
            $ext->add('satellite', 's', '', new \ext_noop('Stasis satellite end'));
            // Return to the dialplan
            $ext->add('satellite', 's', '', new \ext_return());
        }
        break;
    }
}

// Native destinations are references to PHP-owned agents, not separate records.
function satellite_agent_destination_key($id) {
    if (!is_string($id) || !preg_match('/^[a-z][a-z0-9_-]{0,47}$/D', $id)) throw new InvalidArgumentException('invalid_identifier');
    return 'voice-agent-' . $id . ',s,1';
}
function satellite_agent_destination_id($destination): ?string {
    return preg_match('/^voice-agent-([a-z][a-z0-9_-]{0,47}),s,1$/D',(string)$destination,$match) ? $match[1] : null;
}
function satellite_selectable_agents() {
    if (!\NethVoice\Agents\Preview::enabled()) return [];
    try { return FreePBX::Satellite()->agentDestinations(); }
    catch (Throwable $error) { error_log('Voice agent destinations unavailable'); return []; }
}
function satellite_destinations() {
    $result = [];
    if (\NethVoice\Agents\AgentDestinationGuard::hidden()) return $result;
    foreach (satellite_selectable_agents() as $agent) {
        if ($agent['routable']) $result[] = ['destination'=>satellite_agent_destination_key($agent['agent_id']),
            'description'=>'Agent: '.htmlspecialchars($agent['name'], ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8'), 'edit_url'=>'/freepbx/agents-ui/#/agents/'.rawurlencode($agent['agent_id'])];
    }
    return $result;
}
function satellite_getdest($id) { return [satellite_agent_destination_key($id)]; }
function satellite_getdestinfo($dest) {
    $id=satellite_agent_destination_id($dest);
    if ($id===null) return false;
    if (!\NethVoice\Agents\Preview::enabled()) {
        if (array_key_exists($id,satellite_saved_agent_fallbacks()) || isset(satellite_referenced_agent_ids()[$id])) {
            // Show the saved name; the identifier only when it cannot be read.
            try { $name=FreePBX::Satellite()->agentName($id); }
            catch (Throwable $error) { $name=null; }
            return ['description'=>'Agent: '.($name===null?$id:htmlspecialchars($name, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8'))];
        }
        return [];
    }
    foreach (satellite_selectable_agents() as $agent) {
        if ($agent['agent_id']===$id) return ['description'=>'Agent: '.htmlspecialchars($agent['name'], ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8'),'edit_url'=>'/freepbx/agents-ui/#/agents/'.rawurlencode($id)];
    }
    return [];
}
function satellite_check_destinations($dest = true) {
    $result=[];
    foreach (satellite_selectable_agents() as $agent) {
        $target=($agent['agent_type']??null)==='cleverai'?$agent['draft']['fallback_destination_id']:($agent['published']['fallback_destination_id']??null);
        if (!$target || $target==='hangup') continue;
        try { $native=(new \NethVoice\Agents\Native())->destination($target); }
        catch (\Throwable $error) { continue; }
        if ($dest===true || in_array($native,(array)$dest,true)) $result[]=['dest'=>$native,'description'=>'Agent: '.htmlspecialchars($agent['name'], ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8').' fallback', 'edit_url'=>'/freepbx/visualplan/'];
    }
    return $result;
}
function satellite_agent_fallback_cache(): string {
    global $amp_conf;
    return ($amp_conf['ASTETCDIR'] ?? '/etc/asterisk') . '/voice-agent-fallbacks.json';
}

function satellite_saved_agent_fallbacks(): array {
    $saved = json_decode((string)@file_get_contents(satellite_agent_fallback_cache()), true);
    return is_array($saved) ? $saved : [];
}

function satellite_referenced_agent_ids(bool $refresh = false, bool $strict = false): array {
    static $ids;
    if (isset($ids) && !$refresh) return $ids;
    $ids=[];
    try {
        foreach (FreePBX::Destinations()->getAllInUseDestinations() as $destinations) {
            foreach ($destinations as $destination) {
                $id=satellite_agent_destination_id($destination['dest'] ?? '');
                if ($id!==null) $ids[$id]=true;
            }
        }
    } catch (Throwable $error) {
        if ($strict) throw $error;
        error_log('Voice agent native destination references unavailable');
    }
    return $ids;
}

function satellite_build_saved_agent_fallbacks(bool $previewOff = false): void {
    global $ext;
    $saved=satellite_saved_agent_fallbacks();
    foreach ($saved as $id => $target) {
        if (!is_string($id) || !preg_match('/^[a-z][a-z0-9_-]{0,47}$/D',$id)) continue;
        $safe = is_string($target) && preg_match('/^[a-zA-Z0-9_-]{1,80},[a-zA-Z0-9_*#.-]{1,64},1$/D',$target)
            && !str_starts_with($target,'voice-agent-');
        $context='voice-agent-'.$id;
        if (str_starts_with($id,'fallback-')) {
            $ext->add($context,'s','',new ext_set('TIMEOUT(absolute)','0'));
            $ext->add($context,'s','',new ext_stopmusiconhold());
        }
        $ext->add($context,'s','',$safe ? new ext_goto($target) : new ext_hangup());
    }
    if ($previewOff) {
        foreach (array_diff_key(satellite_referenced_agent_ids(true),$saved) as $id=>$_) {
            // An orphan has no destination to forward to. Report it as unallocated.
            $ext->add('voice-agent-'.$id,'s','',new ext_hangup('1'));
        }
    }
}

function satellite_build_agent_dialplan() {
    global $ext;
    if (!\NethVoice\Agents\Preview::enabled()) {
        satellite_build_saved_agent_fallbacks(true);
        return;
    }
    $cache=satellite_agent_fallback_cache();
    try {
        $satellite = FreePBX::Satellite();
        $agents = $satellite->agentDestinations();
        $versions = $satellite->agentPublishedVersions();
        $extensions = $satellite->agentExtensions();
        $directory = $satellite->agentDirectory(false)['items'];
        $devicesByNumber = $satellite->agentConsultationDevices();
        $fallbacks = $targets = $transports = [];
        $native = new \NethVoice\Agents\Native();
        $resolve = static function ($id) use ($native) {
            try { return $native->destination($id); }
            catch (RuntimeException $error) {
                if ($error->getCode()!==422) throw $error;
                return 'app-blackhole,hangup,1';
            }
        };
        foreach ($versions as $version) {
            $context = satellite_agent_fallback_context($version['agent_id'], $version['fallback_destination_id']);
            $targets[$context] = $resolve($version['fallback_destination_id']);
        }
        foreach ($agents as $agent) {
            $id = $agent['agent_id'];
            satellite_agent_destination_key($id);
            if (($agent['agent_type'] ?? '') === 'cleverai') {
                $fallbacks[$id] = $resolve($agent['draft']['fallback_destination_id']);
                $transports[$id] = $satellite->cleverAiTransport($id);
            } elseif ($agent['published']) {
                $context = satellite_agent_fallback_context($id, $agent['published']['fallback_destination_id']);
                $fallbacks[$id] = $targets[$context];
            } else $fallbacks[$id] = 'app-blackhole,hangup,1';
        }
    } catch (Throwable $error) {
        error_log('Voice agent routing unavailable; using saved native fallbacks');
        satellite_build_saved_agent_fallbacks();
        return;
    }
    $ext->add('voice-agent-trunk-hangup','s','',new ext_hangup());
    $ext->add('voice-agent-trunk-hangup','_!','',new ext_hangup());
    $ext->add('voice-agent-headers','s','',new ext_noop('Correlate provider leg'));
    // The proxy treats isTrunk=1 as RTP-only; omit it to retain provider SRTP.
    foreach (['X-OS-Session-ID'=>'${AGENT_SESSION_ID}', 'X-OS-Provider-Leg-ID'=>'${AGENT_PROVIDER_LEG_ID}', 'X-OS-Agent-ID'=>'${VOICE_AGENT_ID}'] as $name=>$value) {
        $ext->add('voice-agent-headers','s','',new ext_set('PJSIP_HEADER(add,'.$name.')',$value));
    }
    $ext->add('voice-agent-headers','s','',new ext_return());
    $ext->add('voice-agent-provider','_!','',new ext_dial('PJSIP/${AGENT_PROVIDER_TRUNK}/sip:${AGENT_PROVIDER_USER}@${AGENT_PROVIDER_HOST}:5061\\;transport=tls,20','b(voice-agent-headers^s^1)'));
    $ext->add('voice-agent-provider','_!','',new ext_set('AGENT_PROVIDER_CAUSE_CHANNELS','${HANGUPCAUSE_KEYS()}'));
    $ext->add('voice-agent-provider','_!','',new ext_set('AGENT_PROVIDER_CAUSE_CHANNEL','${SHIFT(AGENT_PROVIDER_CAUSE_CHANNELS)}'));
    $ext->add('voice-agent-provider','_!','',new ext_noop('Voice agent provider dial_status=${DIALSTATUS} sip_status=${FILTER(0-9,${HANGUPCAUSE(${AGENT_PROVIDER_CAUSE_CHANNEL},tech)})}'));
    $ext->add('voice-agent-provider','_!','',new ext_hangup());
    // The broad provider pattern must never originate again from the h extension.
    $ext->add('voice-agent-provider','h','',new ext_hangup());
    // Consultation routes never enter from-internal, voicemail or forwarding.
    foreach ($devicesByNumber as $number=>$devices) {
        $dial=implode('&',array_map(fn($device)=>'${PJSIP_DIAL_CONTACTS('.$device.')}',array_unique($devices)));
        if (!$dial) continue;
        $ext->add('voice-agent-consult',(string)$number,'',new ext_gotoif('$["${DB(DND/'.$number.')}" = "YES" | "${DB(CF/'.$number.')}" != ""]','blocked'));
        $ext->add('voice-agent-consult',(string)$number,'',new ext_dial($dial,'20,i'));
        $ext->add('voice-agent-consult',(string)$number,'blocked',new ext_hangup());
    }
    $ext->add('voice-agent-consult','h','',new ext_hangup());
    // A callback answers only on a provisioned PJSIP device. Authenticate with
    // the recipient's mailbox PIN before surrendering playback to Satellite.
    $context='voice-agent-message-callback';
    // Allow registration checks and up to 49 seconds of audio after authentication.
    $ext->add($context,'s','',new ext_set('TIMEOUT(absolute)','125'));
    $ext->add($context,'s','',new ext_gotoif('$["${AGENT_MESSAGE_ID}" = "" | "${AGENT_MESSAGE_MAILBOX}" = ""]','denied'));
    $ext->add($context,'s','',new ext_vmauthenticate('${AGENT_MESSAGE_MAILBOX}'));
    $ext->add($context,'s','',new ext_gotoif('$["${AUTH_MAILBOX}@${AUTH_CONTEXT}" != "${AGENT_MESSAGE_MAILBOX}"]','denied'));
    $ext->add($context,'s','',new ext_stasis('voice-agent','message_callback,${AGENT_MESSAGE_ID}'));
    $ext->add($context,'s','denied',new ext_hangup());
    // Reciprocal exact IDs and a single attempt token bind both native legs.
    foreach (['voice-agent-handoff','voice-agent-handoff-wait'] as $context) {
        $ext->add($context,'s','',new ext_gotoif('$["${VOICE_AGENT_HANDOFF_TOKEN}" = "" | "${VOICE_AGENT_HANDOFF_SELF}" != "${CHANNEL(uniqueid)}"]','failed'));
        $ext->add($context,'s','',new ext_set('TIMEOUT(absolute)','0'));
        if ($context==='voice-agent-handoff') {
            $ext->add($context,'s','',new ext_gotoif('$["${IMPORT(${VOICE_AGENT_HANDOFF_PEER},VOICE_AGENT_HANDOFF_TOKEN)}" != "${VOICE_AGENT_HANDOFF_TOKEN}" | "${IMPORT(${VOICE_AGENT_HANDOFF_PEER},VOICE_AGENT_HANDOFF_SELF)}" != "${VOICE_AGENT_HANDOFF_PEER_ID}" | "${IMPORT(${VOICE_AGENT_HANDOFF_PEER},VOICE_AGENT_HANDOFF_PEER_ID)}" != "${VOICE_AGENT_HANDOFF_SELF}"]','failed'));
            $ext->add($context,'s','',new ext_bridge('${VOICE_AGENT_HANDOFF_PEER},x'));
            $ext->add($context,'s','',new ext_gotoif('$["${BRIDGERESULT}" != "SUCCESS"]','failed'));
        } else $ext->add($context,'s','',new ext_wait('10'));
        $ext->add($context,'s','',new ext_hangup());
        $ext->add($context,'s','failed',new ext_set('TIMEOUT(absolute)','10'));
        $ext->add($context,'s','',new ext_stasis('voice-agent','handoff_failed,${AGENT_SESSION_ID},${VOICE_AGENT_HANDOFF_TOKEN}'));
        $ext->add($context,'s','',new ext_hangup());
    }
    // Inherited values originate on the PBX caller channel, never from SIP headers.
    foreach (['X-OS-Caller'=>'${CLEVERAI_CALLER}', 'X-OS-Caller-Name'=>'${CLEVERAI_CALLER_NAME}',
        'X-OS-DID'=>'${CLEVERAI_DID}', 'X-OS-Extension'=>'${CLEVERAI_IDENTITY}'] as $name=>$value) {
        $ext->add('voice-agent-cleverai-headers','s','',new ext_set('PJSIP_HEADER(add,'.$name.')',$value));
    }
    $ext->add('voice-agent-cleverai-headers','s','',new ext_return());
    foreach ($extensions as $target) {
        $number=substr($target['id'],strlen('extension:'));
        $ext->add('voice-agent-transfer',$number,'',new ext_goto('1',$number,'voice-agent-transfer-extension'));
        $ext->add('voice-agent-voicemail',$number,'',new ext_goto('1',$number,'voice-agent-voicemail-extension'));
    }
    // Keep exact entry points per main extension and share the execution priorities.
    $extensionPattern='_X!';
    $context='voice-agent-transfer-extension';
    $ext->add($context,$extensionPattern,'',new ext_gotoif('$["${DIALPLAN_EXISTS(voice-agent-transfer,${EXTEN},1)}" != "1"]','denied'));
    $ext->add($context,$extensionPattern,'',new ext_set('TIMEOUT(absolute)','0'));
    $ext->add($context,$extensionPattern,'',new ext_userevent('VoiceAgentTransfer','token:${VOICE_AGENT_TRANSFER_TOKEN},destination_id:extension:${EXTEN}'));
    $ext->add($context,$extensionPattern,'',new ext_goto('1','${EXTEN}','from-did-direct'));
    $ext->add($context,$extensionPattern,'denied',new ext_hangup('1'));

    // Only an explicitly confirmed, call-bound offer enters the voicemail wrapper.
    $context='voice-agent-voicemail-extension';
    $ext->add($context,$extensionPattern,'',new ext_gotoif('$["${DIALPLAN_EXISTS(voice-agent-voicemail,${EXTEN},1)}" != "1"]','denied'));
    $ext->add($context,$extensionPattern,'',new ext_set('VOICE_AGENT_MAILBOX_CONTEXT','${DB(AMPUSER/${EXTEN}/voicemail)}'));
    $ext->add($context,$extensionPattern,'',new ext_gotoif('$["${VOICE_AGENT_TRANSFER_TOKEN}" = "" | "${VM_INFO(${EXTEN}@${VOICE_AGENT_MAILBOX_CONTEXT},exists)}" != "1" | "${DIALPLAN_EXISTS(ext-local,vmu${EXTEN},1)}" != "1"]','failed'));
    $ext->add($context,$extensionPattern,'',new ext_set('TIMEOUT(absolute)','0'));
    $ext->add($context,$extensionPattern,'',new ext_stopmusiconhold());
    $ext->add($context,$extensionPattern,'',new ext_userevent('VoiceAgentTransfer','token:${VOICE_AGENT_TRANSFER_TOKEN},destination_id:extension:${EXTEN},mode:voicemail'));
    $ext->add($context,$extensionPattern,'',new ext_goto('1','vmu${EXTEN}','ext-local'));
    $ext->add($context,$extensionPattern,'failed',new ext_set('TIMEOUT(absolute)','10'));
    $ext->add($context,$extensionPattern,'',new ext_stasis('voice-agent','voicemail_failed,${AGENT_SESSION_ID},${VOICE_AGENT_TRANSFER_TOKEN}'));
    $ext->add($context,$extensionPattern,'',new ext_hangup());
    $ext->add($context,$extensionPattern,'denied',new ext_hangup('1'));
    foreach ($directory as $target) {
        if (!$target['available'] || !preg_match('/^queue:([0-9]{1,20})$/D',$target['id'],$match)) continue;
        [$nativeContext,$nativeExtension,$priority]=explode(',',$target['native_destination']);
        $context='voice-agent-transfer-queue';
        $ext->add($context,$match[1],'',new ext_set('TIMEOUT(absolute)','0'));
        $ext->add($context,$match[1],'',new ext_userevent('VoiceAgentTransfer','token:${VOICE_AGENT_TRANSFER_TOKEN},destination_id:'.$target['id']));
        $ext->add($context,$match[1],'',new ext_goto($priority,$nativeExtension,$nativeContext));
    }
    // Immutable wrapper names preserve fallback routing across publication/reload.
    $fallbackContexts=[];
    foreach ($versions as $version) {
        $context=satellite_agent_fallback_context($version['agent_id'],$version['fallback_destination_id']);
        if (isset($fallbackContexts[$context])) continue;
        $fallbackContexts[$context]=true;
        $ext->add($context,'s','',new ext_set('TIMEOUT(absolute)','0'));
        $ext->add($context,'s','',new ext_stopmusiconhold());
        $key=$targets[$context];
        [$targetContext,$extension,$priority]=explode(',',$key);
        if ($targetContext==='app-blackhole') $ext->add($context,'s','',new ext_hangup());
        else $ext->add($context,'s','',new ext_goto($priority,$extension,$targetContext));
    }
    foreach ($agents as $agent) {
        $context='voice-agent-'.$agent['agent_id'];
        // Keep saved native references safe even before the first publication.
        // These agents remain absent from the selectable destination list.
        $external=($agent['agent_type']??null)==='cleverai';
        if (!$external && !$agent['published']) {
            $ext->add($context,'s','',new ext_hangup());
            continue;
        }
        $ext->add($context,'s','',new ext_noop('Voice agent'));
        if ($external) {
            // Pin the resolved destination itself: later saves/reloads cannot remove a wrapper mid-Dial.
            $fallback=$fallbacks[$agent['agent_id']];
            $ext->add($context,'s','',new ext_set('__CLEVERAI_FALLBACK',$fallback));
            $transport=$transports[$agent['agent_id']];
            if ($transport) {
                // shortcut: native destination identity needs CleverAI acceptance verification before live rollout.
                $ext->add($context,'s','',new ext_set('__CLEVERAI_IDENTITY','agent:'.$agent['agent_id']));
                // Strip control bytes while retaining spaces and UTF-8 display names.
                $ext->add($context,'s','',new ext_set('__CLEVERAI_CALLER','${FILTER(\\x20-\\x7e\\x80-\\xff,${CALLERID(num)})}'));
                $ext->add($context,'s','',new ext_set('__CLEVERAI_CALLER_NAME','${FILTER(\\x20-\\x7e\\x80-\\xff,${CALLERID(name)})}'));
                $ext->add($context,'s','',new ext_set('__CLEVERAI_DID','${FILTER(0-9+*#a-zA-Z_:-,${FROM_DID})}'));
                $ext->add($context,'s','',new ext_execif('$["${CLEVERAI_DID}" = ""]','Set','__CLEVERAI_DID=${CLEVERAI_IDENTITY}'));
                $ext->add($context,'s','',new ext_dial('PJSIP/'.$transport['trunk_name'].'/sip:'.$transport['project_id'].'@sip.api.openai.com:5061\\;transport=tls,20','b(voice-agent-cleverai-headers^s^1)'));
                $ext->add($context,'s','',new ext_gotoif('$["${DIALSTATUS}" = "ANSWER" | "${DIALSTATUS}" = "CANCEL"]','finished'));
            }
        } else {
            $ext->add($context,'s','',new ext_set('__VOICE_AGENT_FALLBACK',satellite_agent_fallback_context($agent['agent_id'],$agent['published']['fallback_destination_id'])));
            if ($agent['routable']) {
                $ext->add($context,'s','',new ext_answer());
                $ext->add($context,'s','',new ext_set('TIMEOUT(absolute)','35'));
                $ext->add($context,'s','',new ext_set('VOICE_AGENT_CAPACITY_EXCEEDED','0'));
                $ext->add($context,'s','',new ext_stasis('voice-agent','caller,'.$agent['agent_id']));
                $ext->add($context,'s','',new ext_execif('$["${VOICE_AGENT_CAPACITY_EXCEEDED}" = "1"]','Playback','all-circuits-busy-now'));
            }
        }
        $ext->add($context,'s','fallback',new ext_set('TIMEOUT(absolute)','0'));
        // The fallback was pinned before the provider handoff.
        $ext->add($context,'s','',$external?new ext_goto('${CLEVERAI_FALLBACK}'):new ext_goto('1','s','${VOICE_AGENT_FALLBACK}'));
        if ($external) $ext->add($context,'s','finished',new ext_hangup());
        $ext->add($context,'T','',new ext_set('TIMEOUT(absolute)','0'));
        $ext->add($context,'T','',$external?new ext_goto('${CLEVERAI_FALLBACK}'):new ext_goto('1','s','${VOICE_AGENT_FALLBACK}'));
    }
    // Active calls may still refer to a previous immutable fallback wrapper.
    foreach ($targets as $context=>$target) $fallbacks[substr($context,strlen('voice-agent-'))]=$target;
    $temp = tempnam(dirname($cache), 'voice-agent-fallbacks-');
    if ($temp !== false) {
        if (file_put_contents($temp, json_encode($fallbacks, JSON_THROW_ON_ERROR)) === false || !rename($temp,$cache)) {
            @unlink($temp);
            error_log('Voice agent fallback cache unavailable');
        }
    }

}

function satellite_agent_fallback_context(string $id,string $destination): string {
    satellite_agent_destination_key($id);
    return 'voice-agent-fallback-'.substr(hash('sha256',$id."\0".$destination),0,24);
}
