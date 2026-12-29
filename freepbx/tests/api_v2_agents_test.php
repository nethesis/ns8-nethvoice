<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// Runs the REST API v2 routes of the voice agents section through the permission and envelope middleware against a recording fake of the agents service: preview gate, identity, origin and CSRF, body validation, envelopes, error codes of the service, revision conflicts, secrets.

use Psr\Http\Message\ResponseInterface as Response;
use Psr\Http\Message\ServerRequestInterface as Request;
use Psr\Http\Server\RequestHandlerInterface;
use Slim\Factory\AppFactory;
use Slim\Psr7\Factory\ServerRequestFactory;
use Slim\Psr7\Factory\StreamFactory;
use Slim\Routing\RouteContext;

require __DIR__ . '/characterization/sandbox.php';

[$sandbox, $run] = characterizationSandbox('api_v2_agents', [], true);
ini_set('session.save_path', $run);
ini_set('session.use_cookies', '0');
ob_start();

$module = "$sandbox/rest/api-v2/modules/agents.php";
$source = file_get_contents($module);
$source = str_replace('return \NethVoice\Agents\Preview::enabled();', 'return $GLOBALS[\'agentsEnabled\'];', $source, $gates);
$source = str_replace('return new \NethVoice\Agents\Service(FreePBX::Database());', 'return $GLOBALS[\'agentsService\'];', $source, $services);
check($gates === 1 && $services === 1, 'the preview gate and the service factory must be patched once');
file_put_contents($module, $source);
require_once "$sandbox/rest/lib/agents/Service.php";

final class FakeAgentsService
{
    public array $calls = [];
    public array $answers = [];

    public function __call($method, $args)
    {
        $this->calls[] = [$method, $args];
        $answer = $this->answers[$method] ?? [];
        if ($answer instanceof Throwable) {
            throw $answer;
        }

        return is_callable($answer) ? $answer(...$args) : $answer;
    }
}

require_once "$sandbox/rest/api-v2/bootstrap.php";

$app = AppFactory::create();
$app->setBasePath('/freepbx/rest');
$app->addBodyParsingMiddleware();
$app->add(function (Request $request, RequestHandlerInterface $handler): Response {
    $route = $request->getAttribute(RouteContext::ROUTE);
    if ($route !== null && $request->getAttribute('route') === null) {
        $request = $request->withAttribute('route', $route);
    }
    return $handler->handle($request);
});
$app->add(new PermissionMiddleware($app->getResponseFactory()));
$app->addRoutingMiddleware();
$app->add(function (Request $request, RequestHandlerInterface $handler): Response {
    $as = $GLOBALS['caller'];
    $request = $request
        ->withAttribute(NETHVOICE_PERMISSIONS_ATTRIBUTE, $as['permissions'])
        ->withAttribute(NETHVOICE_READ_ONLY_ATTRIBUTE, $as['read_only'] ?? [])
        ->withAttribute(NETHVOICE_USERNAME_ATTRIBUTE, 'boss');
    if (empty($as['no_identity'])) {
        $request = $request->withAttribute('nethvoice_admin', 'boss');
    }
    return $handler->handle($request);
});
$app->addErrorMiddleware(false, false, false);
nethvoiceV2Mount($app, "$sandbox/rest/api-v2");
$app->add(new NethvoiceV2EnvelopeMiddleware($app->getResponseFactory()));

const SUPERADMIN = ['permissions' => ['superadmin']];
const AGENTER = ['permissions' => ['agents']];
const READ_AGENTER = ['permissions' => ['agents'], 'read_only' => ['agents']];
const TRUNKER = ['permissions' => ['trunks']];

