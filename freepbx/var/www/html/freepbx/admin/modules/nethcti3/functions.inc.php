<?php
#
# Copyright (C) 2017 Nethesis S.r.l.
# http://www.nethesis.it - nethserver@nethesis.it
#
# This script is part of NethServer.
#
# NethServer is free software: you can redistribute it and/or modify
# it under the terms of the GNU General Public License as published by
# the Free Software Foundation, either version 3 of the License,
# or any later version.
#
# NethServer is distributed in the hope that it will be useful,
# but WITHOUT ANY WARRANTY; without even the implied warranty of
# MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
# GNU General Public License for more details.
#
# You should have received a copy of the GNU General Public License
# along with NethServer.  If not, see COPYING.
#

function nethcti3_get_config($engine) {
    global $ext;
    global $amp_conf;
    global $db;
    global $core_conf;
    global $conferences_conf;

    include_once('/var/www/html/freepbx/rest/lib/libCTI.php');
    switch($engine) {
        case "asterisk":
            /*Configure conference*/
            $defaultVal = $amp_conf['ASTCONFAPP'];
            $amp_conf['ASTCONFAPP'] = 'app_confbridge';
            $query='SELECT featurename,IF(customcode IS NULL OR customcode = "",defaultcode,customcode) as defaultcode FROM featurecodes WHERE ( modulename="nethcti3" OR modulename="donotdisturb" ) AND ( featurename="confbridge_conf" OR featurename="incall_audio" OR featurename="audio_test" OR featurename="dnd_on" OR featurename="dnd_off" OR featurename="dnd_toggle") AND enabled="1"';
            $codes = array();
            foreach ($db->getAll($query) as $feature) {
                $codes[$feature[0]] = $feature[1];
            }
            if (isset($codes['confbridge_conf']) && $codes['confbridge_conf'] != '') {
                $exten='_'.$codes['confbridge_conf'].'X.';
                $exten2=$codes['confbridge_conf'];
                $context='cti-conference';
                $ext->addInclude('from-internal-additional', $context);
                $ext->add($context, $exten, '', new ext_noop('conference'));
                $ext->splice($context, $exten, 'n', new ext_answer());
                $ext->splice($context, $exten, 'n', new ext_playback('beep'));
                $ext->splice($context, $exten, 'n', new ext_confbridge('${EXTEN}','cti_bridge_conf','cti_user_conf'));
                $ext->splice($context, $exten, 'n', new ext_hangup());
                $ext->add($context, $exten2, '', new ext_noop('conference'));
                $ext->splice($context, $exten2, 'n', new ext_answer());
                $ext->splice($context, $exten2, 'n', new ext_playback('beep'));
                $ext->splice($context, $exten2, 'n', new ext_confbridge('${EXTEN}${CALLERID(number)}','cti_admin_bridge_conf','cti_admin_user_conf'));
                $ext->splice($context, $exten2, 'n', new ext_hangup());
                $ext->add($context, 'h', '', new ext_hangup());
                $amp_conf['ASTCONFAPP'] = $defaultVal;
            }
            if (isset($codes['incall_audio']) && $codes['incall_audio'] != '') {
                $exten='_'.$codes['incall_audio'].'.';
                $context='incall-audio-spy';
                $ext->add($context, $exten, '', new ext_noop('Incall Audio Spy'));
                $ext->add($context, $exten, '', new ext_set('CHANNEL(language)','${MASTER_CHANNEL(CHANNEL(language))'));
                $ext->add($context, $exten, '', new ext_answer());
                $ext->add($context, $exten, '', new ext_chanspy('PJSIP/${EXTEN:4},Bqs'));

                $exten2='_X.';
                $context2='incall-audio-play';
                $ext->add($context2, $exten2, '', new ext_noop('Incall Audio Play'));
                $ext->add($context2, $exten2, '', new ext_playback('beep'));
                $ext->add($context2, $exten2, '', new ext_playback('nethcti/incall_audio/file-${EXTEN}'));
                $ext->add($context2, $exten2, '', new ext_hangup());
            }
            if (isset($codes['audio_test']) && $codes['audio_test'] != '') {
                $exten=$codes['audio_test'];
                $context='audio-test';
                $ext->addInclude('ext-test', $context);
                $ext->add($context, $exten, '', new ext_noop('Audio Test'));
                $ext->add($context, $exten, '', new ext_set('CONNECTEDLINE(name-charset,i)','utf8'));
                $ext->add($context, $exten, '', new ext_set('CONNECTEDLINE(name,i)',_("Audio Sync")));
                $ext->add($context, $exten, '', new ext_set('CONNECTEDLINE(num,i)',$exten));
                $ext->add($context, $exten, '', new ext_answer());
                $ext->add($context, $exten, '', new ext_playback('silence/2'));
                $ext->add($context, $exten, '', new ext_hangup());
            }
            /* add user and admin profile to confbridge_additional.conf */
            if (isset($conferences_conf) && is_a($conferences_conf, "conferences_conf")) {
                /* get default language */
                $dbh = \FreePBX::Database();
                $stmt = $dbh->prepare('SELECT value FROM soundlang_settings WHERE keyword = "language"');
                $stmt->execute();
                $language = $stmt->fetchColumn();
                if ($language === false) {
                    $language = '';
                }

                /* set admin bridge */
                $conferences_conf->addConfBridge("cti_admin_bridge_conf", 'record_conference', 'yes');
                $conferences_conf->addConfBridge("cti_admin_bridge_conf", 'language', $language);

                /* set admin bridge */
                $conferences_conf->addConfBridge("cti_bridge_conf", 'language', $language);

                /* set admin user conf*/
                $conferences_conf->addConfUser("cti_admin_user_conf", 'marked', 'yes');
                $conferences_conf->addConfUser("cti_admin_user_conf", 'denoise', 'yes');
                $conferences_conf->addConfUser("cti_admin_user_conf", 'music_on_hold_when_empty', 'yes');
                $conferences_conf->addConfUser("cti_admin_user_conf", 'music_on_hold_class', 'default');

                /* set user conf*/
                $conferences_conf->addConfUser("cti_user_conf", 'marked', 'no');
                $conferences_conf->addConfUser("cti_user_conf", 'music_on_hold_when_empty', 'yes');
                $conferences_conf->addConfUser("cti_user_conf", 'music_on_hold_class', 'default');
                $conferences_conf->addConfUser("cti_user_conf", 'wait_marked', 'yes');
                $conferences_conf->addConfUser("cti_user_conf", 'end_marked', 'no');
                $conferences_conf->addConfUser("cti_user_conf", 'denoise', 'yes');
            }

            /*Intra company routes context*/
            $context='from-intracompany';
            $ext->add($context, '_X.', '', new ext_noop('intracompany'));
            $ext->add($context, '_X.', '', new ext_set('AMPUSERCIDNAME','${CALLERID(name)}'));
            $ext->add($context, '_X.', '', new ext_goto('1','${EXTEN}','from-internal'));
            /* Add Waiting Queues for Operator Panel*/
            $context = 'ctiopqueue';
            $profiles = getCTIPermissionProfiles(false,false,false);
            if (!empty($profiles)){
                foreach($profiles as $profile){
                    if (isset($profile['macro_permissions']['operator_panel']) && $profile['macro_permissions']['operator_panel']['value'] == true) {
                        $exten = "ctiopqueue".$profile['id'];
                        // Queue(queuename[,options[,URL[,announceoverride[,timeout[,AGI[,macro[,gosub[,rule[,position]]]]]]]]])
                        $ext->add($context, $exten,'',new ext_queue($exten, 't', '', '', '9999', '', '', '', '',''));
                    }
                }
            }
            /* Add generic reload SIP NOTIFY */
            if (isset($core_conf) && (method_exists($core_conf, 'addSipNotify'))) {
                $core_conf->addSipNotify('generic-reload', array('Event' => 'check-sync\;reboot=false', 'Content-Length' => '0'));
            }
        /*Add contexts for gateway trunks identity*/
            $context = 'from-pstn-identity';
            $ext->add($context, '_X!', '', new ext_noop('P-Preferred-Identity ${CUT(CUT(PJSIP_HEADER(read,P-Preferred-Identity),@,1),:,2)}'));
            $ext->add($context, '_X!', '', new ext_noop('P-Asserted-Identity ${CUT(CUT(PJSIP_HEADER(read,P-Asserted-Identity),@,1),:,2)}'));
            $ext->add($context, '_X!', '', new ext_gotoif('$[$[ "${CUT(CUT(PJSIP_HEADER(read,P-Asserted-Identity),@,1),:,2)}" != ""]]','from-pstn-asserted,${EXTEN},1'));
            $ext->add($context, '_X!', '', new ext_gotoif('$[$[ "${CUT(CUT(PJSIP_HEADER(read,P-Preferred-Identity),@,1),:,2)}" != ""]]','from-pstn-preferred,${EXTEN},1'));
            $ext->add($context, '_X!', '', new ext_goto('from-pstn,${EXTEN},1'));
            $context = 'from-pstn-preferred';
            $ext->add($context, '_X!', '', new ext_set('CALLERID(num)','${CUT(CUT(PJSIP_HEADER(read,P-Preferred-Identity),@,1),:,2)}'));
            $ext->add($context, '_X!', '', new ext_goto('from-pstn,${EXTEN},1'));
            $context = 'from-pstn-asserted';
            $ext->add($context, '_X!', '', new ext_set('CALLERID(num)','${CUT(CUT(PJSIP_HEADER(read,P-Asserted-Identity),@,1),:,2)}'));
            $ext->add($context, '_X!', '', new ext_goto('from-pstn,${EXTEN},1'));
            /* Multi-number trunks whose provider sends the called DID in P-Preferred-Identity (#8179):
               same structure as the Core from-pstn-toheader context, falling back to the called
               number when the channel is not PJSIP or the header is missing. */
            $context = 'from-pstn-preferredin';
            $ext->add($context, '_.', '', new ext_noop('Attempting to extract DID from SIP P-Preferred-Identity header'));
            $ext->add($context, '_.', '', new ext_gotoif('$["${CHANNEL(channeltype)}"!="PJSIP"]', 'from-pstn,${EXTEN},1'));
            $ext->add($context, '_.', '', new ext_set('PPI_DID', '${CUT(CUT(PJSIP_HEADER(read,P-Preferred-Identity),@,1),:,2)}'));
            $ext->add($context, '_.', '', new ext_gotoif('$["${PPI_DID}"=""]', 'from-pstn,${EXTEN},1'));
            $ext->add($context, '_.', '', new ext_goto('from-pstn,${PPI_DID},1'));
            nethcti3_configure_adminphone_context($ext);
        break;
    }
}

