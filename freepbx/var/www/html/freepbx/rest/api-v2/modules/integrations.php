<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

use Psr\Http\Message\ResponseInterface as Response;
use Psr\Http\Message\ServerRequestInterface as Request;

require_once __DIR__ . '/../../lib/libSecurity.php';
require_once __DIR__ . '/../../lib/libCTI.php';
require_once __DIR__ . '/../../lib/libMiddleware.php';
require_once __DIR__ . '/../../lib/libUsers.php';
require_once __DIR__ . '/../../lib/libStreaming.php';
require_once __DIR__ . '/../../lib/libDoorPhones.php';
require_once __DIR__ . '/../../lib/libParamUrls.php';
require_once __DIR__ . '/../../lib/libPhonebook.php';
require_once __DIR__ . '/../../lib/libCTIGroups.php';
require_once __DIR__ . '/../../lib/libCTIIntegrations.php';
require_once __DIR__ . '/../../lib/libAdminPhone.php';
require_once __DIR__ . '/../../lib/libTextToSpeech.php';

const NETHVOICE_V2_INTEGRATIONS = 'INTEGRATIONS';
const NETHVOICE_V2_DBCONN_FIELDS = ['name', 'type', 'host', 'port', 'username', 'password'];
const NETHVOICE_V2_CARD_FIELDS = ['name', 'query', 'template', 'dbconn_id', 'profiles'];
const NETHVOICE_V2_TEMPLATE_NAME = '/^[a-z0-9]{1,64}$/D';
const NETHVOICE_V2_PARAMURL_FIELDS = ['name', 'url', 'profile_id', 'only_queues'];
const NETHVOICE_V2_VIDEO_FIELDS = ['name', 'url', 'username', 'password', 'extension', 'gates', 'tls_skip_verify', 'profiles', 'door_phone', 'door_phone_confirm_address'];
const NETHVOICE_V2_VIDEO_TEST_FIELDS = ['url', 'username', 'password', 'name', 'tls_skip_verify', 'door_phone', 'door_phone_confirm_address', 'preview'];
const NETHVOICE_V2_VIDEO_NAMES = ['descr' => 'name', 'exten' => 'extension', 'user' => 'username', 'secret' => 'password', 'has_secret' => 'has_password'];
const NETHVOICE_V2_PHONEBOOK_FIELDS = ['name', 'db_type', 'host', 'port', 'username', 'password', 'db_name', 'query', 'url', 'mapping', 'interval', 'access', 'enabled'];
const NETHVOICE_V2_PHONEBOOK_NAMES = ['type' => 'name', 'dbtype' => 'db_type', 'dbname' => 'db_name', 'user' => 'username'];
const NETHVOICE_V2_PHONEBOOK_DATABASES = ['mysql', 'mssql'];
const NETHVOICE_V2_PHONEBOOK_TEXT_FIELDS = ['host', 'port', 'user', 'password', 'dbname', 'query', 'url', 'username'];
const NETHVOICE_V2_PHONEBOOK_INTERVAL_MAX = 525600;
const NETHVOICE_V2_PHONEBOOK_UPLOAD_MAX_BYTES = 8388608;
const NETHVOICE_V2_TTS_FIELDS = ['monthly_characters', 'user_monthly_characters'];
const NETHVOICE_V2_PBX_DATABASE = 'the database of the PBX is reserved to the superadmin';

function nethvoiceV2IntegrationsCti()
{
    return NethCTI::Database();
}

function nethvoiceV2IntegrationsFreepbx()
{
    return FreePBX::Database();
}

function nethvoiceV2IntegrationsStreamingDb(): \PDO
{
    return FreePBX::Database();
}

function nethvoiceV2IntegrationsPhonebookDb(): \PDO
{
    return phonebookDatabase();
}

function nethvoiceV2IntegrationsImportsDb(): \PDO
{
    return FreePBX::Database();
}

function nethvoiceV2IntegrationsTextToSpeechDb()
{
    return textToSpeechDatabase();
}

function nethvoiceV2IntegrationsApply(): void
{
    system('/var/www/html/freepbx/rest/lib/retrieveHelper.sh > /dev/null &');
}

function nethvoiceV2IntegrationsLog(string $message): void
{
    nethvoiceV2Log('INFO', NETHVOICE_V2_INTEGRATIONS, $message);
}

function nethvoiceV2IntegrationsId(array $args, string $name = 'id'): int
{
    $value = (string) ($args[$name] ?? '');
    if (preg_match('/^[1-9][0-9]{0,8}$/D', $value) !== 1) {
        nethvoiceV2Fail(400, "invalid $name");
    }

    return (int) $value;
}

function nethvoiceV2IntegrationsCheck(array $errors): void
{
    if ($errors) {
        nethvoiceV2Invalid($errors);
    }
}

function nethvoiceV2IntegrationsRenameKeys(array $item, array $names): array
{
    $renamed = [];
    foreach ($item as $key => $value) {
        $renamed[$names[$key] ?? $key] = $value;
    }

    return $renamed;
}

function nethvoiceV2IntegrationsErrorKey(string $key, array $names): string
{
    if (preg_match('/^([^.\[]+)(.*)$/s', $key, $parts) !== 1) {
        return $key;
    }

    return ($names[$parts[1]] ?? $parts[1]) . $parts[2];
}

function nethvoiceV2IntegrationsNamed(array $names, callable $operation)
{
    try {
        return $operation();
    } catch (NethvoiceV2Error $error) {
        $data = $error->data();
        if (is_array($data['errors'] ?? null)) {
            $data['errors'] = array_map(fn($item) => is_array($item) && is_string($item['key'] ?? null) ? ['key' => nethvoiceV2IntegrationsErrorKey($item['key'], $names)] + $item : $item, $data['errors']);
        }
        throw new NethvoiceV2Error($error->status(), $error->getMessage(), $data);
    }
}

function nethvoiceV2IntegrationsText(array $body, string $key, int $max, array &$errors, bool $required = true, bool $trim = true): ?string
{
    if (!array_key_exists($key, $body) || $body[$key] === null) {
        if ($required) {
            $errors[] = nethvoiceV2FieldError($key, 'required');
        }
        return null;
    }
    $value = $body[$key];
    if (!is_string($value)) {
        $errors[] = nethvoiceV2FieldError($key, 'invalid_format');
        return null;
    }
    $value = $trim ? trim($value) : $value;
    if ($value === '' && $required) {
        $errors[] = nethvoiceV2FieldError($key, 'required');
        return null;
    }
    if (!ctiIsStorableText($value, $max)) {
        $errors[] = nethvoiceV2FieldError($key, mb_strlen($value) > $max ? 'too_long' : 'invalid_format');
        return null;
    }

    return $value;
}

function nethvoiceV2IntegrationsIntList($value, string $key, array &$errors): ?array
{
    if (!is_array($value) || !array_is_list($value)) {
        $errors[] = nethvoiceV2FieldError($key, 'invalid_format');
        return null;
    }
    foreach ($value as $item) {
        if (!is_int($item) || $item < 1) {
            $errors[] = nethvoiceV2FieldError($key, 'invalid_format', is_scalar($item) ? $item : null);
            return null;
        }
    }
    $value = array_values(array_unique($value));
    sort($value);

    return $value;
}

function nethvoiceV2IntegrationsProfileIds(): array
{
    $sth = nethvoiceV2IntegrationsFreepbx()->prepare('SELECT id FROM rest_cti_profiles');
    $sth->execute();

    return array_map('intval', $sth->fetchAll(PDO::FETCH_COLUMN) ?: []);
}

function nethvoiceV2IntegrationsCheckProfiles(?array $profiles, string $key, array &$errors): void
{
    if (!$profiles) {
        return;
    }
    $missing = array_values(array_diff($profiles, nethvoiceV2IntegrationsProfileIds()));
    if ($missing) {
        $errors[] = nethvoiceV2FieldError($key, 'not_found', $missing[0]);
    }
}

function nethvoiceV2IntegrationsForbidden(string $message, ?string $field = null): never
{
    nethvoiceV2Fail(403, $message, 'forbidden', $field === null ? [] : ['errors' => [nethvoiceV2FieldError($field, 'forbidden')]]);
}

function nethvoiceV2IntegrationsFieldFail(string $message, string $field, string $code = 'invalid_format', $value = null): never
{
    nethvoiceV2Invalid([nethvoiceV2FieldError($field, $code, $value)], ['message' => $message]);
}

function nethvoiceV2IntegrationsSuperadmin(Request $request): bool
{
    return nethvoiceRequestIsSuperadmin($request);
}

function nethvoiceV2IntegrationsDbConnection(array $row): array
{
    return [
        'id' => (int) $row['id'],
        'name' => (string) ($row['name'] ?? ''),
        'type' => (string) ($row['type'] ?? ''),
        'host' => (string) ($row['host'] ?? ''),
        'port' => (string) ($row['port'] ?? ''),
        'username' => (string) ($row['user'] ?? ''),
        'has_password' => (string) ($row['pass'] ?? '') !== '',
        'builtin' => nethvoiceIsBuiltinDbConnection($row),
        'pbx_server' => nethvoiceTargetsBuiltinDbConnection($row),
    ];
}