function call(string $method, string $path, $body = null, array $headers = [], array $caller = AGENTER, array $answers = []): array {
    $GLOBALS['caller'] = $caller;
    $GLOBALS['agentsService'] = $service = new FakeAgentsService();
    $service->answers = $answers;
    $request = (new ServerRequestFactory())->createServerRequest($method, 'https://pbx.example/freepbx/rest/v2' . $path)
        ->withHeader('Host', 'pbx.example')
        ->withHeader('Origin', 'https://pbx.example');
    if ($body !== null) {
        $request = $request->withHeader('Content-Type', 'application/json')
            ->withBody((new StreamFactory())->createStream(is_string($body) ? $body : json_encode($body)));
    }
    foreach ($headers as $name => $value) {
        $request = $value === null ? $request->withoutHeader($name) : $request->withHeader($name, $value);
    }
    $response = $GLOBALS['app']->handle($request);
    $json = json_decode((string) $response->getBody(), true);
    check(is_array($json) && array_keys($json) === ['code', 'message', 'data'] && $json['code'] === $response->getStatusCode(), "$method $path: not an envelope: " . $response->getBody());
    return [$response->getStatusCode(), $json, $service->calls, $response];
}

function expectError(array $result, int $status, string $type, ?array $fields = null, string $label = ''): void {
    [$code, $json] = $result;
    check($code === $status, "$label: expected $status, got $code " . json_encode($json));
    check(($json['data']['type'] ?? null) === $type, "$label: expected type $type, got " . json_encode($json['data']));
    if ($fields !== null) {
        $got = array_map(fn($error) => $error['key'] . ':' . $error['message'], $json['data']['errors'] ?? []);
        check($got === $fields, "$label: expected fields " . json_encode($fields) . ', got ' . json_encode($got));
    }
}

function csrf(): array {
    [$status, $json] = call('GET', '/agents/access');
    check($status === 200 && is_string($json['data']['access']['csrf'] ?? null), 'the access route must return the CSRF token: ' . json_encode($json));
    return ['X-Agents-CSRF' => $json['data']['access']['csrf']];
}

$GLOBALS['agentsEnabled'] = true;
$profile = ['agent_id' => 'front_desk', 'name' => 'Front desk', 'revision' => 2, 'draft' => []];
$trunk = ['binding_id' => 'openai', 'name' => 'OpenAI', 'provider' => 'openai', 'revision' => 3, 'sync_status' => 'synced', 'api_key_configured' => true];
$tests = [];

$tests['the access route answers the CSRF envelope only while the preview is on'] = function () {
    [$status, $json, , $response] = call('GET', '/agents/access');
    check($status === 200 && array_keys($json['data']) === ['access'] && $json['data']['access']['contract_version'] === 8, 'unexpected access: ' . json_encode($json));
    check($response->getHeaderLine('Cache-Control') === 'no-store', 'the access envelope must not be cached');
    expectError(call('GET', '/agents/access?probe=1'), 400, 'validation_error', ['probe:unknown_field'], 'unknown query');
    expectError(call('GET', '/agents/access', null, ['Sec-Fetch-Site' => 'cross-site']), 403, 'forbidden_origin', null, 'cross-site');
    expectError(call('GET', '/agents/access', null, ['Origin' => 'https://other.example']), 403, 'forbidden_origin', null, 'other origin');
    expectError(call('GET', '/agents/access', null, [], ['permissions' => ['agents'], 'no_identity' => true]), 403, 'forbidden', null, 'no administrator identity');
    expectError(call('GET', '/agents/access', null, [], TRUNKER), 403, 'forbidden', null, 'another section');
    check(call('GET', '/agents/access', null, [], READ_AGENTER)[0] === 200, 'a read-only agents section opens the pages');
    $GLOBALS['agentsEnabled'] = false;
    try {
        expectError(call('GET', '/agents/access'), 404, 'not_found', null, 'preview off');
        [$status, , $calls] = call('GET', '/agents/profiles');
        check($status === 404 && $calls === [], 'every route answers 404 while the preview is off');
    } finally {
        $GLOBALS['agentsEnabled'] = true;
    }
};