/* The context of the test phones of the administration interface (one per administrator, see
   libAdminPhone.php): internal calls, plus trunk calls (***<trunk>*<number>) for the phone whose
   NETHVOICE_ADMINPHONE/trunks/<extension> key exists, written by the REST API for the session of an
   administrator who may call through trunks. */
function nethcti3_configure_adminphone_context($ext) {
    $context = 'nethvoice-adminphone';
    $ext->addInclude($context, 'from-internal');
    $exten = '_***X.';
    $call = 'NETHVOICE_TRUNK_CALL';
    $trunk = 'NETHVOICE_TRUNK_CALL_TRUNK';
    $number = 'NETHVOICE_TRUNK_CALL_NUMBER';
    $ext->add($context, $exten, '', new ext_gotoif('$["${CHANNEL(channeltype)}" != "PJSIP"]', 'reject'));
    $ext->add($context, $exten, '', new ext_gotoif('$[${REGEX("^[0-9]+$" ${CHANNEL(endpoint)})} = 0]', 'reject'));
    $ext->add($context, $exten, '', new ext_gotoif('$[${DB_EXISTS(NETHVOICE_ADMINPHONE/trunks/${CHANNEL(endpoint)})} = 0]', 'reject'));
    $ext->add($context, $exten, '', new ext_set($call, '${EXTEN:3}'));
    $ext->add($context, $exten, '', new ext_gotoif('$[${REGEX("^[0-9]+[*][+]?[0-9]+$" ${' . $call . '})} = 0]', 'reject'));
    $ext->add($context, $exten, '', new ext_set($trunk, '${CUT(' . $call . ',*,1)}'));
    $ext->add($context, $exten, '', new ext_set($number, '${CUT(' . $call . ',*,2)}'));
    $ext->add($context, $exten, '', new ext_gotoif('$["${OUT_${' . $trunk . '}}" = "" | ${REGEX("^(ENUM|DUNDI)/" ${OUT_${' . $trunk . '}})} = 1 | ${DIALPLAN_EXISTS(macro-dialout-trunk,s,1)} = 0]', 'reject'));
    $ext->add($context, $exten, '', new ext_macro('user-callerid', 'LIMIT,EXTERNAL'));
    $ext->add($context, $exten, '', new ext_gosub('1', 's', 'sub-record-check', 'out,${' . $number . '},dontcare'));
    $ext->add($context, $exten, '', new ext_set('_CALLERIDNAMEINTERNAL', '${CALLERID(name)}'));
    $ext->add($context, $exten, '', new ext_set('_CALLERIDNUMINTERNAL', '${CALLERID(num)}'));
    $ext->add($context, $exten, '', new ext_set('_NODEST', ''));
    $ext->add($context, $exten, '', new ext_macro('dialout-trunk', '${' . $trunk . '},${' . $number . '},,off'));
    $ext->add($context, $exten, '', new ext_macro('outisbusy'));
    $ext->add($context, $exten, 'reject', new ext_hangup('21'));
}

/** Add the forwarding identity without replacing Core's loop check. */
function nethcti3_configure_forward_identity($ext) {
    $context = 'macro-dial-one';
    $extension = 'cf';
    $loopCheck = 'ExecIf($["${DB(CF/${DEXTEN})}"="${CFAMPUSER}" | "${DB(CF/${DEXTEN})}"="${REALCALLERIDNUM}" | "${CUT(CUT(BLINDTRANSFER,-,1),/,1)}" = "${DB(CF/${DEXTEN})}" | "${DEXTEN}"="${DB(CF/${DEXTEN})}"]?Return())';
    $matches = [];
    foreach ($ext->_exts[$context][' cf '] ?? [] as $index => $step) {
        if ($step['cmd']->output() === $loopCheck) {
            $matches[] = $index;
        }
        if (($step['tag'] ?? '') === 'nethvoice-cf-destination') {
            return;
        }
    }
    if (count($matches) !== 1) {
        error_log('NethCTI: Cannot find the Core call-forward loop check; skipping forwarding identity hook');
        return;
    }

    // splice() takes a zero-based position, unlike replace() priorities.
    $position = $matches[0] + 1;
    $ext->splice($context, $extension, (string) $position, new ext_set('NETHVOICE_CF_DEST', '${DB(CF/${DEXTEN})}'), 'nethvoice-cf-destination');
    $ext->splice($context, $extension, (string) ($position + 1), new ext_execif('$["${CFIGNORE}"="" & "${NETHVOICE_CF_DEST}"!="" & "${NETHVOICE_CF_DEST:0:2}"!="vm" & "${DB(AMPUSER/${NETHVOICE_CF_DEST}/cidnum)}"=""]', 'Set', '__REALCALLERIDNUM=${DEXTEN}'), 'nethvoice-cf-identity');
}

/** Preserve the TIM Answer/Ringing response on the forwarding path (#7321). */
function nethcti3_configure_forward_progress($ext) {
    $matches = [];
    foreach ($ext->_exts['macro-dial-one'][' cf '] ?? [] as $index => $step) {
        if (($step['tag'] ?? '') === 'nethvoice-cf-answer') {
            return;
        }
        if ($step['cmd']->output() === 'ExecIf($["${DEXTEN}"!=""]?Return())') {
            $matches[] = $index;
        }
    }
    if (count($matches) !== 1) {
        error_log('NethCTI: Cannot find the Core call-forward return; skipping TIM progress hook');
        return;
    }
    // Only when the forward is applied (CFIGNORE empties DEXTEN) and never on Local channels: answering the
    // Local leg of a queue member or ring group makes the caller look connected before the forward target answers.
    $condition = '$["${DEXTEN}"!="" & "${CHANNEL(channeltype)}"!="Local"]';
    $ext->splice('macro-dial-one', 'cf', (string) $matches[0], new ext_execif($condition, 'Answer'), 'nethvoice-cf-answer');
    $ext->splice('macro-dial-one', 'cf', (string) ($matches[0] + 1), new ext_execif($condition, 'Ringing'));
}

/** Keep the transferer identity instead of the outbound CID on the consultation leg of DTMF/AMI attended transfers. */
function nethcti3_configure_attended_transfer_colp($ext) {
    $tag = 'nethvoice-atxfer-colp';
    $context = 'macro-user-callerid';
    $steps = $ext->_exts[$context][' s '] ?? [];
    if (in_array($tag, array_column($steps, 'tag'), true)) {
        return;
    }
    $commands = array_map(fn($step) => $step['cmd']->output(), $steps);
    $identity = array_search('ExecIf($["${REALCALLERIDNUM:1:2}" = ""]?Set(REALCALLERIDNUM=${CALLERID(number)}))', $commands, true);
    $callerid = array_search('Set(CALLERID(all)="${AMPUSERCIDNAME}" <${AMPUSERCID}>)', $commands, true);
    if ($identity === false || $callerid === false || $callerid < $identity) {
        error_log('NethCTI: Cannot find the Core identity steps of macro-user-callerid; skipping the attended transfer identity hook');
        return;
    }
    // The transferer device is in TRANSFERERNAME (e.g. PJSIP/201-00000012): resolve it before Core computes the
    // identity, so CALLERID, cnum/cnam and the connected line announced to the transferer follow the Core rules.
    $device = '${CUT(CUT(TRANSFERERNAME,/,2),-,1)}';
    $consultation = '$["${TRANSFERERNAME}" != "" & "${DB(DEVICE/' . $device . '/user)}" != ""]';
    $ext->splice($context, 's', (string) ($callerid + 1), new ext_execif($consultation, 'Set', '__NV_ATXFER_IDENTITY=${CALLERID(all)}'));
    $ext->splice($context, 's', (string) $identity, new ext_execif($consultation, 'Set', 'REALCALLERIDNUM=' . $device), $tag);
    $ext->splice($context, 's', (string) ($identity + 1), new ext_execif($consultation, 'Set', '__NV_ATXFER_TRANSFERER=${TRANSFERERNAME}'));
    $ext->splice($context, 's', (string) ($identity + 2), new ext_execif($consultation, 'Set', '__CONNECTED_LINE_SEND_SUB=nethvoice-atxfer-colp,s,1'));
    // Core makes Dial() ignore connected line updates on inbound calls (option I): on this leg the subroutine below
    // takes care of them, and the one carrying the original caller when the transfer completes before the answer
    // must reach the target.
    $ext->splice('macro-dial-one', 's', 'dial', new ext_execif($consultation, 'Set', 'D_OPTIONS=${STRREPLACE(D_OPTIONS,I)}'), $tag);
    // Connected line updates reaching the devices called by the consultation leg: the one mirroring the transferer
    // channel CALLERID (rewritten by macro-outbound-callerid) is replaced by the restored identity, any other one
    // (the original caller once the transfer completes) goes through untouched.
    $sub = 'nethvoice-atxfer-colp';
    $ext->add($sub, 's', '', new ext_gotoif('$["${CHANNEL(channeltype)}" = "Local"]', 'check'));
    $ext->add($sub, 's', '', new ext_gotoif('$["${DB(DEVICE/${CHANNEL(endpoint)}/user)}" = ""]', 'end'));
    $ext->add($sub, 's', 'check', new ext_execif('$["${CONNECTEDLINE(num)}" != "" & "${CONNECTEDLINE(num)}" = "${IMPORT(${NV_ATXFER_TRANSFERER},CALLERID(num))}"]', 'Set', 'CONNECTEDLINE(all,i)=${NV_ATXFER_IDENTITY}'));
    $ext->add($sub, 's', 'end', new ext_return());
}