function nethvoiceV2IntegrationsDbConnectionInput(array $body, bool $create): array
{
    $errors = [];
    $data = [];
    foreach (['name' => 64, 'host' => 128, 'username' => 64] as $field => $max) {
        if ($create || array_key_exists($field, $body)) {
            $data[$field === 'username' ? 'user' : $field] = nethvoiceV2IntegrationsText($body, $field, $max, $errors);
        }
    }
    if ($create || array_key_exists('type', $body)) {
        $type = $body['type'] ?? null;
        if ($type === null) {
            $errors[] = nethvoiceV2FieldError('type', 'required');
        } elseif (!is_string($type) || !array_key_exists($type, CTI_DBCONN_TYPES)) {
            $errors[] = nethvoiceV2FieldError('type', 'invalid_format', is_scalar($type) ? $type : null);
        } else {
            $data['type'] = $type;
        }
    }
    if ($create || array_key_exists('port', $body)) {
        $port = $body['port'] ?? null;
        $port = is_int($port) ? (string) $port : (is_string($port) ? trim($port) : $port);
        if ($port === null || $port === '') {
            $errors[] = nethvoiceV2FieldError('port', 'required');
        } elseif (!is_string($port) || preg_match('/^[0-9]{1,5}$/D', $port) !== 1 || (int) $port < 1 || (int) $port > 65535) {
            $errors[] = nethvoiceV2FieldError('port', 'out_of_range', is_scalar($port) ? $port : null);
        } else {
            $data['port'] = $port;
        }
    }
    if (array_key_exists('password', $body) || $create) {
        $pass = $body['password'] ?? null;
        if ($pass === null || $pass === '') {
            if ($create) {
                $errors[] = nethvoiceV2FieldError('password', 'required');
            }
        } elseif (!is_string($pass) || !ctiIsStorableText($pass, 64)) {
            $errors[] = nethvoiceV2FieldError('password', is_string($pass) && mb_strlen($pass) > 64 ? 'too_long' : 'invalid_format');
        } else {
            $data['pass'] = $pass;
        }
    }
    nethvoiceV2IntegrationsCheck($errors);

    return $data;
}

function nethvoiceV2IntegrationsCheckDbTarget(Request $request, ?int $id, array $data): void
{
    if (nethvoiceV2IntegrationsSuperadmin($request)) {
        return;
    }
    if (nethvoiceDbConnectionSaveStatus($id, $data, new NethvoiceDatabaseLookup()) === 403) {
        nethvoiceV2IntegrationsForbidden(NETHVOICE_V2_PBX_DATABASE, 'host');
    }
}

function nethvoiceV2IntegrationsDbConnectionDuplicated($dbh, array $connection, ?int $id): void
{
    if (ctiDbConnectionDuplicated($dbh, $connection, $id)) {
        nethvoiceV2AlreadyExists('name', is_scalar($connection['name'] ?? null) ? (string) $connection['name'] : null, CTI_DBCONN_DUPLICATE);
    }
}

function nethvoiceV2DbConnections(Request $request, Response $response, array $args): Response
{
    nethvoiceV2Query($request, []);
    $connections = array_map('nethvoiceV2IntegrationsDbConnection', ctiDbConnections(nethvoiceV2IntegrationsCti()));
    usort($connections, fn($a, $b) => $a['id'] <=> $b['id']);

    return nethvoiceV2Ok($response, 'database connections listed', ['db_connections' => $connections]);
}

function nethvoiceV2DbConnectionTypes(Request $request, Response $response, array $args): Response
{
    $types = [];
    foreach (CTI_DBCONN_TYPES as $id => $label) {
        $types[] = ['id' => $id, 'label' => $label];
    }

    return nethvoiceV2Ok($response, 'database connection types listed', ['types' => $types]);
}

function nethvoiceV2CreateDbConnection(Request $request, Response $response, array $args): Response
{
    $data = nethvoiceV2IntegrationsDbConnectionInput(nethvoiceV2Body($request, NETHVOICE_V2_DBCONN_FIELDS), true);
    nethvoiceV2IntegrationsCheckDbTarget($request, null, $data);
    $dbh = nethvoiceV2IntegrationsCti();
    nethvoiceV2IntegrationsDbConnectionDuplicated($dbh, $data, null);
    $id = ctiCreateDbConnection($dbh, $data);
    nethvoiceV2IntegrationsApply();
    nethvoiceV2IntegrationsLog("database connection $id created");

    return nethvoiceV2Created($response, 'database connection created', ['id' => $id]);
}

function nethvoiceV2UpdateDbConnection(Request $request, Response $response, array $args): Response
{
    $id = nethvoiceV2IntegrationsId($args);
    $body = nethvoiceV2Body($request, NETHVOICE_V2_DBCONN_FIELDS);
    if (!$body) {
        nethvoiceV2Invalid([nethvoiceV2FieldError('name', 'required')]);
    }
    $data = nethvoiceV2IntegrationsDbConnectionInput($body, false);
    $dbh = nethvoiceV2IntegrationsCti();
    $stored = ctiStoredDbConnection($dbh, $id);
    if ($stored === null) {
        nethvoiceV2NotFound('database connection not found');
    }
    nethvoiceV2IntegrationsCheckDbTarget($request, $id, $data);
    $data = nethvoiceKeepStoredPassword($data, $stored, 'pass', CTI_DBCONN_TARGET_FIELDS);
    if ($data === null) {
        nethvoiceV2IntegrationsFieldFail(CTI_DBCONN_PASSWORD_REQUIRED, 'password', 'required');
    }
    nethvoiceV2IntegrationsDbConnectionDuplicated($dbh, array_merge($stored, $data), $id);
    if ($data) {
        ctiUpdateDbConnection($dbh, $id, $data);
        nethvoiceV2IntegrationsApply();
    }
    nethvoiceV2IntegrationsLog("database connection $id updated");

    return nethvoiceV2Ok($response, 'database connection updated');
}

function nethvoiceV2DeleteDbConnection(Request $request, Response $response, array $args): Response
{
    $id = nethvoiceV2IntegrationsId($args);
    $dbh = nethvoiceV2IntegrationsCti();
    $stored = ctiStoredDbConnection($dbh, $id);
    if ($stored === null) {
        nethvoiceV2NotFound('database connection not found');
    }
    if (!nethvoiceV2IntegrationsSuperadmin($request) && nethvoiceTargetsBuiltinDbConnection($stored)) {
        nethvoiceV2IntegrationsForbidden(NETHVOICE_V2_PBX_DATABASE, 'host');
    }
    ctiDeleteDbConnection($dbh, $id);
    nethvoiceV2IntegrationsLog("database connection $id deleted");

    return nethvoiceV2Ok($response, 'database connection deleted');
}

function nethvoiceV2TestDbConnection(Request $request, Response $response, array $args): Response
{
    $body = nethvoiceV2Body($request, [...NETHVOICE_V2_DBCONN_FIELDS, 'id']);
    $errors = [];
    $id = null;
    if (array_key_exists('id', $body) && $body['id'] !== null) {
        if (!is_int($body['id']) || $body['id'] < 1) {
            $errors[] = nethvoiceV2FieldError('id', 'invalid_format', is_scalar($body['id']) ? $body['id'] : null);
        } else {
            $id = $body['id'];
        }
    }
    $user = array_key_exists('username', $body) ? nethvoiceV2IntegrationsText($body, 'username', 64, $errors, false) : '';
    $pass = $body['password'] ?? '';
    if (!is_string($pass) || !ctiIsStorableText($pass, 64)) {
        $errors[] = nethvoiceV2FieldError('password', 'invalid_format');
    }
    nethvoiceV2IntegrationsCheck($errors);
    $target = array_intersect_key($body, array_flip(['name', 'type', 'host', 'port']));
    foreach (['name', 'type', 'host', 'port'] as $field) {
        $target[$field] = $target[$field] ?? null;
    }
    $connection = nethvoiceV2IntegrationsDbConnectionInput($target + ['username' => 'unused', 'password' => 'unused'], true);
    $connection['user'] = $user ?? '';
    $connection['pass'] = $pass;
    if ($pass === '' && $id !== null) {
        $stored = ctiStoredDbConnection(nethvoiceV2IntegrationsCti(), $id);
        if ($stored === null) {
            nethvoiceV2NotFound('database connection not found');
        }
        $connection = nethvoiceKeepStoredPassword($connection, $stored, 'pass', CTI_DBCONN_TARGET_FIELDS);
        if ($connection === null) {
            nethvoiceV2IntegrationsFieldFail(CTI_DBCONN_PASSWORD_REQUIRED, 'password', 'required');
        }
        $connection['pass'] = $connection['pass'] ?? '';
    }
    if (!nethvoiceV2IntegrationsSuperadmin($request)
        && nethvoiceDbConnectionTestStatus(['id' => $id === null ? '' : (string) $id] + $connection, new NethvoiceDatabaseLookup()) === 403) {
        nethvoiceV2IntegrationsForbidden(NETHVOICE_V2_PBX_DATABASE, 'host');
    }
    $result = ctiTestDbConnection($connection);
    if ($result === null) {
        nethvoiceV2Fail(502, 'cannot reach the CTI server', 'bad_gateway');
    }

    return nethvoiceV2Ok($response, 'database connection tested', ['connected' => $result]);
}

function nethvoiceV2IntegrationsCard(array $card): array
{
    $template = is_array($card['template']) ? $card['template']['name'] . (!empty($card['template']['custom']) ? '_custom' : '') : (string) $card['template'];
    $dbconn = $card['dbconn_id'] ?? null;

    return [
        'id' => (int) $card['id'],
        'name' => (string) $card['name'],
        'query' => (string) $card['query'],
        'template' => $template,
        'dbconn_id' => $dbconn === null || $dbconn === '' ? null : (int) $dbconn,
        'profiles' => array_map('intval', array_values($card['profiles'] ?? [])),
    ];
}

function nethvoiceV2IntegrationsTemplateExists(string $template): bool
{
    return nethvoiceIsValidCardTemplate($template) && is_file(CTI_CARD_TEMPLATES_DIR . '/' . $template . '.ejs');
}