$tests['the lists put the service payload under a named key without secrets'] = function () use ($profile, $trunk) {
    [$status, $json, $calls, $response] = call('GET', '/agents/profiles', null, [], AGENTER, ['profiles' => [$profile]]);
    check($status === 200 && $json['data'] === ['profiles' => [$profile]] && $calls === [['profiles', []]], 'unexpected profiles: ' . json_encode($json));
    check($response->getHeaderLine('Cache-Control') === 'no-store', 'the agents answers must not be cached');
    [$status, $json] = call('GET', '/agents/trunks', null, [], READ_AGENTER, ['trunks' => [$trunk + ['api_key' => 'sk-hidden', 'webhook_secret' => 'whsec_hidden', 'sip_password' => 'hidden']]]);
    check($status === 200 && $json['data'] === ['trunks' => [$trunk]], 'the trunks must not carry secrets: ' . json_encode($json));
    $destinations = ['items' => [['id' => 'extension:201', 'name' => 'Front desk']], 'next_offset' => 10, 'total' => 12, 'modules' => ['queues' => true], 'unavailable_ids' => ['queue:400']];
    [$status, $json, $calls] = call('GET', '/agents/destinations?query=sales&page=2&page_size=5', null, [], AGENTER, ['destinations' => $destinations]);
    check($status === 200 && $calls === [['destinations', [['query' => 'sales', 'offset' => '5', 'limit' => '5']]]], 'the destination filters go to the service as offset and limit: ' . json_encode($calls));
    check($json['data'] === [
        'destinations' => [['id' => 'extension:201', 'name' => 'Front desk']],
        'modules' => ['queues' => true],
        'unavailable_ids' => ['queue:400'],
        'pagination' => ['page' => 2, 'page_size' => 5, 'total_count' => 12, 'total_pages' => 3, 'has_next' => true, 'has_prev' => true],
    ], 'the destinations are paginated like the other lists: ' . json_encode($json));
    [, , $calls] = call('GET', '/agents/destinations', null, [], AGENTER, ['destinations' => $destinations]);
    check($calls === [['destinations', [['offset' => '0', 'limit' => '20']]]], 'the first page of 20 destinations is the default: ' . json_encode($calls));
    expectError(call('GET', '/agents/destinations?offset=5'), 400, 'validation_error', ['offset:unknown_field'], 'offset is not a filter');
    expectError(call('GET', '/agents/destinations?page_size=101'), 400, 'validation_error', ['page_size:invalid_page_size'], 'too many destinations per page');
    expectError(call('GET', '/agents/destinations?page=0'), 400, 'validation_error', ['page:invalid_page'], 'destinations page zero');
    expectError(call('GET', '/agents/catalog?all=1'), 400, 'validation_error', ['all:unknown_field'], 'unknown catalog filter');
    expectError(call('GET', '/agents/profiles', null, [], TRUNKER), 403, 'forbidden', null, 'another section');
};

