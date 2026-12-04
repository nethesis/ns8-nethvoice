<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

use Psr\Http\Message\ResponseInterface as Response;
use Psr\Http\Message\ServerRequestInterface as Request;

require_once __DIR__ . '/../../lib/agents/Preview.php';
require_once __DIR__ . '/../../lib/agents/Access.php';

const NETHVOICE_V2_AGENTS_COMPONENT = 'AGENTS';
const NETHVOICE_V2_AGENTS_MAX_BODY = 65536;
const NETHVOICE_V2_AGENTS_STATUSES = [403, 404, 409, 413, 422, 503];
const NETHVOICE_V2_AGENTS_SECRETS = ['api_key', 'webhook_secret', 'sip_password'];
const NETHVOICE_V2_AGENTS_REVISION = '/^(0|[1-9][0-9]{0,9})$/D';
const NETHVOICE_V2_AGENTS_PAGE = '/^[1-9][0-9]{0,4}$/D';
const NETHVOICE_V2_AGENTS_RUNS_PAGE_SIZES = ['10', '25', '50', '100'];
const NETHVOICE_V2_AGENTS_DESTINATIONS_PAGE_SIZE = 20;
const NETHVOICE_V2_AGENTS_DESTINATIONS_MAX_PAGE_SIZE = 100;
const NETHVOICE_V2_AGENTS_DESTINATIONS_MAX_OFFSET = 100000;

function nethvoiceV2AgentsEnabled(): bool
{
    return \NethVoice\Agents\Preview::enabled();
}

function nethvoiceV2AgentsService(): object
{
    require_once __DIR__ . '/../../lib/agents/Service.php';

    return new \NethVoice\Agents\Service(FreePBX::Database());
}

function nethvoiceV2AgentsUser(Request $request): string
{
    $user = $request->getAttribute('nethvoice_admin');
    if (!is_string($user) || $user === '') {
        throw new RuntimeException('forbidden', 403);
    }
    \NethVoice\Agents\Access::requireSameOrigin(
        $request->getHeaderLine('Origin'),
        $request->getHeaderLine('Host'),
        $request->getHeaderLine('X-Forwarded-Proto') ?: $request->getUri()->getScheme(),
        $request->getHeaderLine('Sec-Fetch-Site')
    );

    return $user;
}

function nethvoiceV2AgentsRevisionError($value, bool $present): ?array
{
    if (!$present) {
        return nethvoiceV2FieldError('expected_revision', 'required');
    }
    if (!is_int($value) || $value < 0) {
        return nethvoiceV2FieldError('expected_revision', 'invalid_format', is_scalar($value) ? $value : null);
    }

    return null;
}

function nethvoiceV2AgentsBody(Request $request, array $rules): array
{
    $raw = (string) $request->getBody();
    if (strlen($raw) > NETHVOICE_V2_AGENTS_MAX_BODY) {
        nethvoiceV2Fail(413, 'payload too large', 'payload_too_large');
    }
    $body = [];
    if (trim($raw) !== '') {
        $type = strtolower(trim(explode(';', $request->getHeaderLine('Content-Type'))[0]));
        if ($type !== 'application/json') {
            nethvoiceV2Fail(400, 'invalid request body');
        }
        $body = nethvoiceV2Body($request);
    }
    $errors = [];
    if (array_key_exists('keys', $rules)) {
        foreach (array_diff(array_map('strval', array_keys($body)), $rules['keys']) as $key) {
            $errors[] = nethvoiceV2FieldError($key, 'unknown_field');
        }
    }
    if (!empty($rules['revision'])) {
        $error = nethvoiceV2AgentsRevisionError($body['expected_revision'] ?? null, array_key_exists('expected_revision', $body));
        if ($error !== null) {
            $errors[] = $error;
        }
    }
    if (isset($rules['object'])) {
        $field = $rules['object'];
        if (!array_key_exists($field, $body)) {
            $errors[] = nethvoiceV2FieldError($field, 'required');
        } elseif (!is_array($body[$field]) || array_is_list($body[$field])) {
            $errors[] = nethvoiceV2FieldError($field, 'invalid_format');
        }
    }
    if ($errors) {
        nethvoiceV2Invalid($errors);
    }

    return $body;
}