function nethvoiceV2IntegrationsCardInput(array $body, bool $create, $dbh, ?int $id): array
{
    $errors = [];
    $data = [];
    if ($create || array_key_exists('name', $body)) {
        $name = $body['name'] ?? null;
        $issue = ctiCustomerCardNameIssue($name);
        if ($issue !== null) {
            $errors[] = nethvoiceV2FieldError('name', is_string($name) && trim($name) !== '' ? (mb_strlen($name) > CTI_CARD_NAME_MAX_LENGTH ? 'too_long' : 'invalid_format') : 'required');
        } else {
            $data['name'] = trim($name);
        }
    }
    if ($create || array_key_exists('query', $body)) {
        $query = $body['query'] ?? null;
        $decoded = is_string($query) ? base64_decode($query, true) : false;
        if ($query === null || $query === '') {
            $errors[] = nethvoiceV2FieldError('query', 'required');
        } elseif ($decoded === false || trim($decoded) === '') {
            $errors[] = nethvoiceV2FieldError('query', 'invalid_format');
        } else {
            $data['query'] = $query;
        }
    }
    if ($create || array_key_exists('template', $body)) {
        $template = $body['template'] ?? null;
        if ($template === null || $template === '') {
            $errors[] = nethvoiceV2FieldError('template', 'required');
        } elseif (!nethvoiceIsValidCardTemplate($template)) {
            $errors[] = nethvoiceV2FieldError('template', 'invalid_format', is_scalar($template) ? $template : null);
        } elseif (!nethvoiceV2IntegrationsTemplateExists($template)) {
            $errors[] = nethvoiceV2FieldError('template', 'not_found', $template);
        } else {
            $data['template'] = $template;
        }
    }
    if ($create || array_key_exists('dbconn_id', $body)) {
        $dbconn = $body['dbconn_id'] ?? null;
        if ($dbconn === null) {
            $errors[] = nethvoiceV2FieldError('dbconn_id', 'required');
        } elseif (!is_int($dbconn) || $dbconn < 1) {
            $errors[] = nethvoiceV2FieldError('dbconn_id', 'invalid_format', is_scalar($dbconn) ? $dbconn : null);
        } elseif (ctiStoredDbConnection($dbh, $dbconn) === null) {
            $errors[] = nethvoiceV2FieldError('dbconn_id', 'not_found', $dbconn);
        } else {
            $data['dbconn_id'] = $dbconn;
        }
    }
    if ($create || array_key_exists('profiles', $body)) {
        $profiles = nethvoiceV2IntegrationsIntList($body['profiles'] ?? null, 'profiles', $errors);
        nethvoiceV2IntegrationsCheckProfiles($profiles, 'profiles', $errors);
        if ($profiles !== null) {
            $data['profiles'] = $profiles;
        }
    }
    nethvoiceV2IntegrationsCheck($errors);
    if (isset($data['name']) && ctiCustomerCardNameInUse($dbh, $data['name'], $id)) {
        nethvoiceV2AlreadyExists('name', $data['name'], CTI_CARD_NAME_IN_USE);
    }

    return $data;
}

function nethvoiceV2CustomerCards(Request $request, Response $response, array $args): Response
{
    nethvoiceV2Query($request, []);
    $cards = array_map('nethvoiceV2IntegrationsCard', ctiCustomerCards(nethvoiceV2IntegrationsCti(), nethvoiceV2IntegrationsFreepbx(), []));
    usort($cards, fn($a, $b) => $a['id'] <=> $b['id']);

    return nethvoiceV2Ok($response, 'customer cards listed', ['customer_cards' => $cards]);
}

function nethvoiceV2CreateCustomerCard(Request $request, Response $response, array $args): Response
{
    $body = nethvoiceV2Body($request, NETHVOICE_V2_CARD_FIELDS);
    $dbh = nethvoiceV2IntegrationsCti();
    $data = nethvoiceV2IntegrationsCardInput($body, true, $dbh, null);
    if (!nethvoiceV2IntegrationsSuperadmin($request)
        && nethvoiceCustomerCardCreateStatus(['dbconn_id' => $data['dbconn_id']], new NethvoiceDatabaseLookup()) === 403) {
        nethvoiceV2IntegrationsForbidden(NETHVOICE_V2_PBX_DATABASE, 'dbconn_id');
    }
    $id = ctiCreateCustomerCard($dbh, nethvoiceV2IntegrationsFreepbx(), $data['name'], base64_decode($data['query']), $data['template'], $data['dbconn_id'], $data['profiles']);
    nethvoiceV2IntegrationsApply();
    nethvoiceV2IntegrationsLog("customer card $id created");

    return nethvoiceV2Created($response, 'customer card created', ['id' => $id]);
}

function nethvoiceV2UpdateCustomerCard(Request $request, Response $response, array $args): Response
{
    $id = nethvoiceV2IntegrationsId($args);
    $body = nethvoiceV2Body($request, NETHVOICE_V2_CARD_FIELDS);
    if (!$body) {
        nethvoiceV2Invalid([nethvoiceV2FieldError('name', 'required')]);
    }
    $dbh = nethvoiceV2IntegrationsCti();
    $stored = ctiStoredCustomerCard($dbh, $id);
    if ($stored === null) {
        nethvoiceV2NotFound('customer card not found');
    }
    $data = nethvoiceV2IntegrationsCardInput($body, false, $dbh, $id);
    if (!nethvoiceV2IntegrationsSuperadmin($request)
        && nethvoiceCustomerCardUpdateStatus($id, $data, new NethvoiceDatabaseLookup()) === 403) {
        nethvoiceV2IntegrationsForbidden(NETHVOICE_V2_PBX_DATABASE, 'dbconn_id');
    }
    $renamed = isset($data['name']) && $data['name'] !== $stored['name'];
    $data = ['name' => $data['name'] ?? $stored['name']] + $data;
    ctiApplyCustomerCardUpdate($dbh, $id, $data, $stored['name'], $stored['permission_id'], $renamed);
    nethvoiceV2IntegrationsApply();
    nethvoiceV2IntegrationsLog("customer card $id updated");

    return nethvoiceV2Ok($response, 'customer card updated');
}

function nethvoiceV2DeleteCustomerCard(Request $request, Response $response, array $args): Response
{
    $id = nethvoiceV2IntegrationsId($args);
    $dbh = nethvoiceV2IntegrationsCti();
    if (ctiStoredCustomerCard($dbh, $id) === null) {
        nethvoiceV2NotFound('customer card not found');
    }
    ctiDeleteCustomerCard($dbh, $id);
    nethvoiceV2IntegrationsApply();
    nethvoiceV2IntegrationsLog("customer card $id deleted");

    return nethvoiceV2Ok($response, 'customer card deleted');
}

function nethvoiceV2IntegrationsPreviewResult(array $result, string $failure, string $failureType): array
{
    [$status, $body] = $result;
    if ($status === 200) {
        return ['html' => $body['html']];
    }
    if ($status === 422) {
        nethvoiceV2Fail(400, $failure, $failureType, ['details' => ['error' => (string) ($body['error'] ?? '')]]);
    }
    if ($status === 400) {
        nethvoiceV2Fail(400, (string) $body['message'], 'bad_request');
    }
    nethvoiceV2Fail($status === 503 ? 503 : 502, (string) $body['message']);
}

function nethvoiceV2PreviewCustomerCard(Request $request, Response $response, array $args): Response
{
    $body = nethvoiceV2Body($request, ['dbconn_id', 'template', 'query']);
    $errors = [];
    $dbconn = $body['dbconn_id'] ?? null;
    if (!is_int($dbconn) || $dbconn < 1) {
        $errors[] = nethvoiceV2FieldError('dbconn_id', $dbconn === null ? 'required' : 'invalid_format');
    }
    $template = $body['template'] ?? null;
    if (!is_string($template) || !nethvoiceV2IntegrationsTemplateExists($template)) {
        $errors[] = nethvoiceV2FieldError('template', $template === null ? 'required' : 'not_found');
    }
    $query = $body['query'] ?? null;
    if (!is_string($query) || $query === '' || base64_decode($query, true) === false) {
        $errors[] = nethvoiceV2FieldError('query', $query === null || $query === '' ? 'required' : 'invalid_format');
    }
    nethvoiceV2IntegrationsCheck($errors);
    if (!nethvoiceV2IntegrationsSuperadmin($request)
        && nethvoiceCustomerCardPreviewStatus(['dbconn_id' => $dbconn], new NethvoiceDatabaseLookup()) === 403) {
        nethvoiceV2IntegrationsForbidden(NETHVOICE_V2_PBX_DATABASE, 'dbconn_id');
    }
    $result = ctiCustomerCardPreviewResponse(['dbconn_id' => $dbconn, 'template' => $template, 'query' => $query], 'ctiServerRequest', 'nethvoiceV2IntegrationsTemplateExists');

    return nethvoiceV2Ok($response, 'customer card preview', nethvoiceV2IntegrationsPreviewResult($result, CTI_PREVIEW_QUERY_FAILED, 'query_failed'));
}

function nethvoiceV2IntegrationsTemplateId(array $args): string
{
    $id = (string) ($args['id'] ?? '');
    if (!nethvoiceIsValidCardTemplate($id) || strlen($id) > 71) {
        nethvoiceV2Fail(400, 'invalid id');
    }

    return $id;
}