$tests['a change needs the CSRF token of the session and a valid JSON body'] = function () use ($profile) {
    $csrf = csrf();
    $body = ['expected_revision' => 0, 'profile' => ['name' => 'Front desk']];
    [$status, , $calls] = call('POST', '/agents/profiles', $body);
    check($status === 403 && $calls === [], 'a change without CSRF must not reach the service');
    expectError(call('POST', '/agents/profiles', $body, ['X-Agents-CSRF' => 'forged']), 403, 'csrf_invalid', null, 'forged token');
    expectError(call('POST', '/agents/profiles', $body, $csrf + ['Origin' => 'https://other.example']), 403, 'forbidden_origin', null, 'cross origin change');
    expectError(call('POST', '/agents/profiles', [], $csrf), 400, 'validation_error', ['expected_revision:required', 'profile:required'], 'empty body');
    expectError(call('POST', '/agents/profiles', ['expected_revision' => -1, 'profile' => ['x'], 'extra' => 1], $csrf), 400, 'validation_error', ['extra:unknown_field', 'expected_revision:invalid_format', 'profile:invalid_format'], 'invalid body');
    expectError(call('POST', '/agents/profiles', ['expected_revision' => '0', 'profile' => ['name' => 'x']], $csrf), 400, 'validation_error', ['expected_revision:invalid_format'], 'revision as a string');
    expectError(call('POST', '/agents/profiles', '[1,2]', $csrf), 400, 'bad_request', null, 'list body');
    expectError(call('POST', '/agents/profiles', json_encode($body), $csrf + ['Content-Type' => 'text/plain']), 400, 'bad_request', null, 'not JSON');
    expectError(call('POST', '/agents/profiles', json_encode($body + ['pad' => str_repeat('x', 70000)]), $csrf), 413, 'payload_too_large', null, 'large body');
    [$status, $json, $calls] = call('POST', '/agents/profiles', $body, $csrf, AGENTER, ['save' => $profile]);
    check($status === 201 && $json['data'] === ['id' => 'front_desk', 'profile' => $profile], 'unexpected creation: ' . json_encode($json));
    check($calls === [['save', [null, ['name' => 'Front desk'], 0, 'boss']]], 'the service saves as the signed-in administrator: ' . json_encode($calls));
    expectError(call('POST', '/agents/profiles', $body, $csrf, READ_AGENTER), 403, 'forbidden', null, 'read-only section');
};

$tests['the errors of the service keep their codes in the envelope'] = function () use ($profile) {
    $csrf = csrf();
    $body = ['expected_revision' => 2, 'profile' => ['name' => 'Front desk', 'draft' => []]];
    [$status, $json] = $result = call('PUT', '/agents/profiles/front_desk', $body, $csrf, AGENTER, ['save' => new RuntimeException('revision_conflict', 409), 'get' => ['revision' => 5] + $profile]);
    expectError($result, 409, 'revision_conflict', null, 'conflict');
    check(($json['data']['details'] ?? null) === ['revision' => 5], 'the conflict carries the current revision: ' . json_encode($json));
    expectError(call('PUT', '/agents/profiles/front_desk', $body, $csrf, AGENTER, ['save' => new \NethVoice\Agents\FieldError('invalid_configuration', 422, 'draft.conversation.language')]), 400, 'validation_error', ['draft.conversation.language:invalid_configuration'], 'field error');
    expectError(call('GET', '/agents/profiles/BAD', null, [], AGENTER, ['profile' => new RuntimeException('invalid_identifier', 422)]), 400, 'invalid_identifier', null, 'invalid identifier');
    expectError(call('GET', '/agents/profiles/missing', null, [], AGENTER, ['profile' => new RuntimeException('agent_not_found', 404)]), 404, 'agent_not_found', null, 'missing agent');
    expectError(call('POST', '/agents/profiles/front_desk/publish', ['expected_revision' => 2], $csrf, AGENTER, ['publish' => new RuntimeException('native_sync_failed', 503)]), 503, 'native_sync_failed', null, 'sync failure');
    expectError(call('POST', '/agents/profiles/front_desk/publish', ['expected_revision' => 2], $csrf, AGENTER, ['publish' => new RuntimeException('agent_in_use', 409)]), 409, 'agent_in_use', null, 'in use');
    [$status, $json] = $result = call('GET', '/agents/catalog', null, [], AGENTER, ['catalog' => new PDOException('SQLSTATE secret sk-leaked')]);
    expectError($result, 503, 'request_unavailable', null, 'unexpected failure');
    check(!str_contains(json_encode($json), 'sk-leaked'), 'an unexpected failure must not leak its message');
};