function nethvoiceV2AgentsQueryRevision(Request $request): int
{
    $query = nethvoiceV2Query($request, ['expected_revision']);
    if (!array_key_exists('expected_revision', $query)) {
        nethvoiceV2Invalid([nethvoiceV2AgentsRevisionError(null, false)]);
    }
    if (preg_match(NETHVOICE_V2_AGENTS_REVISION, $query['expected_revision']) !== 1) {
        nethvoiceV2Invalid([nethvoiceV2FieldError('expected_revision', 'invalid_format', $query['expected_revision'])]);
    }

    return (int) $query['expected_revision'];
}

function nethvoiceV2AgentsPublic(array $value): array
{
    return array_diff_key($value, array_flip(NETHVOICE_V2_AGENTS_SECRETS));
}

function nethvoiceV2AgentsMessage(string $code): string
{
    return str_replace('_', ' ', $code);
}

function nethvoiceV2AgentsFailure(Response $response, Throwable $error, ?callable $current = null, string $fallback = 'request_unavailable'): Response
{
    if ($error instanceof NethvoiceV2Error) {
        return nethvoiceV2Error($response, $error->status(), $error->getMessage(), $error->data())->withHeader('Cache-Control', 'no-store');
    }
    $csrf = $error instanceof InvalidArgumentException && $error->getMessage() === 'csrf_invalid';
    $known = $error instanceof RuntimeException && preg_match('/^[a-z_]{1,64}$/D', $error->getMessage()) === 1;
    if (!$known && !$csrf) {
        nethvoiceV2Log('ERROR', NETHVOICE_V2_AGENTS_COMPONENT, 'request failed: ' . get_class($error) . ' at ' . basename($error->getFile()) . ':' . $error->getLine());
    }
    $code = $csrf ? 'csrf_invalid' : ($known ? $error->getMessage() : $fallback);
    $status = $csrf ? 403 : ($known && in_array($error->getCode(), NETHVOICE_V2_AGENTS_STATUSES, true) ? $error->getCode() : 503);
    $field = $error instanceof \NethVoice\Agents\FieldError ? $error->field : null;
    $check = $error instanceof \NethVoice\Agents\FieldError ? $error->webhookCheck : null;
    if ($status === 503 && $known) {
        nethvoiceV2Log('WARNING', NETHVOICE_V2_AGENTS_COMPONENT, "request failed: $code");
    }
    if ($status === 422 && $field !== null) {
        $data = ['type' => 'validation_error', 'errors' => [nethvoiceV2FieldError($field, $code)]];
        if ($check !== null) {
            $data['details'] = ['webhook_check' => $check];
        }

        return nethvoiceV2Error($response, 400, NETHVOICE_V2_VALIDATION_MESSAGE, $data)->withHeader('Cache-Control', 'no-store');
    }
    $details = array_filter(['field' => $field, 'webhook_check' => $check], fn($value) => $value !== null);
    if ($code === 'revision_conflict' && $current !== null) {
        try {
            $revision = $current();
            if (is_int($revision)) {
                $details['revision'] = $revision;
            }
        } catch (Throwable $ignored) {
        }
    }
    $data = ['type' => $code] + ($details ? ['details' => $details] : []);

    return nethvoiceV2Error($response, $status === 422 ? 400 : $status, nethvoiceV2AgentsMessage($code), $data)->withHeader('Cache-Control', 'no-store');
}