function nethvoiceV2IntegrationsTemplateHtml(array $body): string
{
    $html = $body['html'] ?? null;
    $decoded = is_string($html) ? base64_decode($html, true) : false;
    if ($html === null || $html === '') {
        nethvoiceV2Invalid([nethvoiceV2FieldError('html', 'required')]);
    }
    if ($decoded === false || trim($decoded) === '') {
        nethvoiceV2Invalid([nethvoiceV2FieldError('html', 'invalid_format')]);
    }
    if (strlen($decoded) > CTI_TEMPLATE_PREVIEW_MAX_BYTES) {
        nethvoiceV2Invalid([nethvoiceV2FieldError('html', 'too_long')]);
    }

    return $decoded;
}

function nethvoiceV2CardTemplates(Request $request, Response $response, array $args): Response
{
    nethvoiceV2Query($request, []);
    $templates = array_map(fn($template) => [
        'id' => $template['name'] . ($template['custom'] ? '_custom' : ''),
        'name' => (string) $template['name'],
        'custom' => (bool) $template['custom'],
        'html' => (string) $template['html'],
        'color' => $template['color'],
    ], ctiCardTemplates(CTI_CARD_TEMPLATES_DIR));
    usort($templates, fn($a, $b) => strcmp($a['id'], $b['id']));

    return nethvoiceV2Ok($response, 'customer card templates listed', ['templates' => $templates]);
}

function nethvoiceV2CreateCardTemplate(Request $request, Response $response, array $args): Response
{
    $body = nethvoiceV2Body($request, ['name', 'html']);
    $name = $body['name'] ?? null;
    if ($name === null || $name === '') {
        nethvoiceV2Invalid([nethvoiceV2FieldError('name', 'required')]);
    }
    if (!is_string($name) || preg_match(NETHVOICE_V2_TEMPLATE_NAME, $name) !== 1) {
        nethvoiceV2Invalid([nethvoiceV2FieldError('name', 'invalid_format', is_scalar($name) ? $name : null)]);
    }
    $html = nethvoiceV2IntegrationsTemplateHtml($body);
    if (file_exists(CTI_CARD_TEMPLATES_DIR . '/' . $name . '_custom.ejs') || file_exists(CTI_CARD_TEMPLATES_DIR . '/' . $name . '.ejs')) {
        nethvoiceV2AlreadyExists('name', $name, 'template name already in use');
    }
    ctiWriteCardTemplate(CTI_CARD_TEMPLATES_DIR, ctiCardTemplateFile($name, true), $html);
    nethvoiceV2IntegrationsApply();
    nethvoiceV2IntegrationsLog("customer card template $name created");

    return nethvoiceV2Created($response, 'customer card template created', ['id' => $name . '_custom']);
}

function nethvoiceV2UpdateCardTemplate(Request $request, Response $response, array $args): Response
{
    $id = nethvoiceV2IntegrationsTemplateId($args);
    $html = nethvoiceV2IntegrationsTemplateHtml(nethvoiceV2Body($request, ['html']));
    if (!nethvoiceV2IntegrationsTemplateExists($id)) {
        nethvoiceV2NotFound('template not found');
    }
    ctiWriteCardTemplate(CTI_CARD_TEMPLATES_DIR, $id . '.ejs', $html);
    nethvoiceV2IntegrationsApply();
    nethvoiceV2IntegrationsLog("customer card template $id updated");

    return nethvoiceV2Ok($response, 'customer card template updated');
}

function nethvoiceV2DeleteCardTemplate(Request $request, Response $response, array $args): Response
{
    $id = nethvoiceV2IntegrationsTemplateId($args);
    if (!nethvoiceV2IntegrationsTemplateExists($id)) {
        nethvoiceV2NotFound('template not found');
    }
    if (!str_ends_with($id, '_custom')) {
        nethvoiceV2Fail(409, CTI_TEMPLATE_BUILT_IN, 'built_in_template');
    }
    $name = substr($id, 0, -strlen('_custom'));
    $status = ctiCardTemplateDeleteStatus(CTI_CARD_TEMPLATES_DIR, $name, fn() => nethvoiceV2IntegrationsCti());
    if ($status !== null) {
        if ($status[0] === 409) {
            nethvoiceV2Fail(409, CTI_TEMPLATE_IN_USE, 'template_in_use');
        }
        nethvoiceV2Fail(409, CTI_TEMPLATE_BUILT_IN, 'built_in_template');
    }
    ctiDeleteCardTemplate(CTI_CARD_TEMPLATES_DIR, $name);
    nethvoiceV2IntegrationsApply();
    nethvoiceV2IntegrationsLog("customer card template $id deleted");

    return nethvoiceV2Ok($response, 'customer card template deleted');
}

function nethvoiceV2PreviewCardTemplate(Request $request, Response $response, array $args): Response
{
    $body = nethvoiceV2Body($request, ['html', 'results']);
    $html = $body['html'] ?? null;
    $decoded = is_string($html) ? base64_decode($html, true) : false;
    $errors = [];
    if ($decoded === false || trim($decoded) === '' || strlen($decoded) > CTI_TEMPLATE_PREVIEW_MAX_BYTES) {
        $errors[] = nethvoiceV2FieldError('html', $html === null || $html === '' ? 'required' : 'invalid_format');
    }
    if (!ctiIsTemplatePreviewResults($body['results'] ?? null)) {
        $errors[] = nethvoiceV2FieldError('results', array_key_exists('results', $body) ? 'invalid_format' : 'required');
    }
    nethvoiceV2IntegrationsCheck($errors);
    $result = ctiCardTemplatePreviewResponse(['html' => $html, 'results' => $body['results']], 'ctiServerRequest');

    return nethvoiceV2Ok($response, 'customer card template preview', nethvoiceV2IntegrationsPreviewResult($result, CTI_TEMPLATE_PREVIEW_ERROR, 'template_render_failed'));
}

function nethvoiceV2IntegrationsParamUrlInput(array $body, $db, ?int $id): array
{
    $errors = [];
    $name = nethvoiceV2IntegrationsText($body, 'name', NETHVOICE_PARAMURL_NAME_MAX_LENGTH, $errors);
    if ($name !== null && !nethvoiceIsValidParamUrlName($name)) {
        $errors[] = nethvoiceV2FieldError('name', 'invalid_format');
        $name = null;
    }
    $url = $body['url'] ?? null;
    if ($url === null || $url === '') {
        $errors[] = nethvoiceV2FieldError('url', 'required');
    } elseif (!is_string($url) || mb_strlen(trim($url)) > NETHVOICE_PARAMURL_URL_MAX_LENGTH) {
        $errors[] = nethvoiceV2FieldError('url', is_string($url) ? 'too_long' : 'invalid_format');
    } elseif (!nethvoiceIsValidParamUrl(trim($url))) {
        $errors[] = nethvoiceV2FieldError('url', 'invalid_format', $url);
    }
    $profile = $body['profile_id'] ?? null;
    if ($profile === null) {
        $errors[] = nethvoiceV2FieldError('profile_id', 'required');
    } elseif (!is_int($profile) || $profile < 1) {
        $errors[] = nethvoiceV2FieldError('profile_id', 'invalid_format', is_scalar($profile) ? $profile : null);
    } else {
        nethvoiceV2IntegrationsCheckProfiles([$profile], 'profile_id', $errors);
    }
    $onlyQueues = $body['only_queues'] ?? false;
    if (!is_bool($onlyQueues)) {
        $errors[] = nethvoiceV2FieldError('only_queues', 'invalid_format');
    }
    nethvoiceV2IntegrationsCheck($errors);
    foreach (nethvoiceParamUrlRows($db) as $row) {
        if ($row['id'] === $id) {
            continue;
        }
        if ($row['profile_id'] === $profile) {
            nethvoiceV2AlreadyExists('profile_id', $profile, 'the profile already has a parameterized URL');
        }
        if (mb_strtolower(trim($row['name'])) === mb_strtolower($name)) {
            nethvoiceV2AlreadyExists('name', $name, 'parameterized URL name already in use');
        }
    }

    return ['name' => $name, 'url' => trim($url), 'profile_id' => $profile, 'only_queues' => $onlyQueues];
}

function nethvoiceV2ParameterizedUrls(Request $request, Response $response, array $args): Response
{
    nethvoiceV2Query($request, []);

    return nethvoiceV2Ok($response, 'parameterized URLs listed', ['parameterized_urls' => nethvoiceParamUrlRows(nethvoiceV2IntegrationsFreepbx())]);
}

function nethvoiceV2CreateParameterizedUrl(Request $request, Response $response, array $args): Response
{
    $db = nethvoiceV2IntegrationsFreepbx();
    $data = nethvoiceV2IntegrationsParamUrlInput(nethvoiceV2Body($request, NETHVOICE_V2_PARAMURL_FIELDS), $db, null);
    $id = nethvoiceCreateParamUrl($db, $data['profile_id'], $data['url'], $data['only_queues'], $data['name']);
    nethvoiceV2IntegrationsApply();
    nethvoiceV2IntegrationsLog("parameterized URL $id created");

    return nethvoiceV2Created($response, 'parameterized URL created', ['id' => $id]);
}

function nethvoiceV2UpdateParameterizedUrl(Request $request, Response $response, array $args): Response
{
    $id = nethvoiceV2IntegrationsId($args);
    $body = nethvoiceV2Body($request, NETHVOICE_V2_PARAMURL_FIELDS);
    $db = nethvoiceV2IntegrationsFreepbx();
    if (nethvoiceParamUrlRow($db, $id) === null) {
        nethvoiceV2NotFound('parameterized URL not found');
    }
    $data = nethvoiceV2IntegrationsParamUrlInput($body, $db, $id);
    nethvoiceUpdateParamUrl($db, $id, $data['profile_id'], $data['url'], $data['only_queues'], $data['name']);
    nethvoiceV2IntegrationsApply();
    nethvoiceV2IntegrationsLog("parameterized URL $id updated");

    return nethvoiceV2Ok($response, 'parameterized URL updated');
}

