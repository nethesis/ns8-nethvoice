<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// Private counterpart of Satellite's verified audio delivery channels.
ini_set('display_errors','0');
header('Content-Type: application/json');
header('Cache-Control: no-store');
require_once dirname(__DIR__,2).'/var/www/html/freepbx/rest/lib/agents/Preview.php';

function audioResponse(int $status,array $body): never
{
    http_response_code($status);
    echo json_encode($body,JSON_THROW_ON_ERROR);
    exit;
}

$token=\NethVoice\Agents\Preview::value('VOICE_AGENT_RUNTIME_TOKEN');
$port=\NethVoice\Agents\Preview::value('NETHVOICE_RECIPIENT_SERVICE_PORT');
if (!\NethVoice\Agents\Preview::enabled() || !$token || strlen($token)<32 || !$port
    || ($_SERVER['SERVER_PORT']??'')!==$port || ($_SERVER['REMOTE_ADDR']??'')!=='127.0.0.1'
    || !hash_equals('Bearer '.$token,$_SERVER['HTTP_AUTHORIZATION']??'')) {
    audioResponse(403,['error'=>'forbidden']);
}
if (!preg_match('~\A/v1/agent-audio/([a-f0-9]{32})\z~D',$_SERVER['REQUEST_URI']??'',$match)) {
    audioResponse(400,['error'=>'invalid_request']);
}
$id=$match[1];
$directory='/var/run/nethvoice/agent-audio';
$file=$directory.'/'.$id.'.wav';
$method=$_SERVER['REQUEST_METHOD']??'';
if ($method==='DELETE') {
    if (is_file($file)) unlink($file);
    audioResponse(200,['removed'=>true]);
}
if (!in_array($method,['POST','PUT'],true)) audioResponse(400,['error'=>'invalid_request']);
try {
    require_once '/var/www/html/freepbx/rest/lib/libCTI.php';
    require_once '/var/www/html/freepbx/rest/lib/libExtensions.php';
    $raw=file_get_contents('php://input',false,null,0,1100001);
    $input=json_decode($raw,true,8,JSON_THROW_ON_ERROR);
    $extension=$input['extension']??null;
    $mode=$input['channel']??null;
    if (!is_string($extension) || !preg_match('/\A[0-9]{1,20}\z/D',$extension)) {
        audioResponse(400,['error'=>'invalid_request']);
    }
    $db=FreePBX::Database();
    $find=$db->prepare("SELECT 1 FROM asteriskcdrdb.voicemessages WHERE mailboxuser=?
        AND context='voice-agent-message' AND callerid=? AND LENGTH(recording)>44 LIMIT 1");
    $find->execute([$extension,'voice-agent-message:'.$id]);
    $delivered=(bool)$find->fetchColumn();
    $find->closeCursor();
    // Readback can confirm an earlier deposit even after an extension was reassigned.
    if ($method==='PUT' || $delivered) audioResponse(200,['delivered'=>$delivered]);
    if (!in_array($mode,['phone','voicemail'],true) || !is_int($input['account']??null)
        || !is_string($input['username']??null)) audioResponse(400,['error'=>'invalid_request']);
    $audio=base64_decode($input['audio']??'',true);
    if (!is_string($audio) || strlen($audio)<16044 || strlen($audio)>800044
        || substr($audio,0,4)!=='RIFF' || substr($audio,8,4)!=='WAVE') {
        audioResponse(400,['error'=>'invalid_audio']);
    }
    if (!is_dir($directory) && !mkdir($directory,0700,true) && !is_dir($directory)) {
        throw new RuntimeException('audio_staging_unavailable');
    }
    // A Satellite or Apache crash can leave a private stage behind.
    foreach (glob($directory.'/*.wav')?:[] as $staged) {
        if (basename($staged)!==basename($file) && filemtime($staged)<time()-600) unlink($staged);
    }
    $stream=@fopen($file,'xb');
    if (!$stream) audioResponse(409,['error'=>'audio_stage_exists']);
    chmod($file,0600);
    $keep=false;
    try {
        try {
            if (fwrite($stream,$audio)!==strlen($audio)) throw new RuntimeException('audio_staging_failed');
        } finally { fclose($stream); }

        $db->beginTransaction();
        try {
            // Hold the user and mailbox assignments during the native copy.
            $owner=$db->prepare('SELECT id,username FROM userman_users WHERE default_extension=? LIMIT 2 FOR UPDATE');
            $owner->execute([$extension]);
            $owners=$owner->fetchAll(PDO::FETCH_ASSOC);
            $mailbox=$db->prepare('SELECT voicemail FROM users WHERE extension=? LIMIT 2 FOR UPDATE');
            $mailbox->execute([$extension]);
            $boxes=$mailbox->fetchAll(PDO::FETCH_COLUMN);
            $context=count($boxes)===1?$boxes[0]:null;
            $accepted=count($owners)===1 && (int)$owners[0]['id']===$input['account']
                && $owners[0]['username']===$input['username'] && is_string($context)
                && preg_match('/\A[A-Za-z0-9_.-]{1,50}\z/D',$context)
                && getMainExtensionVoicemailEnabled($extension);
            $status=412;
            $result=['error'=>'mailbox_unavailable'];
            if ($accepted && $mode==='phone') {
                $accepted=getAgentCallbackMailbox($extension) === $context;
                if ($accepted) {
                    $status=200;
                    $keep=true;
                    $result=['context'=>$context];
                }
            } elseif ($accepted && getAgentVoicemailDepositEnabled($extension)) {
                // Asterisk handles native mailbox limits, locking and MWI.
                $native=$astman->send_request('VoiceAgentDeposit',['Mailbox'=>$extension,'Context'=>$context,'MessageID'=>$id]);
                $find=$db->prepare("SELECT 1 FROM asteriskcdrdb.voicemessages WHERE mailboxuser=?
                    AND mailboxcontext=? AND context='voice-agent-message' AND callerid=? AND LENGTH(recording)>44 LIMIT 1 FOR UPDATE");
                $find->execute([$extension,$context,'voice-agent-message:'.$id]);
                $found=(bool)$find->fetchColumn();
                $find->closeCursor();
                $status=$found?200:409;
                if (!$found && ($native['Message']??'')==='Recording not deposited') $status=412;
                $result=['delivered'=>$found];
            }
            $db->commit();
        } catch (Throwable $error) {
            if ($db->inTransaction()) $db->rollBack();
            throw $error;
        }
    } finally { if (!$keep) unlink($file); }
    audioResponse($status,$result);
} catch (Throwable $error) {
    audioResponse(503,['error'=>'audio_delivery_unavailable']);
}