function nethvoiceV2AgentsHandle(Request $request, Response $response, array $rules, callable $operation): Response
{
    $service = null;
    try {
        if (!nethvoiceV2AgentsEnabled()) {
            nethvoiceV2NotFound();
        }
        $user = nethvoiceV2AgentsUser($request);
        $query = $request->getQueryParams();
        if (array_key_exists('query', $rules)) {
            $query = nethvoiceV2Query($request, $rules['query']);
        }
        $input = [];
        if (strtoupper($request->getMethod()) !== 'GET') {
            \NethVoice\Agents\Access::requireCsrf($user, $request->getHeaderLine('X-Agents-CSRF'));
            $input = nethvoiceV2AgentsBody($request, $rules['body'] ?? ['keys' => []]);
        }
        if (strtoupper($request->getMethod()) === 'DELETE') {
            $input['expected_revision'] = nethvoiceV2AgentsQueryRevision($request);
        }
        if (session_status() === PHP_SESSION_ACTIVE) {
            session_write_close();
        }
        $service = nethvoiceV2AgentsService();
        [$status, $message, $data] = $operation($service, $input, $query, $user);

        return nethvoiceV2Ok($response, $message, $data, $status)->withHeader('Cache-Control', 'no-store');
    } catch (Throwable $error) {
        $current = isset($rules['current']) && $service !== null ? fn() => ($rules['current'])($service) : null;

        return nethvoiceV2AgentsFailure($response, $error, $current);
    }
}

function nethvoiceV2AgentsProfileRevision(string $id): callable
{
    return fn(object $service) => $service->get($id)['revision'] ?? null;
}

function nethvoiceV2AgentsTrunkRevision(string $id): callable
{
    return function (object $service) use ($id) {
        foreach ($service->trunks() as $trunk) {
            if (($trunk['binding_id'] ?? null) === $id) {
                return $trunk['revision'] ?? null;
            }
        }

        return null;
    };
}

function nethvoiceV2AgentsAccess(Request $request, Response $response, array $args): Response
{
    try {
        if (!nethvoiceV2AgentsEnabled()) {
            nethvoiceV2NotFound();
        }
        nethvoiceV2Query($request, []);
        $user = nethvoiceV2AgentsUser($request);
        $access = \NethVoice\Agents\Access::envelope($user);
        session_write_close();

        return nethvoiceV2Ok($response, 'voice agents access', ['access' => $access])->withHeader('Cache-Control', 'no-store');
    } catch (Throwable $error) {
        return nethvoiceV2AgentsFailure($response, $error, null, 'access_unavailable');
    }
}

function nethvoiceV2AgentsCatalog(Request $request, Response $response, array $args): Response
{
    return nethvoiceV2AgentsHandle($request, $response, ['query' => []], fn($service) => [200, 'voice agents catalog', ['catalog' => $service->catalog()]]);
}

function nethvoiceV2AgentsPagination(int $page, int $pageSize, int $total): array
{
    $pages = intdiv($total + $pageSize - 1, $pageSize);

    return [
        'page' => $page,
        'page_size' => $pageSize,
        'total_count' => $total,
        'total_pages' => $pages,
        'has_next' => $page < $pages,
        'has_prev' => $page > 1,
    ];
}

function nethvoiceV2AgentsPageNumber(array $query, string $key, int $default, int $max): int
{
    if (!array_key_exists($key, $query)) {
        return $default;
    }
    $value = (string) $query[$key];
    if (preg_match(NETHVOICE_V2_AGENTS_PAGE, $value) !== 1 || (int) $value > $max) {
        nethvoiceV2Invalid([nethvoiceV2FieldError($key, $key === 'page' ? 'invalid_page' : 'invalid_page_size', $value)]);
    }

    return (int) $value;
}

function nethvoiceV2AgentsRunPage(array $result): array
{
    $page = (int) ($result['page'] ?? 1);
    $pageSize = max(1, (int) ($result['page_size'] ?? 1));
    $items = array_values($result['items'] ?? []);

    return ['runs' => $items, 'pagination' => nethvoiceV2AgentsPagination($page, $pageSize, (int) ($result['total'] ?? 0))];
}