function nethvoiceV2DeleteParameterizedUrl(Request $request, Response $response, array $args): Response
{
    $id = nethvoiceV2IntegrationsId($args);
    $db = nethvoiceV2IntegrationsFreepbx();
    if (nethvoiceParamUrlRow($db, $id) === null) {
        nethvoiceV2NotFound('parameterized URL not found');
    }
    nethvoiceDeleteParamUrl($db, $id);
    nethvoiceV2IntegrationsApply();
    nethvoiceV2IntegrationsLog("parameterized URL $id deleted");

    return nethvoiceV2Ok($response, 'parameterized URL deleted');
}

function nethvoiceV2IntegrationsStreamingField(string $field): string
{
    return preg_replace('/\[(\d+)\]/', '.$1', $field);
}

function nethvoiceV2IntegrationsStreamingFail(Throwable $e, $name = null): never
{
    if ($e instanceof StreamingValidationException) {
        if ($e->getDetail() !== '') {
            nethvoiceV2Log('WARNING', NETHVOICE_V2_INTEGRATIONS, 'video source not saved, ' . $e->getField() . ': ' . $e->getMessage() . ': ' . $e->getDetail());
        }
        nethvoiceV2IntegrationsFieldFail($e->getMessage(), nethvoiceV2IntegrationsStreamingField($e->getField()));
    }
    if ($e instanceof StreamingNotFoundException) {
        nethvoiceV2NotFound($e->getMessage());
    }
    if ($e instanceof StreamingConflictException) {
        nethvoiceV2AlreadyExists('descr', is_string($name) ? trim($name) : null, $e->getMessage());
    }
    throw $e;
}

function nethvoiceV2IntegrationsVideoInput(array $body): array
{
    $errors = [];
    foreach (['descr', 'url'] as $field) {
        if (!is_string($body[$field] ?? null) || trim($body[$field]) === '') {
            $errors[] = nethvoiceV2FieldError($field, array_key_exists($field, $body) && !is_string($body[$field]) ? 'invalid_format' : 'required');
        }
    }
    foreach (['user', 'secret', 'door_phone'] as $field) {
        if (array_key_exists($field, $body) && $body[$field] !== null && !is_string($body[$field])) {
            $errors[] = nethvoiceV2FieldError($field, 'invalid_format');
        }
    }
    if (array_key_exists('exten', $body) && $body['exten'] !== null && !is_string($body['exten']) && !is_int($body['exten'])) {
        $errors[] = nethvoiceV2FieldError('exten', 'invalid_format');
    }
    foreach (['tls_skip_verify', 'door_phone_confirm_address'] as $field) {
        if (array_key_exists($field, $body) && !is_bool($body[$field])) {
            $errors[] = nethvoiceV2FieldError($field, 'invalid_format');
        }
    }
    if (array_key_exists('gates', $body) && (!is_array($body['gates']) || !array_is_list($body['gates']))) {
        $errors[] = nethvoiceV2FieldError('gates', 'invalid_format');
    }
    $profiles = nethvoiceV2IntegrationsIntList($body['profiles'] ?? [], 'profiles', $errors);
    nethvoiceV2IntegrationsCheckProfiles($profiles, 'profiles', $errors);
    nethvoiceV2IntegrationsCheck($errors);
    $body['descr'] = trim($body['descr']);
    $body['url'] = trim($body['url']);
    $body['gates'] = $body['gates'] ?? [];
    $body['profiles'] = $profiles;
    if (($body['door_phone'] ?? null) === null || $body['door_phone'] === '') {
        unset($body['door_phone']);
    }

    return $body;
}

function nethvoiceV2IntegrationsVideoSource(array $item): array
{
    unset($item['frame-rate'], $item['open']);
    $item['profiles'] = array_map('intval', $item['profiles'] ?? []);
    $item['pbx_server'] = (bool) ($item['pbx_server'] ?? false);

    return nethvoiceV2IntegrationsRenameKeys($item, NETHVOICE_V2_VIDEO_NAMES);
}

function nethvoiceV2IntegrationsDoorPhone(array $item): array
{
    if (is_array($item['door_gates'] ?? null)) {
        $item['door_gates'] = array_map(fn($gate) => is_array($gate) ? nethvoiceV2IntegrationsRenameKeys($gate, NETHVOICE_V2_VIDEO_NAMES) : $gate, $item['door_gates']);
    }

    return nethvoiceV2IntegrationsRenameKeys($item, NETHVOICE_V2_VIDEO_NAMES);
}

function nethvoiceV2IntegrationsVideoIn(array $body): array
{
    return nethvoiceV2IntegrationsRenameKeys($body, array_flip(array_diff_key(NETHVOICE_V2_VIDEO_NAMES, ['has_secret' => true])));
}

function nethvoiceV2VideoSources(Request $request, Response $response, array $args): Response
{
    nethvoiceV2Query($request, []);
    $sources = array_map('nethvoiceV2IntegrationsVideoSource', ctiStreamingSourcesList(nethvoiceV2IntegrationsStreamingDb(), streaming_node_networks()));

    return nethvoiceV2Ok($response, 'video sources listed', ['video_sources' => $sources]);
}

function nethvoiceV2CreateVideoSource(Request $request, Response $response, array $args): Response
{
    $body = nethvoiceV2IntegrationsVideoIn(nethvoiceV2Body($request, NETHVOICE_V2_VIDEO_FIELDS));
    $source = nethvoiceV2IntegrationsNamed(NETHVOICE_V2_VIDEO_NAMES, function () use ($body, $request) {
        $data = nethvoiceV2IntegrationsVideoInput($body);
        try {
            return ctiCreateStreamingSource(nethvoiceV2IntegrationsStreamingDb(), $data, nethvoiceV2IntegrationsSuperadmin($request));
        } catch (StreamingValidationException|StreamingNotFoundException|StreamingConflictException $e) {
            nethvoiceV2IntegrationsStreamingFail($e, $data['descr'] ?? null);
        }
    });
    nethvoiceV2IntegrationsApply();
    nethvoiceV2IntegrationsLog('video source ' . $source['descr'] . ' created');

    return nethvoiceV2Created($response, 'video source created', ['id' => (string) $source['descr']]);
}

function nethvoiceV2UpdateVideoSource(Request $request, Response $response, array $args): Response
{
    $current = (string) ($args['name'] ?? '');
    $body = nethvoiceV2IntegrationsVideoIn(nethvoiceV2Body($request, NETHVOICE_V2_VIDEO_FIELDS));
    $superadmin = nethvoiceV2IntegrationsSuperadmin($request);
    $source = nethvoiceV2IntegrationsNamed(NETHVOICE_V2_VIDEO_NAMES, function () use ($body, $superadmin, $current) {
        $data = nethvoiceV2IntegrationsVideoInput($body);
        try {
            ctiStreamingCheckDoorPhoneConfirmation($data, $superadmin);
            return ctiUpdateStreamingSource(nethvoiceV2IntegrationsStreamingDb(), $data, $superadmin, $current);
        } catch (StreamingValidationException|StreamingNotFoundException|StreamingConflictException $e) {
            nethvoiceV2IntegrationsStreamingFail($e, $data['descr'] ?? null);
        }
    });
    nethvoiceV2IntegrationsApply();
    nethvoiceV2IntegrationsLog("video source $current updated as " . $source['descr']);

    return nethvoiceV2Ok($response, 'video source updated', ['id' => (string) $source['descr']]);
}

function nethvoiceV2DeleteVideoSource(Request $request, Response $response, array $args): Response
{
    $name = (string) ($args['name'] ?? '');
    try {
        streaming_delete_source(nethvoiceV2IntegrationsStreamingDb(), $name);
    } catch (StreamingValidationException|StreamingNotFoundException|StreamingConflictException $e) {
        nethvoiceV2IntegrationsStreamingFail($e);
    }
    nethvoiceV2IntegrationsApply();
    nethvoiceV2IntegrationsLog("video source $name deleted");

    return nethvoiceV2Ok($response, 'video source deleted');
}

function nethvoiceV2TestVideoSource(Request $request, Response $response, array $args): Response
{
    $body = nethvoiceV2Body($request, NETHVOICE_V2_VIDEO_TEST_FIELDS);
    $errors = [];
    if (!is_string($body['url'] ?? null) || trim($body['url']) === '') {
        $errors[] = nethvoiceV2FieldError('url', array_key_exists('url', $body) ? 'invalid_format' : 'required');
    }
    foreach (['username', 'password', 'name', 'door_phone'] as $field) {
        if (array_key_exists($field, $body) && $body[$field] !== null && !is_string($body[$field])) {
            $errors[] = nethvoiceV2FieldError($field, 'invalid_format');
        }
    }
    foreach (['tls_skip_verify', 'door_phone_confirm_address', 'preview'] as $field) {
        if (array_key_exists($field, $body) && !is_bool($body[$field])) {
            $errors[] = nethvoiceV2FieldError($field, 'invalid_format');
        }
    }
    nethvoiceV2IntegrationsCheck($errors);
    [$status, $result] = ctiCheckStreamingSource(['details' => true] + nethvoiceV2IntegrationsVideoIn($body), nethvoiceV2IntegrationsSuperadmin($request), 'nethvoiceV2IntegrationsStreamingDb');
    if ($status === 429) {
        nethvoiceV2TooManyRequests((string) $result['status'], STREAMING_REACHABILITY_WINDOW);
    }
    if ($status !== 200) {
        nethvoiceV2IntegrationsFieldFail((string) ($result['status'] ?? 'Invalid source URL'), nethvoiceV2IntegrationsErrorKey(nethvoiceV2IntegrationsStreamingField((string) ($result['field'] ?? 'url')), NETHVOICE_V2_VIDEO_NAMES));
    }

    return nethvoiceV2Ok($response, 'video source checked', ['check' => $result]);
}