$tests['the provider checks keep the rejected key codes, the webhook check and no secrets'] = function () {
    $csrf = csrf();
    $input = ['provider' => 'openai', 'api_key' => 'sk-test', 'test' => true, 'openai_project_id' => 'proj_x'];
    [$status, $json, $calls] = call('POST', '/agents/trunks/models', $input, $csrf, AGENTER, ['models' => ['items' => [['id' => 'gpt-live-1']], 'source' => 'provider_api', 'webhook_check' => 'not_configured', 'api_key' => 'sk-test']]);
    check($status === 200 && $json['data']['models'] === ['items' => [['id' => 'gpt-live-1']], 'source' => 'provider_api', 'webhook_check' => 'not_configured'], 'unexpected models: ' . json_encode($json));
    check($calls === [['models', [$input]]], 'the credentials go to the service in the body only');
    [$status, $json] = $result = call('POST', '/agents/trunks/models', $input, $csrf, AGENTER, ['models' => new \NethVoice\Agents\FieldError('provider_credentials_rejected', 422, 'api_key', 'signed_call_required')]);
    expectError($result, 400, 'validation_error', ['api_key:provider_credentials_rejected'], 'rejected key');
    check(($json['data']['details'] ?? null) === ['webhook_check' => 'signed_call_required'] && !str_contains(json_encode($json), 'sk-test'), 'the webhook check is a detail and the key is never echoed: ' . json_encode($json));
    expectError(call('POST', '/agents/trunks/models', ['provider' => 'grok'], $csrf, AGENTER, ['models' => new RuntimeException('provider_credentials_rejected', 422)]), 400, 'provider_credentials_rejected', null, 'rejected key without field');
    [$status, $json] = $result = call('POST', '/agents/trunks/models', $input, $csrf, AGENTER, ['models' => new \NethVoice\Agents\FieldError('provider_catalog_unavailable', 503, 'api_key', 'not_required')]);
    expectError($result, 503, 'provider_catalog_unavailable', null, 'catalog unavailable');
    check(($json['data']['details'] ?? null) === ['field' => 'api_key', 'webhook_check' => 'not_required'], 'unexpected details: ' . json_encode($json));
    expectError(call('POST', '/agents/trunks/models', $input + ['secret' => 'x'], $csrf), 400, 'validation_error', ['secret:unknown_field'], 'unknown field');
    expectError(call('POST', '/agents/trunks/models', $input, $csrf, READ_AGENTER), 403, 'forbidden', null, 'model discovery is a write');
};

$tests['trunks are saved, deleted and configured with the expected revision'] = function () use ($trunk) {
    $csrf = csrf();
    [$status, $json, $calls] = call('POST', '/agents/trunks', ['expected_revision' => 0, 'trunk' => ['name' => 'OpenAI', 'provider' => 'openai', 'api_key' => 'sk-new']], $csrf, AGENTER, ['saveTrunk' => $trunk + ['api_key' => 'sk-new']]);
    check($status === 201 && $json['data'] === ['id' => 'openai', 'trunk' => $trunk], 'unexpected trunk creation: ' . json_encode($json));
    check($calls[0][0] === 'saveTrunk' && $calls[0][1][0] === null && $calls[0][1][2] === 0, 'unexpected service call: ' . json_encode($calls));
    [$status, $json] = $result = call('PUT', '/agents/trunks/openai', ['expected_revision' => 1, 'trunk' => ['name' => 'OpenAI']], $csrf, AGENTER, ['saveTrunk' => new RuntimeException('revision_conflict', 409), 'trunks' => [$trunk]]);
    expectError($result, 409, 'revision_conflict', null, 'trunk conflict');
    check(($json['data']['details'] ?? null) === ['revision' => 3], 'the trunk conflict carries the current revision: ' . json_encode($json));
    expectError(call('DELETE', '/agents/trunks/openai', null, $csrf), 400, 'validation_error', ['expected_revision:required'], 'delete without revision');
    expectError(call('DELETE', '/agents/trunks/openai?expected_revision=x', null, $csrf), 400, 'validation_error', ['expected_revision:invalid_format'], 'delete with an invalid revision');
    expectError(call('DELETE', '/agents/trunks/openai?expected_revision=3', ['trunk' => []], $csrf), 400, 'validation_error', ['trunk:unknown_field'], 'delete with a body');
    [$status, $json, $calls] = call('DELETE', '/agents/trunks/openai?expected_revision=3', null, $csrf, AGENTER, ['removeTrunk' => ['removed' => true, 'sync_status' => 'synced']]);
    check($status === 200 && $json['data'] === ['sync_status' => 'synced'] && $calls === [['removeTrunk', ['openai', 3, 'boss']]], 'unexpected trunk deletion: ' . json_encode([$json, $calls]));
    [$status, $json, $calls] = call('POST', '/agents/trunks/openai/webhook', ['expected_revision' => 3], $csrf, AGENTER, ['configureWebhook' => $trunk + ['webhook_secret' => 'whsec_x']]);
    check($status === 200 && $json['data'] === ['trunk' => $trunk] && $calls === [['configureWebhook', ['openai', 3, 'boss']]], 'unexpected webhook setup: ' . json_encode([$json, $calls]));
    [$status, $json, $calls] = call('GET', '/agents/trunks/openai/voices', null, [], READ_AGENTER, ['voices' => ['items' => [['id' => 'marin', 'label' => 'marin']]]]);
    check($status === 200 && $json['data']['voices']['items'][0]['id'] === 'marin' && $calls === [['voices', ['openai']]], 'unexpected voices: ' . json_encode($json));
};