function nethcti3_is_route_context($context) {
    return $context === 'outbound-allroutes' || strpos($context, 'outrt-') === 0;
}

function nethcti3_reaches_routes($ext, $context, $seen = []) {
    $seen[$context] = true;
    foreach ($ext->_includes[$context] ?? [] as $include) {
        $name = $include['include'];
        if (nethcti3_is_route_context($name) || (!isset($seen[$name]) && nethcti3_reaches_routes($ext, $name, $seen))) {
            return true;
        }
    }
    return false;
}

/** Return the contexts included by $context without the outbound routes, expanding the ones that include them. */
function nethcti3_internal_includes($ext, $context, &$seen = []) {
    $includes = [];
    foreach ($ext->_includes[$context] ?? [] as $include) {
        $name = $include['include'];
        if (nethcti3_is_route_context($name) || isset($seen[$name])) {
            continue;
        }
        $seen[$name] = true;
        if (nethcti3_reaches_routes($ext, $name)) {
            $includes = array_merge($includes, nethcti3_internal_includes($ext, $name, $seen));
        } else {
            $includes[] = $name;
        }
    }
    return $includes;
}

/** Send external transfer destinations through the transferer's profile, like the transferer's own calls (#7742). */
function nethcti3_configure_transfer_profile($ext) {
    $sub = 'func-nethvoice-transfer-context';
    if (isset($ext->_exts[$sub])) {
        return;
    }
    $dest = 'from-internal-xfer-dest';
    $dial = 'Dial(Local/${EXTEN}@from-internal-xfer/n,,${DIAL_OPTIONS})';
    $found = false;
    foreach ($ext->_exts[$dest] ?? [] as $extension => $steps) {
        foreach ($steps as $index => $step) {
            if ($step['cmd']->output() !== $dial) {
                continue;
            }
            // Keep Dial() right after the subroutine: the transferred leg CDR must still see a dial.
            $ext->_exts[$dest][$extension][$index]['cmd'] = new ext_dial('Local/${EXTEN}@${NETHVOICE_TRANSFER_CONTEXT}/n', ',${DIAL_OPTIONS}');
            $ext->splice($dest, trim($extension), (string) $index, new ext_gosub(1, 's', 'func-nethvoice-transfer-context', '${EXTEN}'));
            $found = true;
        }
    }
    if (!$found) {
        error_log('NethCTI: Cannot find the Core transfer destination dial; skipping the transfer profile hook');
        return;
    }

    // Destinations a transfer reaches without the outbound routes: these keep the transfer context.
    // from-internal-xfer (extensions.conf) includes from-internal-custom and from-internal-additional.
    $internal = 'nethvoice-xfer-internal';
    $ext->addInclude($internal, 'from-internal-custom');
    foreach (nethcti3_internal_includes($ext, 'from-internal-additional') as $include) {
        $ext->addInclude($internal, $include);
    }
    // FreePBX writes only the contexts that have extensions.
    $ext->add($internal, 'h', '', new ext_hangup());

    // ARG1: destination. The transferer is TRANSFERERNAME on attended transfers, BLINDTRANSFER on blind ones.
    $ext->add($sub, 's', '', new ext_set('NETHVOICE_TRANSFER_CONTEXT', 'from-internal-xfer'));
    $ext->add($sub, 's', '', new ext_gotoif('$[${DIALPLAN_EXISTS(' . $internal . ',${ARG1},1)}]', 'done'));
    $ext->add($sub, 's', '', new ext_set('LOCAL(transferer)', '${IF($["${TRANSFERERNAME}"!=""]?${TRANSFERERNAME}:${BLINDTRANSFER})}'));
    $ext->add($sub, 's', '', new ext_set('LOCAL(owner)', '${CUT(CUT(transferer,/,2),-,1)}'));
    $ext->add($sub, 's', '', new ext_gotoif('$["${owner}" = "" | "${DB(DEVICE/${owner}/user)}" = ""]', 'done'));
    $ext->add($sub, 's', '', new ext_gosub(1, 's', 'func-nethvoice-forward-context', '${owner}'));
    $ext->add($sub, 's', '', new ext_execif('$["${NETHVOICE_FORWARD_CONTEXT}" != "" & "${NETHVOICE_FORWARD_CONTEXT}" != "from-internal"]', 'Set', 'NETHVOICE_TRANSFER_CONTEXT=${NETHVOICE_FORWARD_CONTEXT}'));
    // Core 17 owns TRANSFER_CONTEXT, so blind transfers reach the Return On Transfer callback from here.
    // The callback context dials NETHVOICE_RINGBACK_CONTEXT and needs BLINDTRANSFER on its Local channel.
    $ext->add($sub, 's', 'done', new ext_gotoif('$["${BLINDTRANSFER}" = "" | "${ATTENDEDTRANSFER}" != "" | ${DIALPLAN_EXISTS(blindxfer_ringback,${ARG1},1)} = 0]', 'return'));
    $ext->add($sub, 's', '', new ext_set('_NETHVOICE_RINGBACK_CONTEXT', '${NETHVOICE_TRANSFER_CONTEXT}'));
    $ext->add($sub, 's', '', new ext_set('_BLINDTRANSFER', '${BLINDTRANSFER}'));
    $ext->add($sub, 's', '', new ext_set('NETHVOICE_TRANSFER_CONTEXT', 'blindxfer_ringback'));
    $ext->add($sub, 's', 'return', new ext_return());
}

