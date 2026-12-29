<?php
// Private, read-only recipient lookup; deliberately outside the public web root.
ini_set('display_errors', '0');
header('Content-Type: application/json');
header('Cache-Control: no-store');
$started = microtime(true);
require_once dirname(__DIR__,2).'/var/www/html/freepbx/rest/lib/agents/Preview.php';
if (!\NethVoice\Agents\Preview::enabled()) { http_response_code(404); exit; }
$token = \NethVoice\Agents\Preview::value('VOICE_AGENT_RECIPIENT_TOKEN');
$port = \NethVoice\Agents\Preview::value('NETHVOICE_RECIPIENT_SERVICE_PORT');
if (!$token || strlen($token) < 32 || !$port
    || ($_SERVER['SERVER_PORT'] ?? '') !== $port
    || ($_SERVER['REMOTE_ADDR'] ?? '') !== '127.0.0.1'
    || !hash_equals('Bearer '.$token, $_SERVER['HTTP_AUTHORIZATION'] ?? '')) {
    http_response_code(403);
    echo '{"error":"forbidden"}';
    exit;
}
if (($_SERVER['REQUEST_METHOD']??'')==='GET' && ($_SERVER['REQUEST_URI']??'')==='/v1/chat-agents'
    && empty($_SERVER['CONTENT_LENGTH']) && empty($_SERVER['HTTP_TRANSFER_ENCODING'])) {
    try {
        require_once '/var/www/html/freepbx/rest/lib/libCTI.php';
        $agents=FreePBX::Database()->query("SELECT CONCAT('voice-agent.',p.agent_id) AS username,a.name
            FROM asterisk.voice_agent_published p JOIN asterisk.voice_agent_agents a ON a.agent_id=p.agent_id
            JOIN asterisk.voice_agent_messaging_settings s ON s.agent_id=p.agent_id
            WHERE s.chat_enabled=1 ORDER BY a.name,p.agent_id LIMIT 128")->fetchAll(PDO::FETCH_ASSOC);
        echo json_encode(['agents'=>$agents],JSON_THROW_ON_ERROR);
    } catch (Throwable $error) {
        http_response_code(503);
        echo '{"error":"chat_agents_unavailable"}';
    }
    exit;
}
if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'GET'
    || !preg_match('~\A/v1/(recipients/([0-9]{1,20})|accounts/([a-z0-9][a-z0-9._-]{0,63}))\z~D', $_SERVER['REQUEST_URI'] ?? '', $match)
    || !empty($_SERVER['CONTENT_LENGTH']) || !empty($_SERVER['HTTP_TRANSFER_ENCODING'])) {
    http_response_code(400);
    echo '{"error":"invalid_request"}';
    exit;
}
try {
    require_once '/var/www/html/freepbx/rest/lib/libCTI.php';
    require_once '/var/www/html/freepbx/rest/lib/libExtensions.php';
    $extension = $match[2];
    if (isset($match[3])) {
        $q = FreePBX::Database()->prepare('SELECT default_extension FROM userman_users WHERE username=? LIMIT 2');
        $q->execute([$match[3]]);
        $rows = $q->fetchAll(PDO::FETCH_COLUMN);
        $extension = count($rows) === 1 ? (string)$rows[0] : '';
    }
    $main = getMainExtensionUser($extension);
    $user = $main ? getCTIUserPermission($main['id'], 'nethvoice_cti', 'chat') : null;
    if (!$user || !preg_match('/\A[a-z0-9][a-z0-9._-]{0,63}\z/D', $user['username'])
        || $user['username'] === 'voice-agent-assistant' || str_starts_with($user['username'], 'voice-agent.')
        || (isset($match[3]) && $match[3] !== $user['username'])) {
        http_response_code(404);
        echo '{"error":"recipient_not_found"}';
        exit;
    }
    $presence = getMainExtensionPresence($extension);
    $voicemail = getMainExtensionVoicemailEnabled($extension);
    $callback = $voicemail && getAgentCallbackMailbox($extension) !== null;
    $deposit = $voicemail && getAgentVoicemailDepositEnabled($extension);
    if (microtime(true) - $started > 2) throw new RuntimeException('stale_presence');
    echo json_encode(['version'=>1, 'recipient_id'=>$user['username'],
        'mainextension'=>$extension, 'account_id'=>(int)$main['id'], 'chat_allowed'=>$user['allowed'],
        'voicemail_enabled'=>$voicemail,'deposit_allowed'=>$deposit,'callback_allowed'=>$callback,
        'messaging_allowed'=>(getCTIUserPermission($main['id'], 'nethvoice_cti', 'agent_messaging')['allowed'] ?? false),
        'observed_at'=>gmdate('Y-m-d\TH:i:s\Z', (int)$started)] + $presence, JSON_THROW_ON_ERROR);
} catch (Throwable $error) {
    http_response_code(503);
    echo '{"error":"recipient_unavailable"}';
}