$tests['agents are deleted, published and synchronized'] = function () use ($profile) {
    $csrf = csrf();
    [$status, $json, $calls] = call('DELETE', '/agents/profiles/front_desk?expected_revision=2', null, $csrf, AGENTER, ['remove' => ['removed' => true]]);
    check($status === 200 && $json['data'] === null && $calls === [['remove', ['front_desk', 2, 'boss']]], 'unexpected deletion: ' . json_encode([$json, $calls]));
    expectError(call('DELETE', '/agents/profiles/front_desk?expected_revision=2', null, $csrf, READ_AGENTER), 403, 'forbidden', null, 'read-only deletion');
    [$status, $json, $calls] = call('POST', '/agents/profiles/front_desk/publish', ['expected_revision' => 2], $csrf, AGENTER, ['publish' => $profile]);
    check($status === 200 && $json['data'] === ['profile' => $profile] && $calls === [['publish', ['front_desk', 2, 'boss']]], 'unexpected publication: ' . json_encode($json));
    expectError(call('POST', '/agents/profiles/front_desk/publish', ['expected_revision' => 2, 'profile' => []], $csrf), 400, 'validation_error', ['profile:unknown_field'], 'publish with a profile');
    [$status, $json, $calls] = call('POST', '/agents/sync', ['retry' => true], $csrf, AGENTER, ['synchronize' => ['sync_status' => 'error']]);
    check($status === 200 && $json['data'] === ['sync_status' => 'error'] && $calls === [['synchronize', ['boss']]], 'unexpected synchronization: ' . json_encode($json));
};