function nethcti3_get_config_late($engine) {
    global $ext;
    global $amp_conf;
    global $db;
    switch($engine) {
        case "asterisk":
            nethcti3_configure_forward_identity($ext);
            nethcti3_configure_transfer_profile($ext);

            /* get featurecodes */
            $query='SELECT featurename,IF(customcode IS NULL OR customcode = "",defaultcode,customcode) as defaultcode FROM featurecodes WHERE ( modulename="nethcti3" OR modulename="donotdisturb" ) AND ( featurename="que_toggle") AND enabled="1"';
            $featurecodes = array();
            foreach ($db->getAll($query) as $feature) {
                $featurecodes[$feature[0]] = $feature[1];
            }
            /* Use main extension on login/logout/pause if que_toggle is enabled */
            if (!empty(\FreePBX::Queues()->listQueues()) && isset($featurecodes['que_toggle']) && $featurecodes['que_toggle'] != '') {
                $ext->splice('app-queue-toggle', 's', 'start', new ext_setvar('QUEUEUSER', '${IF($[${LEN(${DB(AMPUSER/${AMPUSER}/accountcode)})}>0]?${DB(AMPUSER/${AMPUSER}/accountcode)}:${QUEUEUSER})}'),'mainext',4);

                $ext->replace('app-all-queue-toggle', 's', '4', new ext_agi('queue_devstate.agi,getall,${QUEUEUSER}'));
                $ext->replace('app-all-queue-toggle', 's', '17', new ext_execif('$["${QUEUESTAT}"="LOGGEDOUT"]', 'SayDigits', '${QUEUEUSER}'));
                $ext->splice('app-all-queue-toggle', 's', 'start', new ext_setvar('QUEUEUSER', '${IF($[${LEN(${DB(AMPUSER/${AMPUSER}/accountcode)})}>0]?${DB(AMPUSER/${AMPUSER}/accountcode)}:${AMPUSER})}'),'mainext',3);

                $ext->splice('macro-toggle-del-agent', 's', '1', new ext_noop('Main Extension'),'mainext',1);
                $ext->splice('macro-toggle-del-agent', 's', 'mainext', new ext_setvar('QUEUEUSER', '${IF($[${LEN(${DB(AMPUSER/${AMPUSER}/accountcode)})}>0]?${DB(AMPUSER/${AMPUSER}/accountcode)}:${QUEUEUSER})}'),'mainext2',2);

                $ext->splice('macro-toggle-add-agent', 's', 'invalid', new ext_setvar('QUEUEUSER', '${IF($[${LEN(${DB(AMPUSER/${AMPUSER}/accountcode)})}>0]?${DB(AMPUSER/${AMPUSER}/accountcode)}:${QUEUEUSER})}'),'mainext',-7);

                $ext->splice('app-queue-pause-toggle', 's', 'start', new ext_setvar('QUEUEUSER', '${IF($[${LEN(${DB(AMPUSER/${AMPUSER}/accountcode)})}>0]?${DB(AMPUSER/${AMPUSER}/accountcode)}:${QUEUEUSER})}'),'mainext',4);

                $ext->replace('app-all-queue-pause-toggle', 's', '4', new ext_agi('queue_devstate.agi,toggle-pause-all,${QUEUEUSER}'));
                $ext->splice('app-all-queue-pause-toggle', 's', 'start', new ext_setvar('QUEUEUSER', '${IF($[${LEN(${DB(AMPUSER/${AMPUSER}/accountcode)})}>0]?${DB(AMPUSER/${AMPUSER}/accountcode)}:${AMPUSER})}'),'mainext',3);
            }
            if (!isset($amp_conf['ATX_CID_OVERRIDE']) || $amp_conf['ATX_CID_OVERRIDE'] == 1) {
                $ext->splice('macro-dial-one','s','dial', new ext_execif('$["${DB(AMPUSER/${ARG3}/cidname)}" != "" && "${DB(AMPUSER/${CALLERID(num)}/cidname)}" = "" && "${ATTENDEDTRANSFER}" != "" && "${DB(AMPUSER/${FROMEXTEN}/cidname)}" != ""]', 'Set', 'CALLERID(num)=${DB(AMPUSER/${FROMEXTEN}/cidnum)}'),'',-1);
                $ext->splice('macro-dial-one','s','dial', new ext_execif('$["${DB(AMPUSER/${CALLERID(num)}/cidname)}" != "" && "${ATTENDEDTRANSFER}" != ""]', 'Set', 'CALLERID(name)=${DB(AMPUSER/${CALLERID(num)}/cidname)}'),'',-1);
                nethcti3_configure_attended_transfer_colp($ext);
            }
            $nethcti3 = \FreePBX::Nethcti3();
            $trunks = FreePBX::Core()->listTrunks();
            $add_unset_topos = false;
            $add_unset_istrunk = false;
            foreach ($trunks as $trunk) {
                try {
                    /*Add isTrunk = 1 header to VoIP trunks that doesn't require SRTP encryption*/
                    $disable_srtp_header = $nethcti3->getConfig('disable_srtp_header', $trunk['trunkid']);
                    if ($disable_srtp_header==1) {
                        $ext->splice('macro-dialout-trunk', 's', 'gocall', new ext_execif('$["${DIAL_TRUNK}" = "' . $trunk['trunkid'] . '"]', 'Set', '__FROMMACRODIALOUTTRUNK=1'),'',6);
                        $ext->splice('macro-dialout-trunk', 's', 'gocall', new ext_gosubif('$["${DIAL_TRUNK}" = "' . $trunk['trunkid'] . '"]', 'func-set-sipheader,s,1', false, 'isTrunk,1'),'',6);
                        $add_unset_istrunk = true;
                    }
                    /*Add topos=0 header to voip trunks with disabled TOPOS for compatibility*/
                    $disable_topos_header = $nethcti3->getConfig('disable_topos_header', $trunk['trunkid']);
                    if ($disable_topos_header==1) {
                        $ext->splice('macro-dialout-trunk', 's', 'gocall', new ext_gosubif('$["${DIAL_TRUNK}" = "' . $trunk['trunkid'] . '"]', 'func-set-sipheader,s,1', false, 'topos,0'),'',6);
                        $add_unset_topos = true;
                    }
                } catch (Exception $e) {
                    error_log('Error adding additional headers to trunk: '.$e->getMessage());
                }
            }
            /* unset topos header for calls to local extensions */
            if ($add_unset_topos) {
                $ext->splice('macro-dial-one', 's', 'setexttocall', new ext_gosub(1,'s','func-set-sipheader', 'topos,unset'), '', 1);
            }
        /* Add isTrunk for non encrypted extensions */
        // extensions with encryption disabled on wizard
        $sql = "SELECT extension FROM rest_devices_phones WHERE srtp = 0 AND type = 'physical'";
        $stmt = $db->prepare($sql);
        $stmt->execute();
        $res = $stmt->fetchAll(\PDO::FETCH_ASSOC);
        $no_srtp_extensions = array_column($res, 'extension');
        // add FROMMACRODIALONE variable before the Dial() in macro-dial-one
        $ext->splice('macro-dial-one', 's', 'dial', new ext_setvar('__FROMMACRODIALONE','1'), '',0);
        $ext->splice('macro-dial-one', 's', 'dial', new ext_setvar('__FROMMACRODIALOUTTRUNK','0'), '',0);
        if (!empty($no_srtp_extensions)) {
            // Only apply the extension SRTP guardrails to extension legs, never to outbound trunk legs.
            $ext->splice('func-apply-sipheaders', 's', '', new ext_gosubif('$["${FROMMACRODIALONE}" = "1" & "${FROMMACRODIALOUTTRUNK}" != "1" & x${REGEX("^(' . implode('|', $no_srtp_extensions) . ')$" ${CALLERID(num)})}x = x1x]', 'func-set-sipheader,s,1', false, 'isTrunk,1'), '',2);
            $ext->splice('func-apply-sipheaders', 's', '', new ext_gosubif('$["${FROMMACRODIALONE}" = "1" & "${FROMMACRODIALOUTTRUNK}" != "1" & x${REGEX("^(' . implode('|', $no_srtp_extensions) . ')$" ${CALLERID(num)})}x = x0x]', 'func-set-sipheader,s,1', false, 'isTrunk,unset'), '',3);
        } else {
            // Clear inherited trunk headers even when every extension uses SRTP.
            $ext->splice('func-apply-sipheaders', 's', '', new ext_gosubif('$["${FROMMACRODIALONE}" = "1" & "${FROMMACRODIALOUTTRUNK}" != "1"]', 'func-set-sipheader,s,1', false, 'isTrunk,unset'), '',2);
        }

        /* Add inboundlookup agi for each inbound routes*/
        $dids = FreePBX::Core()->getAllDIDs();
        if (!empty($dids)) {
            $ext->splice('macro-user-callerid', 's','cnum', new ext_gotoif('$["${CDR(cnam)}" != ""]', 'cnum'),"",-2);
            foreach($dids as $did) {
                $exten = trim($did['extension']);
                $cidnum = trim($did['cidnum']);
                if ($cidnum != '' && $exten == '') {
                    $exten = 's';
                    $pricid = ($did['pricid']) ? true:false;
                } else if (($cidnum != '' && $exten != '') || ($cidnum == '' && $exten == '')) {
                    $pricid = true;
                } else {
                    $pricid = false;
                }
                $context = ($pricid) ? "ext-did-0001":"ext-did-0002";
                if (function_exists('empty_freepbx')) {
                    $exten = (empty_freepbx($exten)?"s":$exten);
                } else {
                    $exten = (empty($exten)?"s":$exten);
                }
                $exten = $exten.(empty($cidnum)?"":"/".$cidnum); //if a CID num is defined, add it
                $ext->splice($context, $exten, 'did-cid-hook', new ext_agi('/var/lib/asterisk/agi-bin/lookup.php,in,${CALLERID(number)}'),"inbound-lookup",1);
                $ext->splice($context, $exten, 'inbound-lookup', new ext_setvar('__REAL_CNAM','${CDR(cnam)}'),"",1);
                $ext->splice($context, $exten, 'inbound-lookup', new ext_setvar('__REAL_CCOMPANY','${CDR(ccompany)}'),"",1);
            }
        }
        /* Add outboundlookup to outbound routes*/
        $routes = core_routing_list();
        if (!empty($routes)) {
            foreach (core_routing_list() as $route) {
                $routetrunks = core_routing_getroutetrunksbyid($route['route_id']);
                if (!empty($routetrunks)) {
                    $ext->splice('macro-dialout-trunk', 's','customtrunk', new ext_agi('/var/lib/asterisk/agi-bin/lookup.php,out,${DIAL_NUMBER},${DB(AMPUSER/${AMPUSER}/cidname)}'),"",-4);
                    break;
                }
            }
        }
        /*Add name resolution between extensions*/
        $userlist = core_users_list();
        if (is_array($userlist)) {
            foreach($userlist as $item) {
                $exten = \FreePBX::Core()->getUser($item[0]);
                $ext->splice('ext-local', $exten['extension'], '', new ext_set('CDR(cnam)','${IF($["${CDR(cnam)}" = ""]?${DB(AMPUSER/${AMPUSER}/cidname)}:${CDR(cnam)})}'));
                $ext->splice('ext-local', $exten['extension'], '', new ext_set('AMPUSER','${IF($["${AMPUSER}" = ""]?${CALLERID(number)}:${AMPUSER})}'));
                $ext->splice('ext-local', $exten['extension'], '', new ext_set('CDR(dst_cnam)','${DB(AMPUSER/'.$exten['extension'].'/cidname)}'));
            }
        }
        /* ADD lookup for queue agent calls */
        if (function_exists('queues_list') and count(queues_list(true)) > 0 ) {
            $sql = "SELECT LENGTH(extension) as len FROM users GROUP BY len";
            $sth = FreePBX::Database()->prepare($sql);
            $sth->execute();
            $rows = $sth->fetchAll(\PDO::FETCH_ASSOC);
            foreach($rows as $row) {
                $ext->splice("from-queue-exten-only", '_'.str_repeat('X',$row['len']), 'checkrecord', new ext_set('CDR(cnum)','${CALLERID(num)}'),"cnum");
                $ext->splice("from-queue-exten-only", '_'.str_repeat('X',$row['len']), 'checkrecord', new ext_set('CDR(cnam)','${REAL_CNAM}'),"cnam");
                $ext->splice("from-queue-exten-only", '_'.str_repeat('X',$row['len']), 'checkrecord', new ext_set('CDR(ccompany)','${REAL_CCOMPANY}'),"ccompany");
            }
        }
        /*Execute custom agi when extension rings*/
        if (!empty($_ENV['NETHCTI_CDR_SCRIPT_EXTENSION_RING'])) {
            $context = 'macro-dial-one';
            $exten = 's';
            $agi_cmd = [
                $_ENV['NETHCTI_CDR_SCRIPT_EXTENSION_RING'],
                '${CDR(src)}', # source
                '${CDR(channel)}', # channel
                '', # endtime
                '', # duration
                '${CDR(amaflags)}', # amaflags
                '${CDR(uniqueid)}', # uniqueid
                '${CDR(cnum)}', # callerid
                '${CDR(uniqueid)}', # starttime
                '', # answertime
                '', # destination
                '', # disposition
                '${CDR(lastapp)}', # lastapplication
                '', # billableseconds
                '${CDR(dcontext)}', # destinationcontext
                '${CDR(dstchannel)}', # destinationchannel
                '${CDR(accountcode)}', # accountcode
                '${CDR(cnam)}', # caller name
                '${CDR(dst_cnum)}', # called number
                '${CDR(dst_cnam)}', # called name
                '${EXTTOCALL}' # extension to call
            ];
            $ext->splice($context, $exten, "dial", new ext_agi(join(',',$agi_cmd)),'nethcti-cdr-script-extension-ring',0);
        }
        /*Off-Hour*/
        $ext->add('nethvoice-offhour-voicemail', 's', '', new ext_gosub(1, 's', 'macro-vm', '${NETHVOICE_OFFHOUR_MAILBOX},NOMESSAGE'));
        $ext->add('nethvoice-offhour-voicemail', 's', '', new ext_hangup());
        $routes = FreePBX::Core()->getAllDIDs();
        foreach ($routes as $did) {
            /*add off-hour agi for each inbound routes*/
            if($did['extension'] && $did['cidnum'])
                $exten = $did['extension']."/".$did['cidnum'];
            else if (!$did['extension'] && $did['cidnum'])
                $exten = "s/".$did['cidnum'];
            else if ($did['extension'] && !$did['cidnum'])
                $exten = $did['extension'];
            else if (!$did['extension'] && !$did['cidnum'])
                $exten = "s";

            if (($did['cidnum'] != '' && $did['extension'] != '') || ($did['cidnum'] == '' && $did['extension'] == '')) {
                $pricid = true;
            } else {
                $pricid = false;
            }
            $context = ($pricid) ? "ext-did-0001":"ext-did-0002";
            $ext->splice($context, $exten, "did-cid-hook", new ext_userevent('CallIn', 'value: ${FROM_DID}'),'cti-event',2);
            $ext->splice($context, $exten, "did-cid-hook", new ext_agi('offhour.php,'.$did['cidnum'].','.$did['extension']),'offhour',3);
            /*Execute custom agi when call arrives*/
            if (!empty($_ENV['NETHCTI_CDR_SCRIPT_CALL_IN'])) {
                # inser agi before exten => s,n(hangup),Hangup
                $agi_cmd = [
                    $_ENV['NETHCTI_CDR_SCRIPT_CALL_IN'],
                    '${CDR(src)}', # source
                    '${CDR(channel)}', # channel
                    '', # endtime
                    '', # duration
                    '${CDR(amaflags)}', # amaflags
                    '${CDR(uniqueid)}', # uniqueid
                    '${CDR(cnum)}', # callerid
                    '${CDR(uniqueid)}', # starttime
                    '', # answertime
                    '', # destination
                    '', # disposition
                    '${CDR(lastapp)}', # lastapplication
                    '', # billableseconds
                    '${CDR(dcontext)}', # destinationcontext
                    '${CDR(dstchannel)}', # destinationchannel
                    '${CDR(accountcode)}', # accountcode
                    '${CDR(cnam)}', # caller name
                    '${CDR(dst_cnum)}', # called number
                    '${CDR(dst_cnam)}', # called name
                ];
                $ext->splice($context, $exten, "did-cid-hook", new ext_agi(join(',',$agi_cmd)),'nethcti-cdr-script-call-in',3);
            }
        }
        /*Execute custom agi on call hangup*/
        if (!empty($_ENV['NETHCTI_CDR_SCRIPT'])) {
            # inser agi before exten => s,n(hangup),Hangup
            $agi_cmd = [
                $_ENV['NETHCTI_CDR_SCRIPT'],
                '${CDR(src)}', # source
                '${CDR(channel)}', # channel
                '${EPOCH}', # endtime
                '${CDR(duration)}', # duration
                '${CDR(amaflags)}', # amaflags
                '${CDR(uniqueid)}', # uniqueid
                '${CDR(cnum)}', # callerid
                '${CDR(uniqueid)}', # starttime
                '$[${EPOCH} - ${CDR(billsec)}]', # answertime
                '${CONNECTEDLINE(num)}', # destination
                '${CDR(disposition)}', # disposition
                '${CDR(lastapp)}', # lastapplication
                '${CDR(billsec)}', # billableseconds
                '${CDR(dcontext)}', # destinationcontext
                '${CDR(dstchannel)}', # destinationchannel
                '${CDR(accountcode)}', # accountcode
                '${CDR(cnam)}', # caller name
                '${CDR(dst_cnum)}', # called number
                '${CDR(dst_cnam)}', # called name
            ];
            $ext->splice('macro-hangupcall', 's', 'hangup', new ext_agi(join(',',$agi_cmd)),'nethcti-cdr-script');
        }
        /* Change SIP response for unregistered extensions #7321*/
        $ext->replace('macro-exten-vm', '_s-!', '4', new extension('HangUp(20)'));
        /* Add Answer() and Ringing() to macro-dial-one on call forwarding #7321*/
        nethcti3_configure_forward_progress($ext);
        break;
    }

    // Write cti configuration file
    include_once('/var/www/html/freepbx/rest/lib/libCTI.php');
    $nethcti3 = \FreePBX::Nethcti3();

    /*
    *    Write user configuration json
    */
    try {
        $json = array();
        $users = \FreePBX::create()->Userman->getAllUsers();
        $dbh = \FreePBX::Database();
        $freepbxVoicemails = \FreePBX::Voicemail()->getVoicemail();
        $enabledVoicemails = !empty($freepbxVoicemails['default']) ? array_keys($freepbxVoicemails['default']) : array();
        $hostnameParts = explode('.', gethostname(), 2);
        $domainName = end($hostnameParts);
        $enableJanus = false;

        foreach ($users as $user) {
            try {
                if ($user['default_extension'] !== 'none') {

                    // Retrieve profile id and mobile
                    $stmt = $dbh->prepare('SELECT profile_id,mobile FROM rest_users WHERE user_id = ?');
                    $stmt->execute(array($user['id']));
                    $profileRes = $stmt->fetch(\PDO::FETCH_ASSOC);

                    // Skip user if he doesn't have a profile associated
                    if (!is_array($profileRes) || empty($profileRes['profile_id'])) {
                        continue;
                    }

                    $endpoints = array(
                        'mainextension' => (array($user['default_extension'] => (object)array()))
                    );

                    // Retrieve physical extensions
                    $stmt = $dbh->prepare('SELECT extension, type, web_user, web_password, mac FROM rest_devices_phones WHERE user_id = ?');
                    $stmt->execute(array($user['id']));
                    $res = $stmt->fetchAll();

                    $extensions = array();
                    if (count($res) > 0) {
                        foreach ($res as $e) {
                            if ($e['type'] === 'temporaryphysical') {
                                $e['type'] = 'physical';
                            }
                            $settings = array(
                                'type' => $e['type']
                            );

                            if ($e['type'] === 'physical') {
                                if (!is_null($e['web_user']) && !is_null($e['web_password'])) {
                                    $settings['web_user'] = $e['web_user'];
                                    $settings['web_password'] = $e['web_password'];
                                } else {
                                    $settings['web_user'] = 'admin';
                                    $settings['web_password'] = 'admin';
                                }
                                $settings['mac'] = $e['mac'];
                            } else if ($e['type'] === 'webrtc' || $e['type'] === 'mobile' || $e['type'] === 'nethlink') {
                                // Retrieve webrtc sip credentials
                                $stmt = $dbh->prepare('SELECT data FROM sip WHERE keyword IN ("account", "secret") AND id = ?');
                                $stmt->execute(array($e['extension']));
                                $sipres = $stmt->fetchAll();

                                if (count($sipres) >= 2 && !empty($sipres[0]['data']) && !empty($sipres[1]['data'])) {
                                    $settings['user'] = $sipres[0]['data'];
                                    $settings['password'] = $sipres[1]['data'];
                                } else {
                                    continue;
                                }
                                $enableJanus = true;
                            }

                            $extensions[$e['extension']] = (object)$settings;
                        }

                    }
                    $endpoints['extension'] = (object)$extensions;

                    // Set voicemail
                    if (in_array($user['default_extension'], $enabledVoicemails)) {
                        $endpoints['voicemail'] = array($user['default_extension'] => (object)array());
                    }

                    // Set email
                    $endpoints['email'] = ($user['email'] ? array($user['email'] => (object) array()) : (object)array());
                    $endpoints['jabber'] = array($user['username']."@".$domainName => (object)array());

                    // Set cellphone
                    $endpoints['cellphone'] = ($profileRes['mobile'] ? array($profileRes['mobile'] => (object) array()) : (object)array());

                    // Join configuration
                    $userJson = array(
                        'name' => $user['displayname'],
                        'firstname' => isset($user['fname']) ? (string)$user['fname'] : '',
                        'lastname' => isset($user['lname']) ? (string)$user['lname'] : '',
                        'endpoints' => $endpoints,
                        'profile_id' => (string) $profileRes['profile_id']
                    );

                    $json[preg_replace('/@[\.a-zA-Z0-9]*/','',$user['username'])] = $userJson;
                    // error_log(print_r($user, true));
                }
            } catch (Exception $e) {
                error_log($e->getMessage());
            }
        }

        // Write users.json configuration file: an object also without users
        // ([] is refused by nethcti-middleware, which then keeps the users it
        // loaded before, e.g. those of the previous user domain)
        $res = $nethcti3->writeCTIConfigurationFile('/users.json', empty($json) ? new \stdClass() : $json);

        if ($res === FALSE) {
            error_log('fail to write users config');
        }

        // Write operator.json configuration file
        $out = [];
        $results = getCTIGroups();
        if ($results === false) {
            error_log('Failed to load CTI groups for operator config');
            $results = [];
        }
        foreach ($results as $r) {
            $out[$r['name']][] = $r['username'];
        }
        $final['groups'] = $out;
        // Write operator.json configuration file
        $res = $nethcti3->writeCTIConfigurationFile('/operator.json',$final);
        if ($res === FALSE) {
            error_log('fail to write operator config');
        }

        /*
        *    Write permissions json
        */
        $out = [];
        $results = getCTIPermissionProfiles(false,true,false);
        if ($results === false) {
            error_log('Failed to load CTI profiles for profiles config');
            $results = [];
        }
        foreach ($results as $r) {
            // Add oppanel waiting queue
            if ($r['macro_permissions']['operator_panel']['value']) {
                $r['macro_permissions']['operator_panel']['permissions'][] = array('name' => 'waiting_queue_'.$r['id'], 'value' => true);
            }

            $r['id'] = (string) $r['id'];
            foreach ($r['macro_permissions'] as $macroPermissionName => $macroPermission) {
                foreach ($macroPermission['permissions'] as $permissionIndex => $permission) {
                    if (isset($permission['id'])) {
                        $r['macro_permissions'][$macroPermissionName]['permissions'][$permissionIndex]['id'] = (string) $permission['id'];
                    }
                }
            }
            if (isset($r['outbound_routes_permissions'])) {
                foreach ($r['outbound_routes_permissions'] as $routeIndex => $routePermission) {
                    if (isset($routePermission['route_id'])) {
                        $r['outbound_routes_permissions'][$routeIndex]['route_id'] = (string) $routePermission['route_id'];
                    }
                }
            }

            $out[$r['id']] = $r;
        }

        // Write profiles.json configuration file
        $res = $nethcti3->writeCTIConfigurationFile('/profiles.json',$out);
        if ($res === FALSE) {
            error_log('fail to write profiles config');
        }

        /*
        *    Write cti configuration in ast_objects.json: trunks, queues
        */
        $obj = new \stdClass();
        $obj->trunks = $nethcti3->getTrunksConfiguration();
        $obj->queues = $nethcti3->getQueuesConfiguration();
        $obj->feature_codes = $nethcti3->getFeaturecodesConfiguration();
        $obj->transfer_context = $nethcti3->getTransferContext();
        $res = $nethcti3->writeCTIConfigurationFile('/ast_objects.json',$obj);
        if ($res === FALSE) {
            error_log('fail to write trunks config');
        }

        // write streaming.json and the video gateway (MediaMTX) configuration
        nethcti3_write_streaming_config($nethcti3);

        // Write recallonbusy.json configuration file
        $out = [];
        global $astman;
        try {
            $defaultROB = \FreePBX::Recallonbusy()->getConfig('default');
        } catch (Exception $e) {
            $defaultROB = 'disabled';
        }

        foreach ($users as $user) {
            if ($user['default_extension'] !== 'none') {
                $enabled = $astman->database_get("ROBconfig",$user['default_extension']);
                $enabled = !empty($enabled) ? $enabled : $defaultROB;
                $out[$user['username']]['recallonbusy'] = $enabled;
            }
        }

        $res = $nethcti3->writeCTIConfigurationFile('/recallonbusy.json',(object) $out);
        if ($res === FALSE) {
            error_log('fail to write recallonbusy config');
        }

        // Generate nethvoice report based on NethCTI configuration
        nethvoice_report_config();

    // Convert /etc/asterisk symlinks to file copied
    if (file_exists('/var/lib/asterisk/bin/symlink2copies.sh')) {
            system("/var/lib/asterisk/bin/symlink2copies.sh");
    }

        //Reload CTI
        system("/var/www/html/freepbx/rest/lib/ctiReloadHelper.sh > /dev/null 2>&1 &");
    } catch (Exception $e) {
        error_log($e->getMessage());
    }
}