function nethvoiceV2VideoSourceReachability(Request $request, Response $response, array $args): Response
{
    $body = nethvoiceV2Body($request, ['url', 'door_phone']);
    if (!is_string($body['url'] ?? null) || trim($body['url']) === '') {
        nethvoiceV2Invalid([nethvoiceV2FieldError('url', array_key_exists('url', $body) ? 'invalid_format' : 'required')]);
    }
    $mac = null;
    if (($body['door_phone'] ?? null) !== null && $body['door_phone'] !== '') {
        $mac = is_string($body['door_phone']) ? streaming_door_phone_mac($body['door_phone']) : null;
        if ($mac === null) {
            nethvoiceV2Invalid([nethvoiceV2FieldError('door_phone', 'invalid_format')]);
        }
    }
    if (!streaming_rate_limit(sys_get_temp_dir() . '/nethvoice-streaming-reachability.json', STREAMING_REACHABILITY_LIMIT, STREAMING_REACHABILITY_WINDOW)) {
        nethvoiceV2TooManyRequests('too many reachability checks, try again in a minute', STREAMING_REACHABILITY_WINDOW);
    }
    try {
        $result = door_phone_reachability(trim($body['url']), $mac);
    } catch (StreamingValidationException $e) {
        nethvoiceV2IntegrationsStreamingFail($e);
    }

    return nethvoiceV2Ok($response, 'reachability checked', ['reachability' => $result]);
}

function nethvoiceV2VideoGateway(Request $request, Response $response, array $args): Response
{
    $config = $GLOBALS['config'] ?? [];

    return nethvoiceV2Ok($response, 'video gateway', ['gateway' => ctiStreamingGatewayInfo(is_array($config['streaming_gateway'] ?? null) ? $config['streaming_gateway'] : [])]);
}

function nethvoiceV2DoorPhones(Request $request, Response $response, array $args): Response
{
    nethvoiceV2Query($request, []);
    $items = door_phone_list(streaming_load_sources(nethvoiceV2IntegrationsStreamingDb()));

    return nethvoiceV2Ok($response, 'door phones listed', ['door_phones' => array_map('nethvoiceV2IntegrationsDoorPhone', array_values($items))]);
}

function nethvoiceV2DoorPhoneCredentials(Request $request, Response $response, array $args): Response
{
    $mac = streaming_door_phone_mac((string) ($args['mac'] ?? ''));
    if ($mac === null) {
        nethvoiceV2Fail(400, 'invalid mac');
    }
    $sources = streaming_load_sources(nethvoiceV2IntegrationsStreamingDb());
    $items = door_phone_list($sources);
    if (!isset($items[$mac])) {
        nethvoiceV2NotFound('door phone not found');
    }
    $generated = door_phone_ensure_credentials($mac, door_phone_variables($mac), $items[$mac]['extension']);
    if ($generated) {
        $items = door_phone_list($sources);
        nethvoiceV2IntegrationsLog("door phone $mac video credentials generated");
    }

    return nethvoiceV2Ok($response, 'door phone ready', ['video_source' => nethvoiceV2IntegrationsDoorPhone(streaming_door_phone_prefill($items[$mac])) + ['credentials_generated' => $generated]]);
}

function nethvoiceV2IntegrationsPhonebookSource(string $id, array $source): array
{
    $source = phonebookPublicSource($source);
    $mapping = is_array($source['mapping'] ?? null) ? $source['mapping'] : [];
    $interval = (int) ($source['interval'] ?? PHONEBOOK_DEFAULT_INTERVAL);
    $enabled = $source['enabled'] ?? false;

    $dbtype = (string) ($source['dbtype'] ?? '');

    return [
        'id' => $id,
        'name' => (string) ($source['type'] ?? ''),
        'db_type' => $dbtype,
        'host' => (string) ($source['host'] ?? ''),
        'port' => (string) ($source['port'] ?? ''),
        'username' => (string) (in_array($dbtype, NETHVOICE_V2_PHONEBOOK_DATABASES, true) ? ($source['user'] ?? '') : ($source['username'] ?? '')),
        'has_password' => (string) ($source['password'] ?? '') !== '',
        'db_name' => (string) ($source['dbname'] ?? ''),
        'query' => (string) ($source['query'] ?? ''),
        'url' => is_string($source['url'] ?? null) ? nethvoiceMaskedUrl($source['url']) : '',
        'mapping' => (object) $mapping,
        'interval' => $interval > 0 ? $interval : PHONEBOOK_DEFAULT_INTERVAL,
        'access' => (string) ($source['access'] ?? 'public'),
        'enabled' => $enabled === true || $enabled === 1 || $enabled === '1' || $enabled === 'true',
    ];
}

function nethvoiceV2IntegrationsGroupNames(): array
{
    return array_map(fn($group) => (string) $group['name'], ctiGroupsList(nethvoiceV2IntegrationsFreepbx()));
}

function nethvoiceV2IntegrationsSharing($value, string $key): string
{
    if ($value === null || $value === '') {
        return 'public';
    }
    if (!is_string($value)) {
        nethvoiceV2Invalid([nethvoiceV2FieldError($key, 'invalid_format')]);
    }
    if (phonebookTextTooLong($value)) {
        nethvoiceV2Invalid([nethvoiceV2FieldError($key, 'too_long')]);
    }
    $sharing = phonebookValidSharing(nethvoiceV2IntegrationsGroupNames(), trim($value));
    if ($sharing === null) {
        nethvoiceV2Invalid([nethvoiceV2FieldError($key, 'not_found', $value)], ['message' => 'None of the selected sharing groups exist']);
    }

    return $sharing;
}

function nethvoiceV2IntegrationsPhonebookTarget(array $body, ?array $stored, bool $superadmin, array $required): array
{
    $errors = [];
    $dbtype = $body['dbtype'] ?? null;
    if ($dbtype === null || $dbtype === '') {
        nethvoiceV2Invalid([nethvoiceV2FieldError('dbtype', 'required')]);
    }
    if (!is_string($dbtype) || !in_array($dbtype, PHONEBOOK_SOURCE_TYPES, true)) {
        nethvoiceV2Invalid([nethvoiceV2FieldError('dbtype', 'invalid_format', is_scalar($dbtype) ? $dbtype : null)]);
    }
    $source = ['dbtype' => $dbtype];
    foreach (NETHVOICE_V2_PHONEBOOK_TEXT_FIELDS as $field) {
        if (!array_key_exists($field, $body) || $body[$field] === null) {
            continue;
        }
        $value = $body[$field];
        if (is_int($value) && $field === 'port') {
            $value = (string) $value;
        }
        if (!is_string($value) || preg_match('//u', $value) !== 1) {
            $errors[] = nethvoiceV2FieldError($field, 'invalid_format');
            continue;
        }
        if ($field !== 'password' && $field !== 'query') {
            $value = trim($value);
        }
        if (strlen($value) > ($field === 'query' ? 65535 : 2048)) {
            $errors[] = nethvoiceV2FieldError($field, 'too_long');
            continue;
        }
        $source[$field] = $value;
    }
    if (isset($source['port']) && $source['port'] !== '' && (preg_match('/^[0-9]{1,5}$/D', $source['port']) !== 1 || (int) $source['port'] < 1 || (int) $source['port'] > 65535)) {
        $errors[] = nethvoiceV2FieldError('port', 'out_of_range', $source['port']);
    }
    nethvoiceV2IntegrationsCheck($errors);
    if ($stored !== null && isset($source['url'])) {
        $source['url'] = nethvoiceUnmaskedUrl($source['url'], $stored['url'] ?? null);
    }
    if ($stored !== null) {
        $kept = nethvoiceKeepStoredPassword($source, $stored, 'password', phonebookPasswordTargetFields($dbtype));
        if ($kept === null) {
            nethvoiceV2IntegrationsFieldFail('Enter the password to connect to a different server', 'password', 'required');
        }
        $source = $kept;
    }
    foreach ($required[$dbtype] as $field) {
        if ($field === 'mapping') {
            continue;
        }
        if (!isset($source[$field]) || $source[$field] === '') {
            $errors[] = nethvoiceV2FieldError($field, 'required');
        }
    }
    nethvoiceV2IntegrationsCheck($errors);
    if (!$superadmin && nethvoicePhonebookDatabaseTargetStatus($body + ['dbtype' => $dbtype], $stored) !== null) {
        nethvoiceV2IntegrationsForbidden(NETHVOICE_V2_PBX_DATABASE, 'host');
    }

    return $source;
}