$tests['the activity is read, searched and validated'] = function () {
    $csrf = csrf();
    $page = ['items' => [['run_id' => 'run-1']], 'page' => 2, 'page_size' => 25, 'has_more' => true, 'total' => 60];
    $paginated = ['runs' => [['run_id' => 'run-1']], 'pagination' => ['page' => 2, 'page_size' => 25, 'total_count' => 60, 'total_pages' => 3, 'has_next' => true, 'has_prev' => true]];
    [$status, $json, $calls] = call('GET', '/agents/runs?page=2&agent_id=front_desk&outcome=completed', null, [], READ_AGENTER, ['runs' => $page]);
    check($status === 200 && $json['data'] === $paginated && $calls === [['runs', ['front_desk', 2, ['page' => '2', 'agent_id' => 'front_desk', 'outcome' => 'completed']]]], 'unexpected runs: ' . json_encode([$json, $calls]));
    [$status, $json] = call('GET', '/agents/runs', null, [], READ_AGENTER, ['runs' => ['items' => [], 'page' => 1, 'page_size' => 25, 'has_more' => false, 'total' => 0]]);
    check($status === 200 && $json['data'] === ['runs' => [], 'pagination' => ['page' => 1, 'page_size' => 25, 'total_count' => 0, 'total_pages' => 0, 'has_next' => false, 'has_prev' => false]], 'unexpected empty runs: ' . json_encode($json));
    expectError(call('GET', '/agents/runs?page=0', null, [], READ_AGENTER), 400, 'validation_error', ['page:invalid_page'], 'invalid page');
    expectError(call('GET', '/agents/runs?page_size=30', null, [], READ_AGENTER), 400, 'validation_error', ['page_size:invalid_page_size'], 'invalid page size');
    expectError(call('GET', '/agents/runs?from=yesterday', null, [], AGENTER, ['runs' => new RuntimeException('invalid_monitoring_filter', 422)]), 400, 'invalid_monitoring_filter', null, 'invalid filter');
    [$status, $json, $calls] = call('POST', '/agents/runs/search', ['query' => '200', 'page' => '2'], $csrf, READ_AGENTER, ['searchRuns' => $page]);
    check($status === 200 && $json['data'] === $paginated && $calls === [['searchRuns', [['query' => '200', 'page' => '2']]]], 'a read-only section searches the activity: ' . json_encode($json));
    expectError(call('POST', '/agents/runs/search', ['query' => '200', 'page_size' => '7'], $csrf, READ_AGENTER), 400, 'validation_error', ['page_size:invalid_page_size'], 'invalid search page size');
    [$status, $json, $calls] = call('GET', '/agents/runs/run-1/trace?cursor=abc', null, [], READ_AGENTER, ['trace' => ['items' => [['event_id' => 'e1']], 'next_cursor' => 'def']]);
    check($status === 200 && $json['data'] === ['trace' => [['event_id' => 'e1']], 'pagination' => ['has_next' => true, 'next_cursor' => 'def']] && $calls === [['trace', ['run-1', ['cursor' => 'abc']]]], 'unexpected trace: ' . json_encode([$json, $calls]));
    [$status, $json] = call('GET', '/agents/runs/run-1/trace', null, [], READ_AGENTER, ['trace' => ['items' => [], 'next_cursor' => null]]);
    check($status === 200 && $json['data'] === ['trace' => [], 'pagination' => ['has_next' => false, 'next_cursor' => null]], 'the last trace page has no cursor: ' . json_encode($json));
    expectError(call('GET', '/agents/runs/missing', null, [], READ_AGENTER, ['run' => new RuntimeException('run_not_found', 404)]), 404, 'run_not_found', null, 'missing run');
    [$status, $json] = call('GET', '/agents/monitoring/summary?timezone=Europe/Rome', null, [], READ_AGENTER, ['monitoringSummary' => ['monitoring_version' => 2]]);
    check($status === 200 && $json['data'] === ['summary' => ['monitoring_version' => 2]], 'unexpected summary: ' . json_encode($json));
    [$status, $json] = call('GET', '/agents/monitoring/health', null, [], READ_AGENTER, ['monitoringHealth' => ['stale' => true, 'observed_at' => null]]);
    check($status === 200 && $json['data'] === ['health' => ['stale' => true, 'observed_at' => null]], 'unexpected health: ' . json_encode($json));
};

$failures = 0;
foreach ($tests as $name => $test) {
    try {
        $test();
        echo "ok - $name\n";
    } catch (Throwable $error) {
        $failures++;
        echo "not ok - $name: " . $error->getMessage() . "\n";
    }
}
ob_end_flush();
if ($failures) {
    exit(1);
}
echo 'PASS: ' . count($tests) . " REST API v2 agents tests\n";