/*
 * Video sources: /etc/nethcti/streaming.json for nethcti-server and
 * /etc/mediamtx/mediamtx.yml for the RTSP to WebRTC gateway. Both files are
 * regenerated at every reload, so a restored or cloned instance needs no
 * extra step.
 */
function nethcti3_write_streaming_config($nethcti3) {
    include_once('/var/www/html/freepbx/rest/lib/libStreaming.php');
    include_once('/var/www/html/freepbx/rest/lib/libDoorPhones.php');
    try {
        // Sources created from a door phone follow its current password
        door_phone_sync_sources(FreePBX::Database());
    } catch (Throwable $e) {
        error_log('Failed to update the door phone passwords of the video sources: ' . $e->getMessage());
    }
    try {
        $sources = streaming_load_sources(FreePBX::Database());
    } catch (Exception $e) {
        error_log('Failed to load CTI streaming config: ' . $e->getMessage());
        return;
    }

    $res = $nethcti3->writeCTIConfigurationFile('/streaming.json', (object) streaming_cti_config($sources));
    if ($res === FALSE) {
        error_log('fail to write streaming config');
    }

    require('/var/www/html/freepbx/rest/config.inc.php');
    $gateway = $config['streaming_gateway'] ?? [];
    $settings = streaming_gateway_settings($gateway);
    $path = (string) ($gateway['config_path'] ?? '/etc/mediamtx/mediamtx.yml');
    if ($settings === null) {
        error_log('video gateway ports are not allocated: ' . $path . ' not written');
        return;
    }
    // The file contains the device passwords: readable only by asterisk,
    // the user of both FreePBX and the gateway container.
    if (!streaming_write_file_atomic($path, streaming_mediamtx_config($sources, $settings), 0640, 'asterisk')) {
        error_log('fail to write video gateway config ' . $path);
    }
}