function nethvoiceV2IntegrationsPhonebookInput(array $body, ?string $id, ?array $stored, bool $superadmin): array
{
    $source = nethvoiceV2IntegrationsPhonebookTarget($body, $stored, $superadmin, PHONEBOOK_SOURCE_REQUIRED);
    $errors = [];
    $name = nethvoiceV2IntegrationsText($body, 'type', PHONEBOOK_TEXT_MAX_LENGTH, $errors);
    if (in_array('mapping', PHONEBOOK_SOURCE_REQUIRED[$source['dbtype']], true)) {
        $mapping = $body['mapping'] ?? null;
        if (!is_array($mapping) || $mapping === [] || array_is_list($mapping)) {
            $errors[] = nethvoiceV2FieldError('mapping', $mapping === null || $mapping === [] ? 'required' : 'invalid_format');
        } elseif (!nethvoiceIsValidPhonebookMapping($mapping)) {
            $errors[] = nethvoiceV2FieldError('mapping', 'invalid_format');
        } else {
            $source['mapping'] = $mapping;
        }
    }
    $interval = $body['interval'] ?? PHONEBOOK_DEFAULT_INTERVAL;
    if (!is_int($interval) || $interval < 1 || $interval > NETHVOICE_V2_PHONEBOOK_INTERVAL_MAX) {
        $errors[] = nethvoiceV2FieldError('interval', 'out_of_range', is_scalar($interval) ? $interval : null);
    }
    $enabled = $body['enabled'] ?? false;
    if (!is_bool($enabled)) {
        $errors[] = nethvoiceV2FieldError('enabled', 'invalid_format');
    }
    nethvoiceV2IntegrationsCheck($errors);
    $source['interval'] = $interval;
    $source['type'] = $name;
    $source['access'] = nethvoiceV2IntegrationsSharing($body['access'] ?? null, 'access');
    $source['enabled'] = $enabled;
    $known = is_array($stored) && is_string($stored['url'] ?? null) ? [$stored['url']] : [];
    if (!$superadmin && !phonebookUrlAllowedFor($source['dbtype'], $source['url'] ?? null, $known)) {
        nethvoiceV2IntegrationsFieldFail('Invalid source URL', 'url', 'not_allowed');
    }

    return phonebookGuardedSource($source, $stored, $superadmin);
}

function nethvoiceV2IntegrationsPhonebookIn(array $body): array
{
    $dbtype = $body['db_type'] ?? null;
    $names = ['name' => 'type', 'db_type' => 'dbtype', 'db_name' => 'dbname'];
    if (in_array($dbtype, NETHVOICE_V2_PHONEBOOK_DATABASES, true)) {
        $names['username'] = 'user';
    }

    return nethvoiceV2IntegrationsRenameKeys($body, $names);
}

function nethvoiceV2IntegrationsPhonebookId(array $args): string
{
    $id = (string) ($args['id'] ?? '');
    if (!nethvoiceIsValidPhonebookSourceId($id)) {
        nethvoiceV2Fail(400, 'invalid id');
    }

    return $id;
}

function nethvoiceV2PhonebookSources(Request $request, Response $response, array $args): Response
{
    nethvoiceV2Query($request, []);
    $sources = [];
    foreach (phonebookSourcesIn(PHONEBOOK_SOURCES_DIR) as $id => $source) {
        $sources[] = nethvoiceV2IntegrationsPhonebookSource((string) $id, $source);
    }

    return nethvoiceV2Ok($response, 'phonebook sources listed', ['phonebook_sources' => $sources]);
}

function nethvoiceV2CreatePhonebookSource(Request $request, Response $response, array $args): Response
{
    $body = nethvoiceV2IntegrationsPhonebookIn(nethvoiceV2Body($request, NETHVOICE_V2_PHONEBOOK_FIELDS));
    $source = nethvoiceV2IntegrationsNamed(NETHVOICE_V2_PHONEBOOK_NAMES, fn() => nethvoiceV2IntegrationsPhonebookInput($body, null, null, nethvoiceV2IntegrationsSuperadmin($request)));
    $id = phonebookNewSourceId(PHONEBOOK_SOURCES_DIR);
    phonebookWriteSource(PHONEBOOK_SOURCES_DIR, $id, $source, null);
    nethvoiceV2IntegrationsLog("phonebook source $id created");

    return nethvoiceV2Created($response, 'phonebook source created', ['id' => $id]);
}

function nethvoiceV2UpdatePhonebookSource(Request $request, Response $response, array $args): Response
{
    $id = nethvoiceV2IntegrationsPhonebookId($args);
    $body = nethvoiceV2IntegrationsPhonebookIn(nethvoiceV2Body($request, NETHVOICE_V2_PHONEBOOK_FIELDS));
    $stored = phonebookSourceIn(PHONEBOOK_SOURCES_DIR, $id);
    if ($stored === null) {
        nethvoiceV2NotFound('phonebook source not found');
    }
    $source = nethvoiceV2IntegrationsNamed(NETHVOICE_V2_PHONEBOOK_NAMES, fn() => nethvoiceV2IntegrationsPhonebookInput($body, $id, $stored, nethvoiceV2IntegrationsSuperadmin($request)));
    phonebookWriteSource(PHONEBOOK_SOURCES_DIR, $id, $source, $stored);
    nethvoiceV2IntegrationsLog("phonebook source $id updated");

    return nethvoiceV2Ok($response, 'phonebook source updated', ['id' => $id]);
}

function nethvoiceV2DeletePhonebookSource(Request $request, Response $response, array $args): Response
{
    $id = nethvoiceV2IntegrationsPhonebookId($args);
    $stored = phonebookSourceIn(PHONEBOOK_SOURCES_DIR, $id);
    if ($stored === null) {
        nethvoiceV2NotFound('phonebook source not found');
    }
    phonebookDeleteSource(nethvoiceV2IntegrationsPhonebookDb(), PHONEBOOK_SOURCES_DIR, $id, $stored);
    nethvoiceV2IntegrationsLog("phonebook source $id deleted with its contacts");

    return nethvoiceV2Ok($response, 'phonebook source deleted');
}

function nethvoiceV2TestPhonebookSource(Request $request, Response $response, array $args): Response
{
    $body = nethvoiceV2IntegrationsPhonebookIn(nethvoiceV2Body($request, [...NETHVOICE_V2_PHONEBOOK_FIELDS, 'id', 'with_total', 'cti_import']));
    foreach (['with_total', 'cti_import'] as $flag) {
        if (array_key_exists($flag, $body) && !is_bool($body[$flag])) {
            nethvoiceV2Invalid([nethvoiceV2FieldError($flag, 'invalid_format')]);
        }
    }
    $stored = null;
    if (($body['id'] ?? null) !== null && $body['id'] !== '') {
        if (!nethvoiceIsValidPhonebookSourceId($body['id'])) {
            nethvoiceV2Invalid([nethvoiceV2FieldError('id', 'invalid_format')]);
        }
        $stored = phonebookSourceIn(PHONEBOOK_SOURCES_DIR, $body['id']);
        if ($stored === null) {
            nethvoiceV2Fail(404, 'phonebook source not found', 'not_found', ['errors' => [nethvoiceV2FieldError('id', 'not_found', $body['id'])]]);
        }
    }
    $superadmin = nethvoiceV2IntegrationsSuperadmin($request);
    $source = nethvoiceV2IntegrationsNamed(NETHVOICE_V2_PHONEBOOK_NAMES, fn() => nethvoiceV2IntegrationsPhonebookTarget($body, $stored, $superadmin, PHONEBOOK_TEST_REQUIRED));
    $source = array_intersect_key($source, array_flip([...PHONEBOOK_TEST_REQUIRED[$source['dbtype']], 'dbtype']));
    if ($source['dbtype'] === 'csv' && !empty($body['cti_import'])) {
        $path = phonebookUploadedCsv($source['url']);
        if ($path !== false && !phonebookCsvCommaSeparated($path)) {
            nethvoiceV2IntegrationsFieldFail('CSV separator must be a comma', 'url', 'csv_separator');
        }
    }
    if (!$superadmin && !phonebookUrlAllowedFor($source['dbtype'], $source['url'] ?? null, phonebookKnownUrls(PHONEBOOK_SOURCES_DIR))) {
        nethvoiceV2IntegrationsFieldFail('Invalid source URL', 'url', 'not_allowed');
    }
    $withTotal = ($body['with_total'] ?? false) === true;
    $result = phonebookRunTest($source, $withTotal, !$superadmin, PHONEBOOK_SOURCES_DIR);
    if (($result['status'] ?? null) === false) {
        return nethvoiceV2Ok($response, 'phonebook source checked', ['result' => ['success' => false, 'rows' => [], 'total' => null, 'columns' => [], 'error' => $result['error'] ?? null]]);
    }
    $rows = $withTotal ? $result['rows'] : array_values($result);

    return nethvoiceV2Ok($response, 'phonebook source checked', ['result' => [
        'success' => true,
        'rows' => array_map(fn($row) => (object) $row, $rows),
        'total' => $withTotal ? $result['total'] : null,
        'columns' => $result['columns'] ?? [],
        'error' => null,
    ]]);
}

function nethvoiceV2SyncPhonebookSource(Request $request, Response $response, array $args): Response
{
    $id = nethvoiceV2IntegrationsPhonebookId($args);
    nethvoiceV2Body($request, []);
    if (phonebookSourceIn(PHONEBOOK_SOURCES_DIR, $id) === null) {
        nethvoiceV2NotFound('phonebook source not found');
    }
    if (!phonebookSyncSource($id, true)) {
        nethvoiceV2Log('ERROR', NETHVOICE_V2_INTEGRATIONS, "phonebook source $id synchronization failed");
        nethvoiceV2Fail(502, 'the phonebook synchronization failed', 'sync_failed');
    }
    nethvoiceV2IntegrationsLog("phonebook source $id synchronized");

    return nethvoiceV2Ok($response, 'phonebook source synchronized');
}

function nethvoiceV2PhonebookSyncStatus(Request $request, Response $response, array $args): Response
{
    nethvoiceV2Query($request, []);

    return nethvoiceV2Ok($response, 'phonebook synchronization status', ['statuses' => phonebookSyncStatuses(nethvoiceV2IntegrationsPhonebookDb(), phonebookContainerStartedAt())]);
}

function nethvoiceV2PhonebookFields(Request $request, Response $response, array $args): Response
{
    nethvoiceV2Query($request, []);
    $fields = NETHVOICE_PHONEBOOK_FIELDS;
    sort($fields);

    return nethvoiceV2Ok($response, 'phonebook fields listed', ['fields' => $fields]);
}