function nethvoiceV2AgentsDestinations(Request $request, Response $response, array $args): Response
{
    $rules = ['query' => ['query', 'type', 'agent_id', 'page', 'page_size']];

    return nethvoiceV2AgentsHandle($request, $response, $rules, function ($service, $input, $query) {
        $pageSize = nethvoiceV2AgentsPageNumber($query, 'page_size', NETHVOICE_V2_AGENTS_DESTINATIONS_PAGE_SIZE, NETHVOICE_V2_AGENTS_DESTINATIONS_MAX_PAGE_SIZE);
        $page = nethvoiceV2AgentsPageNumber($query, 'page', 1, intdiv(NETHVOICE_V2_AGENTS_DESTINATIONS_MAX_OFFSET, $pageSize) + 1);
        $filters = array_diff_key($query, ['page' => true, 'page_size' => true]);
        $result = $service->destinations($filters + ['offset' => (string) (($page - 1) * $pageSize), 'limit' => (string) $pageSize]);

        return [200, 'voice agents destinations', [
            'destinations' => array_values($result['items'] ?? []),
            'modules' => (object) ($result['modules'] ?? []),
            'unavailable_ids' => array_values($result['unavailable_ids'] ?? []),
            'pagination' => nethvoiceV2AgentsPagination($page, $pageSize, (int) ($result['total'] ?? 0)),
        ]];
    });
}

function nethvoiceV2AgentsProfiles(Request $request, Response $response, array $args): Response
{
    return nethvoiceV2AgentsHandle($request, $response, ['query' => []], fn($service) => [200, 'voice agents listed', ['profiles' => $service->profiles()]]);
}

function nethvoiceV2AgentsProfile(Request $request, Response $response, array $args): Response
{
    return nethvoiceV2AgentsHandle($request, $response, ['query' => []], fn($service) => [200, 'voice agent', ['profile' => $service->profile($args['id'])]]);
}

function nethvoiceV2AgentsCreateProfile(Request $request, Response $response, array $args): Response
{
    $rules = ['query' => [], 'body' => ['keys' => ['expected_revision', 'profile'], 'revision' => true, 'object' => 'profile']];

    return nethvoiceV2AgentsHandle($request, $response, $rules, function ($service, $input, $query, $user) {
        $profile = $service->save(null, $input['profile'], $input['expected_revision'], $user);
        nethvoiceV2Log('INFO', NETHVOICE_V2_AGENTS_COMPONENT, "voice agent {$profile['agent_id']} created");

        return [201, 'voice agent created', ['id' => $profile['agent_id'], 'profile' => $profile]];
    });
}

function nethvoiceV2AgentsUpdateProfile(Request $request, Response $response, array $args): Response
{
    $id = $args['id'];
    $rules = ['query' => [], 'body' => ['keys' => ['expected_revision', 'profile'], 'revision' => true, 'object' => 'profile'], 'current' => nethvoiceV2AgentsProfileRevision($id)];

    return nethvoiceV2AgentsHandle($request, $response, $rules, function ($service, $input, $query, $user) use ($id) {
        $profile = $service->save($id, $input['profile'], $input['expected_revision'], $user);
        nethvoiceV2Log('INFO', NETHVOICE_V2_AGENTS_COMPONENT, "voice agent $id saved at revision {$profile['revision']}");

        return [200, 'voice agent saved', ['profile' => $profile]];
    });
}

function nethvoiceV2AgentsDeleteProfile(Request $request, Response $response, array $args): Response
{
    $id = $args['id'];
    $rules = ['body' => ['keys' => []], 'current' => nethvoiceV2AgentsProfileRevision($id)];

    return nethvoiceV2AgentsHandle($request, $response, $rules, function ($service, $input, $query, $user) use ($id) {
        $service->remove($id, $input['expected_revision'], $user);
        nethvoiceV2Log('INFO', NETHVOICE_V2_AGENTS_COMPONENT, "voice agent $id deleted");

        return [200, 'voice agent deleted', null];
    });
}

function nethvoiceV2AgentsPublishProfile(Request $request, Response $response, array $args): Response
{
    $id = $args['id'];
    $rules = ['query' => [], 'body' => ['keys' => ['expected_revision'], 'revision' => true], 'current' => nethvoiceV2AgentsProfileRevision($id)];

    return nethvoiceV2AgentsHandle($request, $response, $rules, function ($service, $input, $query, $user) use ($id) {
        $profile = $service->publish($id, $input['expected_revision'], $user);
        nethvoiceV2Log('INFO', NETHVOICE_V2_AGENTS_COMPONENT, "voice agent $id published");

        return [200, 'voice agent published', ['profile' => $profile]];
    });
}