function nethcti3_get_config_early($engine) {
    include_once('/var/www/html/freepbx/rest/lib/libCTI.php');
    global $amp_conf;
    global $db;

    enableHotelServicesForCTIProfiles();

    $pjsip = \FreePBX::Core()->getDriver('pjsip');
    $trunks = FreePBX::Core()->listTrunks();
    foreach ($trunks as $trunk) {
        $pjsip_trunk_stmt = $pjsip
            ? $db->prepare('SELECT keyword, data FROM pjsip WHERE id = ? AND keyword IN ("registration", "sip_server", "trunk_name", "outbound_proxy", "authentication")')
            : null;
        if ($pjsip_trunk_stmt && $trunk['tech'] === 'pjsip') {
            $pjsip_trunk_stmt->execute([$trunk['trunkid']]);
            $pjsip_trunk = array_column($pjsip_trunk_stmt->fetchAll(\PDO::FETCH_ASSOC), 'data', 'keyword');
            if (($pjsip_trunk['registration'] ?? '') === 'none'
                && !empty($pjsip_trunk['trunk_name'])
                && !empty($pjsip_trunk['sip_server'])
                && !empty($pjsip_trunk['outbound_proxy'])
                && ($pjsip_trunk['authentication'] === 'none' || $pjsip_trunk['authentication'] === 'outbound' || $pjsip_trunk['authentication'] === 'off')
                && preg_match('/^sip:'. preg_quote($_ENV['PROXY_IP'], '/') .':'. preg_quote($_ENV['PROXY_PORT'], '/') .';lr$/', $pjsip_trunk['outbound_proxy'])) {
                // Resolve the complete address set each time FreePBX generates the configuration.
                $host = $pjsip_trunk['sip_server'];
                $records = @socket_addrinfo_lookup($host, null, ['ai_socktype' => SOCK_DGRAM]);
                if (!$records) {
                    error_log("Cannot resolve SIP server $host for trunk " . $pjsip_trunk['trunk_name']);
                    continue;
                }

                $addresses = [];
                foreach ($records as $record) {
                    $address = socket_addrinfo_explain($record)['ai_addr'];
                    $addresses[] = $address['sin_addr'] ?? $address['sin6_addr'];
                }
                $addresses = array_unique($addresses);
                sort($addresses, SORT_STRING);
                $pattern = implode('|', array_map(static fn($ip) => preg_quote($ip, '/'), $addresses));
                $pjsip->addIdentify($pjsip_trunk['trunk_name'], 'match_header', "X-Forwarded-For: /^($pattern)$/");
            }
        }
    }

    // Call Tancredi API to set variables that needs to be set on FreePBX retrieve conf
    // get featurecodes
    $dbh = FreePBX::Database();
    $sql = 'SELECT modulename,featurename,defaultcode,customcode FROM featurecodes';
    $stmt = $dbh->prepare($sql);
    $stmt->execute(array());
    $res = $stmt->fetchAll(\PDO::FETCH_ASSOC);
    $featurecodes = array();
    foreach ($res as $featurecode) {
        $featurecodes[$featurecode['modulename'].$featurecode['featurename']] = (!empty($featurecode['customcode'])?$featurecode['customcode']:$featurecode['defaultcode']);
    }

    /***********
    * Defaults *
    ************/
    $variables = array();

    //featurcodes
    $variables['cftimeouton'] = $featurecodes['callforwardcfuon'] ?? '';
    $variables['cftimeoutoff'] = $featurecodes['callforwardcfuoff'] ?? '';
    $variables['cfbusyoff'] = $featurecodes['callforwardcfboff'] ?? '';
    $variables['cfbusyon'] = $featurecodes['callforwardcfbon'] ?? '';
    $variables['cfalwaysoff'] = $featurecodes['callforwardcfoff'] ?? '';
    $variables['cfalwayson'] = $featurecodes['callforwardcfon'] ?? '';
    $variables['dndoff'] = $featurecodes['donotdisturbdnd_off'] ?? '';
    $variables['dndon'] = $featurecodes['donotdisturbdnd_on'] ?? '';
    $variables['dndtoggle'] = $featurecodes['donotdisturbdnd_toggle'] ?? '';
    $variables['call_waiting_off'] = $featurecodes['callwaitingcwoff'] ?? '';
    $variables['call_waiting_on'] = $featurecodes['callwaitingcwon'] ?? '';
    $variables['pickup_direct'] = $featurecodes['corepickup'] ?? '';
    $variables['pickup_group'] = $featurecodes['corepickupexten'] ?? '';
    $variables['queuetoggle'] = $featurecodes['queuesque_toggle'] ?? '';

    // FreePBX settings
    $variables['cftimeout'] = $amp_conf['CFRINGTIMERDEFAULT'] ?? '';

    /*********************
    * Extension specific *
    *********************/
    $sql = 'SELECT userman_users.username as username,
                userman_users.default_extension as mainextension,
                rest_devices_phones.mac,
                rest_devices_phones.extension,
                rest_devices_phones.secret,
                rest_devices_phones.web_password,
                rest_users.profile_id
            FROM
                rest_devices_phones JOIN userman_users ON rest_devices_phones.user_id = userman_users.id
                LEFT JOIN rest_users ON rest_devices_phones.user_id = rest_users.user_id
            WHERE rest_devices_phones.type = "physical"';
    $stmt = $dbh->prepare($sql);
    $stmt->execute(array());
    $extdata = $stmt->fetchAll(\PDO::FETCH_ASSOC);

    // Get CTI profile permissions, indexed by profile id: the list returned by
    // getCTIPermissionProfiles() is numbered from 0, not by profile id
    $permissions = array();
    $profiles = getCTIPermissionProfiles(false,true,true);
    if (is_array($profiles)) {
        foreach ($profiles as $profile) {
            $permissions[$profile['id']] = $profile;
        }
    }

    $tancrediUrl = 'http://127.0.0.1:'.getenv('TANCREDIPORT').'/tancredi/api/v1/';

    // Get Tancredi authentication variables
    include_once '/var/www/html/freepbx/rest/config.inc.php';
    $user = 'admin';
    $secret = $config['settings']['secretkey'];

    $stmt = $dbh->prepare("SELECT * FROM ampusers WHERE sections LIKE '%*%' AND username = ?");
    $stmt->execute(array($user));
    $user = $stmt->fetchAll();
    if (empty($user)) {
        error_log('Failed to find the FreePBX admin user for Tancredi configuration');
        return;
    }
    $password_sha1 = $user[0]['password_sha1'];
    $username = $user[0]['username'];
    $secretkey = sha1($username . $password_sha1 . $secret);

    // loop for each physical device
    foreach ($extdata as $ext) {
        $extension = $ext['extension'];
        $mainextension = $ext['mainextension'];

        $deviceMac = $ext['mac'] ?? '';
        if ($deviceMac === '') {
            continue;
        }

        // Get extension sip parameters
        $sql = 'SELECT keyword,data FROM sip WHERE id = ?';
        $stmt = $dbh->prepare($sql);
        $stmt->execute(array($extension));
        $res = $stmt->fetchAll(\PDO::FETCH_ASSOC);
        $sip = array();
        foreach ($res as $value) {
            $sip[$value['keyword']] = $value['data'];
        }

        $user_variables = array();
        $user_variables['account_extension_1'] = $extension;

        // Set dnd and fwd permission from CTI permissions if they exists
        $user_variables['account_dnd_allow_1'] = '1';
        $user_variables['account_fwd_allow_1'] = '1';
        if (array_key_exists('profile_id',$ext)
            && is_array($permissions)
            && array_key_exists($ext['profile_id'],$permissions)
            && array_key_exists('macro_permissions',$permissions[$ext['profile_id']])
            && array_key_exists('settings',$permissions[$ext['profile_id']]['macro_permissions'])
            && array_key_exists('permissions',$permissions[$ext['profile_id']]['macro_permissions']['settings']))
        {
            // Same rule as the CTI authorization: DND and call forward are
            // allowed only when the Settings macro permission is enabled too
            $settings = $permissions[$ext['profile_id']]['macro_permissions']['settings'];
            $settingsEnabled = !empty($settings['value']);
            if (!$settingsEnabled) {
                $user_variables['account_dnd_allow_1'] = '';
                $user_variables['account_fwd_allow_1'] = '';
            }
            foreach ($settings['permissions'] as $permission) {
                if ($permission['name'] == 'dnd') {
                    $user_variables['account_dnd_allow_1'] = ($settingsEnabled && $permission['value']) ? '1' : '';
                } elseif ($permission['name'] == 'call_forward') {
                    $user_variables['account_fwd_allow_1'] = ($settingsEnabled && $permission['value']) ? '1' : '';
                }
            }
        }
        // srtp
        $sql = 'SELECT srtp FROM rest_devices_phones WHERE extension = ?';
        $stmt = $dbh->prepare($sql);
        $stmt->execute(array($extension));
        $res = $stmt->fetch(\PDO::FETCH_ASSOC);
        if (!empty($res) && !empty($res['srtp']) && $res['srtp'] == 1) {
            $user_variables['account_encryption_1'] = '1';
        } else {
            $user_variables['account_encryption_1'] = '';
        }

        if (array_key_exists('callerid', $sip)) {
            $user_variables['account_display_name_1'] = preg_replace('/<[0-9]*>$/', "<$mainextension>", $sip['callerid']);
        } else {
            $user_variables['account_display_name_1'] = "<$mainextension>";
        }

        $user_variables['account_username_1'] = $extension;
        $user_variables['account_password_1'] = $sip['secret'] ?? ($ext['secret'] ?? '');
        $user_variables['account_dtmf_type_1'] = 'rfc4733';
        if (array_key_exists('dtmfmode',$sip)) {
            if ($sip['dtmfmode'] == 'inband') $user_variables['account_dtmf_type_1'] = 'inband';
            elseif ($sip['dtmfmode'] == 'rfc2833') $user_variables['account_dtmf_type_1'] = 'rfc4733';
            elseif ($sip['dtmfmode'] == 'info') $user_variables['account_dtmf_type_1'] = 'sip_info';
            elseif ($sip['dtmfmode'] == 'rfc4733') $user_variables['account_dtmf_type_1'] = 'rfc4733';
        }
        $user_variables['account_voicemail_1'] = $featurecodes['voicemailmyvoicemail'] ?? '';
        $res = nethcti_tancredi_patch($tancrediUrl . 'phones/' . str_replace(':','-',$deviceMac), $username, $secretkey, array("variables" => $user_variables));
    }
    nethcti3_release_unassigned_phones($dbh, $tancrediUrl, $username, $secretkey);

    /***********************************
    * call Tancredi /defaults REST API *
    ************************************/
    $res = nethcti_tancredi_patch($tancrediUrl . 'defaults', $username, $secretkey, $variables);
}