function nethvoiceV2UploadPhonebookFile(Request $request, Response $response, array $args): Response
{
    $files = $request->getUploadedFiles();
    $file = $files['file'] ?? null;
    if (count($files) !== 1 || !is_object($file)) {
        nethvoiceV2Invalid([nethvoiceV2FieldError('file', 'required')]);
    }
    if ($file->getError() === UPLOAD_ERR_INI_SIZE || $file->getError() === UPLOAD_ERR_FORM_SIZE || (int) $file->getSize() > NETHVOICE_V2_PHONEBOOK_UPLOAD_MAX_BYTES) {
        nethvoiceV2Fail(413, 'the file exceeds the maximum size of ' . intdiv(NETHVOICE_V2_PHONEBOOK_UPLOAD_MAX_BYTES, 1048576) . ' MB');
    }
    if ($file->getError() !== UPLOAD_ERR_OK) {
        nethvoiceV2Invalid([nethvoiceV2FieldError('file', 'invalid_format')], ['message' => 'File upload error']);
    }
    $path = phonebookStoreUpload($file);
    nethvoiceV2IntegrationsLog('phonebook file ' . basename($path) . ' uploaded');

    return nethvoiceV2Created($response, 'phonebook file uploaded', ['name' => basename($path), 'uri' => 'file://' . $path]);
}

function nethvoiceV2DeletePhonebookUpload(Request $request, Response $response, array $args): Response
{
    $name = (string) ($args['name'] ?? '');
    $outcome = phonebookDeleteUpload($name, fn($path) => phonebookCsvInUse($path, PHONEBOOK_SOURCES_DIR));
    switch ($outcome) {
        case 'deleted':
            nethvoiceV2IntegrationsLog("phonebook file $name deleted");
            return nethvoiceV2Ok($response, 'phonebook file deleted');
        case 'invalid':
            nethvoiceV2Fail(400, 'invalid name');
        case 'missing':
            nethvoiceV2NotFound('file not found');
        case 'in_use':
            nethvoiceV2Fail(409, 'file used by a phonebook source', 'file_in_use');
    }
    throw new RuntimeException("cannot delete the phonebook file $name");
}

function nethvoiceV2PhonebookImports(Request $request, Response $response, array $args): Response
{
    nethvoiceV2Query($request, []);

    return nethvoiceV2Ok($response, 'phonebook imports listed', ['imports' => phonebookImports(nethvoiceV2IntegrationsImportsDb())]);
}

function nethvoiceV2ImportPhonebook(Request $request, Response $response, array $args): Response
{
    $body = nethvoiceV2Body($request, ['owner', 'filename', 'access', 'mapping', 'url']);
    $errors = [];
    $owner = $body['owner'] ?? null;
    if (!is_string($owner) || trim($owner) === '') {
        $errors[] = nethvoiceV2FieldError('owner', $owner === null || $owner === '' ? 'required' : 'invalid_format');
    } elseif (!nethvoiceIsValidUsername(trim($owner)) || !userHasExtension(trim($owner))) {
        $errors[] = nethvoiceV2FieldError('owner', 'not_found', $owner);
    }
    if (array_key_exists('filename', $body) && $body['filename'] !== null && !is_string($body['filename'])) {
        $errors[] = nethvoiceV2FieldError('filename', 'invalid_format');
    }
    $mapping = $body['mapping'] ?? null;
    if (!is_array($mapping) || $mapping === [] || array_is_list($mapping)) {
        $errors[] = nethvoiceV2FieldError('mapping', $mapping === null || $mapping === [] ? 'required' : 'invalid_format');
    } elseif (!nethvoiceIsValidPhonebookMapping(array_filter($mapping, fn($field) => $field !== ''))) {
        $errors[] = nethvoiceV2FieldError('mapping', 'invalid_format');
    } elseif (!array_intersect(['name', 'firstname', 'lastname'], array_values($mapping))) {
        $errors[] = nethvoiceV2FieldError('mapping.name', 'required');
    }
    $path = phonebookUploadedCsv($body['url'] ?? null);
    if ($path === false) {
        $errors[] = nethvoiceV2FieldError('url', ($body['url'] ?? null) === null ? 'required' : 'not_found');
    }
    nethvoiceV2IntegrationsCheck($errors);
    $sharing = nethvoiceV2IntegrationsSharing($body['access'] ?? null, 'access');
    if (!phonebookCsvCommaSeparated($path)) {
        nethvoiceV2IntegrationsFieldFail('CSV separator must be a comma', 'url', 'csv_separator');
    }
    $owner = trim($owner);
    [$status, $result] = phonebookImportCtiCsv($owner, $path, $sharing, $mapping, 'importCtiPhonebookCsv');
    if ($result === 'empty_file') {
        nethvoiceV2IntegrationsFieldFail('Empty CSV file', 'url', 'empty_file');
    }
    if ($result === 'no_mapped_columns') {
        nethvoiceV2IntegrationsFieldFail('No mapped columns found in CSV', 'mapping', 'no_mapped_columns');
    }
    if ($result === 'unreachable') {
        nethvoiceV2Fail(503, 'middleware not reachable', 'service_unavailable');
    }
    if ($status < 200 || $status >= 300 || !is_array($result)) {
        nethvoiceV2Log('ERROR', NETHVOICE_V2_INTEGRATIONS, "phonebook import for $owner failed: HTTP $status");
        $messages = is_array($result) && is_array($result['error_messages'] ?? null) ? array_values(array_filter($result['error_messages'], 'is_string')) : [];
        nethvoiceV2Fail($status >= 400 && $status < 500 ? 400 : 502, 'the phonebook import failed', 'import_failed', ['details' => ['error_messages' => $messages]]);
    }
    phonebookRecordImport(nethvoiceV2IntegrationsImportsDb(), $owner, phonebookImportFilename($body['filename'] ?? null), $sharing, $result, time());
    phonebookDeleteImportedUpload($status, $body['url'], fn($file) => phonebookCsvInUse($file, PHONEBOOK_SOURCES_DIR));
    $count = fn($key) => max(0, (int) ($result[$key] ?? 0));
    nethvoiceV2IntegrationsLog("phonebook imported for $owner: " . $count('imported_rows') . ' contacts');

    return nethvoiceV2Created($response, 'phonebook imported', ['import' => [
        'total' => $count('total_rows'),
        'imported' => $count('imported_rows'),
        'skipped' => $count('skipped_rows'),
        'failed' => $count('failed_rows'),
    ]]);
}

function nethvoiceV2Extensions(Request $request, Response $response, array $args): Response
{
    nethvoiceV2Query($request, []);
    $extensions = [];
    // The test phones of the administrators are not extensions to choose.
    $adminPhones = adminPhoneHiddenExtensions();
    foreach (FreePBX::create()->Core->getAllUsersByDeviceType('pjsip') ?: [] as $user) {
        if (is_array($user) && isset($user['extension']) && !in_array((string) $user['extension'], $adminPhones, true)) {
            $extensions[] = ['extension' => (string) $user['extension'], 'name' => (string) ($user['name'] ?? '')];
        }
    }
    usort($extensions, fn($a, $b) => strnatcmp($a['extension'], $b['extension']));

    return nethvoiceV2Ok($response, 'extensions listed', ['extensions' => $extensions]);
}

function nethvoiceV2IntegrationsTextToSpeechLimit(array $body, string $key, array &$errors): ?int
{
    if (!array_key_exists($key, $body)) {
        $errors[] = nethvoiceV2FieldError($key, 'required');
        return null;
    }
    $value = $body[$key];
    if ($value === null) {
        return null;
    }
    if (!is_int($value)) {
        $errors[] = nethvoiceV2FieldError($key, 'invalid_format', is_string($value) || is_float($value) ? $value : null);
        return null;
    }
    if ($value < TEXT_TO_SPEECH_LIMIT_MIN || $value > TEXT_TO_SPEECH_LIMIT_MAX) {
        $errors[] = nethvoiceV2FieldError($key, 'out_of_range', $value);
    }

    return $value;
}

function nethvoiceV2TextToSpeechLimits(Request $request, Response $response, array $args): Response
{
    nethvoiceV2Query($request, []);

    return nethvoiceV2Ok($response, 'text to speech limits read', textToSpeechLimits(nethvoiceV2IntegrationsTextToSpeechDb()));
}

function nethvoiceV2SetTextToSpeechLimits(Request $request, Response $response, array $args): Response
{
    $body = nethvoiceV2Body($request, NETHVOICE_V2_TTS_FIELDS);
    $errors = [];
    $monthly = nethvoiceV2IntegrationsTextToSpeechLimit($body, 'monthly_characters', $errors);
    $userMonthly = nethvoiceV2IntegrationsTextToSpeechLimit($body, 'user_monthly_characters', $errors);
    nethvoiceV2IntegrationsCheck($errors);
    if (!textToSpeechSetLimits(nethvoiceV2IntegrationsTextToSpeechDb(), $monthly, $userMonthly)) {
        nethvoiceV2Log('WARNING', NETHVOICE_V2_INTEGRATIONS, 'text to speech limits not updated: the tables of the CTI middleware do not exist yet');
        nethvoiceV2Fail(503, 'text to speech limits not available yet', 'service_unavailable');
    }
    nethvoiceV2IntegrationsLog('text to speech limits updated: monthly ' . ($monthly ?? 'unlimited') . ', per user ' . ($userMonthly ?? 'unlimited'));

    return nethvoiceV2Ok($response, 'text to speech limits updated', ['limits' => [
        'monthly_characters' => $monthly,
        'user_monthly_characters' => $userMonthly,
    ]]);
}