function nethvoiceV2AgentsTrunks(Request $request, Response $response, array $args): Response
{
    return nethvoiceV2AgentsHandle($request, $response, ['query' => []], fn($service) => [200, 'voice agents trunks listed', ['trunks' => array_map('nethvoiceV2AgentsPublic', $service->trunks())]]);
}

function nethvoiceV2AgentsCreateTrunk(Request $request, Response $response, array $args): Response
{
    $rules = ['query' => [], 'body' => ['keys' => ['expected_revision', 'trunk'], 'revision' => true, 'object' => 'trunk']];

    return nethvoiceV2AgentsHandle($request, $response, $rules, function ($service, $input, $query, $user) {
        $trunk = nethvoiceV2AgentsPublic($service->saveTrunk(null, $input['trunk'], $input['expected_revision'], $user));
        nethvoiceV2Log('INFO', NETHVOICE_V2_AGENTS_COMPONENT, "voice agents trunk {$trunk['binding_id']} created, sync " . ($trunk['sync_status'] ?? 'unknown'));

        return [201, 'voice agents trunk created', ['id' => $trunk['binding_id'], 'trunk' => $trunk]];
    });
}

function nethvoiceV2AgentsTrunkModels(Request $request, Response $response, array $args): Response
{
    $rules = ['query' => [], 'body' => ['keys' => ['provider', 'binding_id', 'api_key', 'credential_mode', 'test', 'openai_project_id', 'webhook_secret']]];

    return nethvoiceV2AgentsHandle($request, $response, $rules, fn($service, $input) => [200, 'voice agents models', ['models' => nethvoiceV2AgentsPublic($service->models($input))]]);
}

function nethvoiceV2AgentsUpdateTrunk(Request $request, Response $response, array $args): Response
{
    $id = $args['id'];
    $rules = ['query' => [], 'body' => ['keys' => ['expected_revision', 'trunk'], 'revision' => true, 'object' => 'trunk'], 'current' => nethvoiceV2AgentsTrunkRevision($id)];

    return nethvoiceV2AgentsHandle($request, $response, $rules, function ($service, $input, $query, $user) use ($id) {
        $trunk = nethvoiceV2AgentsPublic($service->saveTrunk($id, $input['trunk'], $input['expected_revision'], $user));
        nethvoiceV2Log('INFO', NETHVOICE_V2_AGENTS_COMPONENT, "voice agents trunk $id saved, sync " . ($trunk['sync_status'] ?? 'unknown'));

        return [200, 'voice agents trunk saved', ['trunk' => $trunk]];
    });
}

function nethvoiceV2AgentsDeleteTrunk(Request $request, Response $response, array $args): Response
{
    $id = $args['id'];
    $rules = ['body' => ['keys' => []], 'current' => nethvoiceV2AgentsTrunkRevision($id)];

    return nethvoiceV2AgentsHandle($request, $response, $rules, function ($service, $input, $query, $user) use ($id) {
        $result = $service->removeTrunk($id, $input['expected_revision'], $user);
        nethvoiceV2Log('INFO', NETHVOICE_V2_AGENTS_COMPONENT, "voice agents trunk $id deleted, sync " . ($result['sync_status'] ?? 'unknown'));

        return [200, 'voice agents trunk deleted', ['sync_status' => $result['sync_status'] ?? null]];
    });
}

function nethvoiceV2AgentsTrunkVoices(Request $request, Response $response, array $args): Response
{
    return nethvoiceV2AgentsHandle($request, $response, ['query' => []], fn($service) => [200, 'voice agents voices', ['voices' => $service->voices($args['id'])]]);
}

function nethvoiceV2AgentsTrunkWebhook(Request $request, Response $response, array $args): Response
{
    $id = $args['id'];
    $rules = ['query' => [], 'body' => ['keys' => ['expected_revision'], 'revision' => true], 'current' => nethvoiceV2AgentsTrunkRevision($id)];

    return nethvoiceV2AgentsHandle($request, $response, $rules, function ($service, $input, $query, $user) use ($id) {
        $trunk = nethvoiceV2AgentsPublic($service->configureWebhook($id, $input['expected_revision'], $user));
        nethvoiceV2Log('INFO', NETHVOICE_V2_AGENTS_COMPONENT, "voice agents trunk $id webhook configured");

        return [200, 'voice agents webhook configured', ['trunk' => $trunk]];
    });
}