function nethcti3_unassigned_phone_macs($dbh) {
    $sql = "SELECT DISTINCT UPPER(REPLACE(p.mac, '-', ':')) FROM rest_devices_phones p".
        " WHERE p.mac IS NOT NULL AND p.mac != ''".
        " AND NOT EXISTS (SELECT 1 FROM rest_devices_phones q JOIN devices d ON d.id = q.extension".
        " WHERE UPPER(REPLACE(q.mac, '-', ':')) = UPPER(REPLACE(p.mac, '-', ':')) AND q.extension IS NOT NULL AND q.extension != '')";
    $stmt = $dbh->prepare($sql);
    $stmt->execute(array());
    return $stmt->fetchAll(\PDO::FETCH_COLUMN);
}

function nethcti3_release_unassigned_phones($dbh, $tancrediUrl, $username, $secretkey) {
    $accountVariables = array(
        'account_extension_1',
        'account_username_1',
        'account_password_1',
        'account_display_name_1',
        'account_dnd_allow_1',
        'account_fwd_allow_1',
        'account_encryption_1',
        'account_dtmf_type_1',
        'account_voicemail_1',
    );
    foreach (nethcti3_unassigned_phone_macs($dbh) as $mac) {
        $url = $tancrediUrl.'phones/'.str_replace(':', '-', strtoupper($mac));
        $phone = nethcti_tancredi_request('GET', $url, $username, $secretkey);
        if ($phone['code'] !== 200) {
            continue;
        }
        $variables = json_decode($phone['response'], true)['variables'] ?? array();
        if (!is_array($variables) || (empty($variables['account_username_1']) && empty($variables['account_extension_1']))) {
            continue;
        }
        $res = nethcti_tancredi_patch($url, $username, $secretkey, array('variables' => array_fill_keys($accountVariables, null)));
        if ($res['code'] < 200 || $res['code'] >= 300) {
            error_log('Failed to release the account of the unassigned phone '.$mac.' in Tancredi: HTTP '.$res['code']);
        }
    }
}