function nethvoiceV2AgentsSync(Request $request, Response $response, array $args): Response
{
    $rules = ['query' => [], 'body' => ['keys' => ['retry']]];

    return nethvoiceV2AgentsHandle($request, $response, $rules, function ($service, $input, $query, $user) {
        $result = $service->synchronize($user);
        nethvoiceV2Log('INFO', NETHVOICE_V2_AGENTS_COMPONENT, "voice agents synchronized, sync " . ($result['sync_status'] ?? 'unknown'));

        return [200, 'voice agents synchronized', ['sync_status' => $result['sync_status'] ?? null]];
    });
}

function nethvoiceV2AgentsRunFilters(array $filters): int
{
    $page = $filters['page'] ?? '1';
    if ((!is_string($page) && !is_int($page)) || preg_match(NETHVOICE_V2_AGENTS_PAGE, (string) $page) !== 1) {
        nethvoiceV2Invalid([nethvoiceV2FieldError('page', 'invalid_page', is_scalar($page) ? $page : null)]);
    }
    $pageSize = $filters['page_size'] ?? null;
    if ($pageSize !== null && ((!is_string($pageSize) && !is_int($pageSize)) || !in_array((string) $pageSize, NETHVOICE_V2_AGENTS_RUNS_PAGE_SIZES, true))) {
        nethvoiceV2Invalid([nethvoiceV2FieldError('page_size', 'invalid_page_size', is_scalar($pageSize) ? $pageSize : null)]);
    }
    if (isset($filters['agent_id']) && !is_string($filters['agent_id'])) {
        nethvoiceV2Invalid([nethvoiceV2FieldError('agent_id', 'invalid_identifier')]);
    }

    return (int) $page;
}

function nethvoiceV2AgentsRuns(Request $request, Response $response, array $args): Response
{
    return nethvoiceV2AgentsHandle($request, $response, [], function ($service, $input, $query) {
        $page = nethvoiceV2AgentsRunFilters($query);

        return [200, 'voice agents runs', nethvoiceV2AgentsRunPage($service->runs($query['agent_id'] ?? null, $page, $query))];
    });
}

function nethvoiceV2AgentsSearchRuns(Request $request, Response $response, array $args): Response
{
    return nethvoiceV2AgentsHandle($request, $response, ['query' => [], 'body' => []], function ($service, $input) {
        nethvoiceV2AgentsRunFilters($input);

        return [200, 'voice agents runs', nethvoiceV2AgentsRunPage($service->searchRuns($input))];
    });
}

function nethvoiceV2AgentsRun(Request $request, Response $response, array $args): Response
{
    return nethvoiceV2AgentsHandle($request, $response, ['query' => []], fn($service) => [200, 'voice agents run', ['run' => $service->run($args['id'])]]);
}

function nethvoiceV2AgentsRunTrace(Request $request, Response $response, array $args): Response
{
    return nethvoiceV2AgentsHandle($request, $response, [], function ($service, $input, $query) use ($args) {
        $trace = $service->trace($args['id'], $query);
        $cursor = is_string($trace['next_cursor'] ?? null) && $trace['next_cursor'] !== '' ? $trace['next_cursor'] : null;

        return [200, 'voice agents run trace', [
            'trace' => array_values($trace['items'] ?? []),
            'pagination' => ['has_next' => $cursor !== null, 'next_cursor' => $cursor],
        ]];
    });
}

function nethvoiceV2AgentsMonitoringSummary(Request $request, Response $response, array $args): Response
{
    return nethvoiceV2AgentsHandle($request, $response, [], fn($service, $input, $query) => [200, 'voice agents monitoring summary', ['summary' => $service->monitoringSummary($query)]]);
}

function nethvoiceV2AgentsMonitoringHealth(Request $request, Response $response, array $args): Response
{
    return nethvoiceV2AgentsHandle($request, $response, ['query' => []], fn($service) => [200, 'voice agents monitoring health', ['health' => $service->monitoringHealth()]]);
}