function nethcti_tancredi_request($method, $url, $username, $secretkey) {
    $ch = curl_init();
    curl_setopt($ch, CURLOPT_URL, $url);
    curl_setopt($ch, CURLOPT_CUSTOMREQUEST, $method);
    curl_setopt($ch, CURLOPT_RETURNTRANSFER, TRUE);
    curl_setopt($ch, CURLOPT_SSL_VERIFYPEER, FALSE);
    curl_setopt($ch, CURLOPT_HEADER, FALSE);
    curl_setopt($ch, CURLOPT_HTTPHEADER, array(
        "Accept: application/json;charset=utf-8",
        "User: $username",
        "SecretKey: $secretkey",
    ));
    $response = curl_exec($ch);
    $httpCode = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);
    return array('code'=>$httpCode, 'response' => $response);
}

function nethcti_tancredi_patch($url, $username, $secretkey, $data) {
    $data = json_encode($data);
    $ch = curl_init();
    curl_setopt($ch, CURLOPT_URL, $url);
    curl_setopt($ch, CURLOPT_CUSTOMREQUEST, 'PATCH');
    curl_setopt($ch, CURLOPT_RETURNTRANSFER, TRUE);

    curl_setopt($ch, CURLOPT_POSTFIELDS, $data);
    curl_setopt($ch, CURLOPT_SSL_VERIFYPEER, FALSE);
    curl_setopt($ch, CURLOPT_HEADER, FALSE);
    curl_setopt($ch, CURLOPT_HTTPHEADER, array(
        "Content-Type: application/json;charset=utf-8",
        "Accept: application/json;charset=utf-8",
        "Content-length: ".strlen($data),
        "User: $username",
        "SecretKey: $secretkey",
    ));
    $response = curl_exec($ch);
    $httpCode = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);
    return array('code'=>$httpCode, 'response' => $response);
}

function nethvoice_report_config() {
    include_once('/var/www/html/freepbx/rest/lib/libCTI.php');

    # skip execution if nethvoice-report is not installed
    if (!is_dir("/opt/nethvoice-report/api/")) {
        return;
    }

    $fbx_users = \FreePBX::create()->Userman->getAllUsers();
    $dbh = \FreePBX::Database();
    $users = array();
    $queues = array();
    $groups = getCTIGroups();
    if ($groups === false) {
        error_log('Failed to load CTI groups for nethvoice report');
        $groups = array();
    }
    $profiles = getCTIPermissionProfiles();
    if ($profiles === false) {
        error_log('Failed to load CTI profiles for nethvoice report');
        $profiles = array();
    }

    // Add special X and admin users for API access
    $config = array(
        array("username" => "X", "queues" => array(), "groups" => array(), "agents" => array(), "users" => array()),
        array("username" => "admin", "queues" => array(), "groups" => array(), "agents" => array(), "users" => array())
    );

    // Prepare queue details
    foreach (\FreePBX::Queues()->listQueues() as $q) {
        $queues[$q[0]] = array();
        $queue_details = queues_get($q[0]);
        if (!is_array($queue_details)) {
            continue;
        }
        foreach (explode(PHP_EOL, $queue_details['dynmembers'] ?? '') as $m) {
            // $m format is 201,0
            $tmp = explode(",",$m);
            if ($tmp[0]) {
                $queues[$q[0]][] = $tmp[0];
            }
        }
        foreach($queue_details['member'] ?? array() as $m) {
            // $m format Local/200@from-queue/n,0
            $tmp = explode("@",$m);
            $tmp = explode("/",$tmp[0]);
            if ($tmp[1]) {
                $queues[$q[0]][] = $tmp[1];
            }
        }
        $queues[$q[0]] = array_unique($queues[$q[0]]);
    }

    // Get users list and create the extension-user map
    $user_list = array();
    $ext2user = array();
    foreach (\FreePBX::create()->Userman->getAllUsers() as $user) {
        if ($user['default_extension'] !== 'none') {
            $user_list[$user['id']] = $user['username'];
            $ext2user[$user["default_extension"]] = $user["displayname"];
            foreach ($groups as $key => $group) {
                if ($user['username'] == $group["username"]) {
                    $groups[$key]["id"] = $user['id'];
                }
            }
        }
    }

    // Retrieve all extensions
    $stmt = $dbh->prepare('SELECT user_id, extension FROM rest_devices_phones WHERE extension != "NULL" AND extension != ""');
    $stmt->execute();
    $res_devices = $stmt->fetchAll(\PDO::FETCH_ASSOC);
    $all_extensions = array_column($res_devices, 'extension');

    // Create permissions for every user
    foreach ($user_list as $user_id => $username) {
        $user = array(
            "username" => $username,
            "queues" => array(),
            "groups" => array(),
            "agents" => array(),
            "users" => array(),
            "cdr" => "",
            "privacy" => false
        );
        // Get user permission profile
        $stmt = $dbh->prepare('SELECT profile_id FROM rest_users WHERE user_id = ?');
        $stmt->execute(array($user_id));
        $profileRes = $stmt->fetch(\PDO::FETCH_ASSOC);
        // Skip user if he doesn't have a profile associated
        if (!is_array($profileRes) || empty($profileRes['profile_id'])) {
            continue;
        }
        $profile = null;
        foreach ($profiles as $p) {
            if ($p['id'] === $profileRes['profile_id']) {
                $profile = $p;
                break;
            }
        }
        if ($profile === null) {
            continue;
        }

        // Check if user has privacy permission enabled
        if (isset($profile['macro_permissions']['nethvoice_cti'])
            && $profile['macro_permissions']['nethvoice_cti']['value'] == 1
            && !empty($profile['macro_permissions']['nethvoice_cti']['permissions']))
        {
            foreach ($profile['macro_permissions']['nethvoice_cti']['permissions'] as $perm) {
                if ($perm['name'] == 'privacy' && $perm['value'] == 1) {
                    $user['privacy'] = true;
                    break;
                }
            }
        }

        // Get queuemanager queues from permission profile
        if ( isset($profile['macro_permissions']['qmanager'])
            && $profile['macro_permissions']['qmanager']['value'] == 1
            && !empty($profile['macro_permissions']['qmanager']['permissions']))
        {
            foreach ($profile['macro_permissions']['qmanager']['permissions'] as $perm) {
                if ($perm["value"] != True) {
                    continue;
                }
                $queue_name = substr($perm["name"],9);
                // Add queue to user queues list
                $user['queues'][] = $queue_name;
                // Add agent displaynames from queues
                foreach ($queues[$queue_name] ?? array() as $member_extension) {
                    if (isset($ext2user[$member_extension])) {
                        $user['agents'][] = $ext2user[$member_extension];
                    }
                }
            }
        }

        if (isset($profile['macro_permissions']['cdr'])
            && isset($profile['macro_permissions']['cdr']['value'])
            && $profile['macro_permissions']['cdr']['value'] == 1)
        {
            if (!empty($profile['macro_permissions']['cdr']['permissions'])) {
                // Check if user has CDR admin permission or group CDR permission
                $ad_cdr = False;
                $group_cdr = False;
                foreach ($profile['macro_permissions']['cdr']['permissions'] as $perm) {
                    if ($perm['name'] == 'ad_cdr' && $perm['value'] == 1) {
                        $ad_cdr = True;
                    }
                    if ($perm['name'] == 'group_cdr' && $perm['value'] == 1) {
                        $group_cdr = True;
                    }
                }
                if ($ad_cdr) {
                    $user["cdr"] = "global";
                    // Add everyone if admin CDR permission is enable
                    $user["users"] = $all_extensions;
                    foreach ($groups as $group) {
                        $user["groups"][] = $group["name"];
                    }
                } elseif ($group_cdr) {
                    $user["cdr"] = "group";
                    // Add groups user is member of
                    foreach ($groups as $group) {
                        if ($group["username"] == $username) {
                            $user["groups"][] = $group["name"];
                            foreach ($groups as $g) {
                                if($g["name"] == $group["name"] && isset($g["id"])) {
                                    foreach ($res_devices as $device) {
                                        if ($g["id"] == $device["user_id"]) {
                                            $user["users"][] = $device["extension"];
                                        }
                                    }
                                }
                            }
                        }
                    }
                } else {
                    $user["cdr"] = "personal";
                    // Add self if admin CDR permission is disabled but cdr permision is enabled
                    foreach ($res_devices as $device) {
                        if ($user_id == $device["user_id"]) {
                            $user["users"][] = $device["extension"];
                        }
                    }
                }
            }
        }
        // remove duplicates
        $user["groups"] = array_values(array_unique($user["groups"]));
        $user["users"] = array_values(array_unique($user["users"]));
        $user["agents"] = array_values(array_unique($user["agents"]));

        $config[] = $user;
    }

    // Write the file
    if (file_put_contents("/opt/nethvoice-report/api/user_authorizations.json", json_encode($config)) === false) {
        error_log("Can't write 'user_authorizations.json' file");
    }
}
