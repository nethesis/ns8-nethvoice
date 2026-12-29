<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

const CTI_DBCONN_TARGET_FIELDS = ['host', 'port', 'type'];
const CTI_DBCONN_PASSWORD_REQUIRED = 'Enter the password to connect to a different server';
const CTI_PREVIEW_INVALID = 'Invalid customer card preview fields';
const CTI_PREVIEW_UNREACHABLE = 'The CTI server is not reachable';
const CTI_PREVIEW_FAILED = 'The CTI server cannot show the preview';
const CTI_TEMPLATE_PREVIEW_INVALID = 'Invalid template preview fields';
const CTI_TEMPLATE_PREVIEW_ERROR = 'The template cannot be rendered with these results';
const CTI_TEMPLATE_PREVIEW_MAX_BYTES = 262144;
const CTI_TEMPLATE_PREVIEW_MAX_RESULTS_BYTES = 65536;
const CTI_CUSTOMER_CARD_COLUMNS = ['id', 'name', 'creation', 'query', 'template', 'dbconn_id', 'permission_id'];
const CTI_PREVIEW_QUERY_FAILED = 'The query cannot be run';
const CTI_PREVIEW_ERROR_MAX_LENGTH = 4000;
const CTI_CARD_NAME_MAX_LENGTH = 128;
const CTI_CARD_NAME_IN_USE = 'Customer card name already in use';
const CTI_DBCONN_MAX_LENGTHS = ['host' => 128, 'port' => 64, 'type' => 32, 'user' => 64, 'pass' => 64, 'name' => 64];
const CTI_DBCONN_DUPLICATE = 'A database connection with the same server, user and database already exists';
const CTI_TEMPLATE_BUILT_IN = 'Built-in templates cannot be deleted';
const CTI_TEMPLATE_IN_USE = 'The template is used by customer cards';

function ctiIsStorableText(string $value, int $maxLength): bool
{
    return preg_match('/^[\x{0}-\x{FFFF}]{0,' . $maxLength . '}$/uD', $value) === 1;
}

function ctiCustomerCardNameIssue($name): ?string
{
    if (!is_string($name) || trim($name) === '') {
        return 'Missing value: name';
    }
    if (!ctiIsStorableText($name, CTI_CARD_NAME_MAX_LENGTH)) {
        return 'Invalid customer card name';
    }

    return null;
}

function ctiCustomerCardNameInUse($dbh, string $name, $exceptId = null): bool
{
    $sth = $dbh->prepare('SELECT COUNT(*) FROM customer_card WHERE LOWER(TRIM(name)) = LOWER(TRIM(?)) AND id != ?');
    $sth->execute([$name, $exceptId === null ? 0 : (int) $exceptId]);

    return (int) $sth->fetchColumn() > 0;
}

function ctiCustomerCardPermissionName($dbi, string $name): string
{
    $base = 'cc_'. strtolower(str_replace(' ', '_', preg_replace('/[^a-zA-Z0-9\s]/','',$name)));
    $sth = $dbi->prepare('SELECT COUNT(*) FROM rest_cti_permissions WHERE name = ?');
    $candidate = $base;
    for ($suffix = 2; ; $suffix++) {
        $sth->execute([$candidate]);
        if ((int) $sth->fetchColumn() === 0) {
            return $candidate;
        }
        $candidate = $base . '_' . $suffix;
    }
}

function ctiCreateCustomerCardPermission($dbi, string $name): int
{
    $permname = ctiCustomerCardPermissionName($dbi, $name);
    $sth = $dbi->prepare('INSERT INTO rest_cti_permissions(name, displayname, description) VALUES (?, ?, ?)');
    if ($sth->execute(array($permname, $name, 'Enable the customer card for this profile')) === FALSE) {
        throw new Exception($sth->errorInfo()[2]);
    }
    $sth = $dbi->prepare('SELECT id FROM rest_cti_permissions WHERE name = ?');
    $sth->execute(array($permname));
    $res = $sth->fetchObject();
    if (!$res) {
        throw new Exception('no permission stored for customer card');
    }

    return (int) $res->id;
}

function ctiDeleteCustomerCardPermission($dbi, int $permissionId): void
{
    foreach (['rest_cti_profiles_permissions', 'rest_cti_macro_permissions_permissions', 'rest_cti_permissions'] as $table) {
        $column = $table === 'rest_cti_permissions' ? 'id' : 'permission_id';
        $dbi->prepare("DELETE FROM $table WHERE $column = ?")->execute([$permissionId]);
    }
}

function ctiDbConnectionIssue($data): ?string
{
    if (!is_array($data)) {
        return null;
    }
    foreach (CTI_DBCONN_MAX_LENGTHS as $field => $maxLength) {
        if (isset($data[$field]) && is_scalar($data[$field]) && !ctiIsStorableText((string) $data[$field], $maxLength)) {
            return $field;
        }
    }

    return null;
}

function ctiDbConnectionDuplicated($dbh, array $connection, $exceptId = null): bool
{
    foreach (['host', 'port', 'user', 'name'] as $field) {
        if (!isset($connection[$field]) || !is_scalar($connection[$field])) {
            return false;
        }
    }
    $sth = $dbh->prepare('SELECT COUNT(*) FROM user_dbconn WHERE host = ? AND port = ? AND user = ? AND name = ? AND id != ?');
    $sth->execute([(string) $connection['host'], (string) $connection['port'], (string) $connection['user'], (string) $connection['name'], $exceptId === null ? 0 : (int) $exceptId]);

    return (int) $sth->fetchColumn() > 0;
}

function ctiDbConnectionSaveError($dbh, $data, $exceptId = null): ?array
{
    $field = ctiDbConnectionIssue($data);
    if ($field !== null) {
        return [400, ['message' => "Value too long or invalid: $field", 'field' => $field]];
    }
    $connection = is_array($data) ? $data : [];
    if ($exceptId !== null) {
        $connection = array_merge(ctiStoredDbConnection($dbh, $exceptId) ?? [], $connection);
    }
    if (ctiDbConnectionDuplicated($dbh, $connection, $exceptId)) {
        return [409, ['message' => CTI_DBCONN_DUPLICATE, 'field' => 'name']];
    }

    return null;
}

function ctiWithPbxServerFlags(array $connections): array
{
    return array_map(fn($connection) => is_array($connection)
        ? $connection + ['pbx_server' => nethvoiceTargetsBuiltinDbConnection($connection)]
        : $connection, $connections);
}

function ctiCardTemplateDeleteStatus(string $dir, string $name, callable $cti): ?array
{
    if (file_exists($dir . '/' . $name . '_custom.ejs')) {
        $sth = $cti()->prepare('SELECT COUNT(*) FROM customer_card WHERE template = ?');
        $sth->execute([$name . '_custom']);
        if ((int) $sth->fetchColumn() > 0) {
            return [409, ['message' => CTI_TEMPLATE_IN_USE, 'field' => 'name']];
        }

        return null;
    }
    if (file_exists($dir . '/' . $name . '.ejs')) {
        return [403, ['message' => CTI_TEMPLATE_BUILT_IN]];
    }

    return null;
}

function ctiCustomerCardFilters(array $params): ?array
{
    foreach ($params as $name => $value) {
        if (!in_array($name, CTI_CUSTOMER_CARD_COLUMNS, true) || !is_scalar($value)) {
            return null;
        }
    }

    return $params;
}

function ctiStoredDbConnection($dbh, $id): ?array
{
    if (!is_scalar($id) || !ctype_digit((string) $id)) {
        return null;
    }
    $sth = $dbh->prepare('SELECT * FROM user_dbconn WHERE id = ?');
    $sth->execute([(int) $id]);
    $row = $sth->fetch(PDO::FETCH_ASSOC);

    return is_array($row) ? $row : null;
}

function ctiAdminSecretKey(): ?string
{
    global $config;
    $secret = $config['settings']['secretkey'] ?? ($_ENV['NETHVOICESECRETKEY'] ?? getenv('NETHVOICESECRETKEY'));
    $passwordHash = FreePBX::Database()
        ->query("SELECT `password_sha1` FROM `ampusers` WHERE `username` = 'admin'")
        ->fetchColumn();
    if (empty($secret) || empty($passwordHash)) {
        return null;
    }

    return sha1('admin' . $passwordHash . $secret);
}

function ctiServerRequest(string $path, ?array $body = null, int $timeout = 20): ?array
{
    $port = $_ENV['NETHCTI_SERVER_API_PORT'] ?? getenv('NETHCTI_SERVER_API_PORT');
    $secretKey = is_scalar($port) && ctype_digit((string) $port) ? ctiAdminSecretKey() : null;
    if ($secretKey === null) {
        error_log("CTI server request $path skipped: missing NETHCTI_SERVER_API_PORT or admin secret key");
        return null;
    }
    $headers = ['Accept: application/json', 'User: admin', 'Secretkey: ' . $secretKey];
    $options = [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_CONNECTTIMEOUT => 2,
        CURLOPT_TIMEOUT => $timeout,
    ];
    if ($body !== null) {
        $headers[] = 'Content-Type: application/json';
        $options[CURLOPT_POST] = true;
        $options[CURLOPT_POSTFIELDS] = json_encode($body);
    }
    $options[CURLOPT_HTTPHEADER] = $headers;

    $ch = curl_init('http://127.0.0.1:' . (int) $port . $path);
    curl_setopt_array($ch, $options);
    $answer = curl_exec($ch);
    $status = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    $error = curl_error($ch);
    curl_close($ch);
    if ($answer === false) {
        error_log("CTI server request $path failed: $error");
        return null;
    }

    return ['status' => $status, 'body' => $answer];
}

function ctiTestDbConnection(array $connection): ?bool
{
    $answer = ctiServerRequest('/dbconn/test', $connection);
    if ($answer === null) {
        return null;
    }
    if ($answer['status'] === 200) {
        return true;
    }
    if ($answer['status'] === 503) {
        return false;
    }
    error_log('database connection test failed: HTTP ' . $answer['status']);

    return null;
}

function ctiCustomerCardPreviewResponse($data, callable $send, callable $templateExists): array
{
    if (!is_array($data)) {
        return [400, ['message' => CTI_PREVIEW_INVALID]];
    }
    $dbconn = nethvoiceDbConnectionId($data['dbconn_id'] ?? null);
    $template = $data['template'] ?? null;
    $query = $data['query'] ?? null;
    if ($dbconn === null || !nethvoiceIsValidCardTemplate($template) || !is_string($query)
        || $query === '' || base64_decode($query, true) === false) {
        return [400, ['message' => CTI_PREVIEW_INVALID]];
    }
    if (!$templateExists($template)) {
        return [400, ['message' => CTI_PREVIEW_INVALID]];
    }
    $answer = $send('/custcard/preview', ['dbconn_id' => (string) $dbconn, 'template' => $template, 'query' => $query]);
    if ($answer === null) {
        return [503, ['message' => CTI_PREVIEW_UNREACHABLE]];
    }
    $preview = json_decode((string) $answer['body'], true);
    if ($answer['status'] === 422 && is_array($preview) && is_string($preview['error'] ?? null)) {
        $error = trim(mb_substr($preview['error'], 0, CTI_PREVIEW_ERROR_MAX_LENGTH, 'UTF-8'));

        return [422, ['message' => CTI_PREVIEW_QUERY_FAILED, 'error' => $error]];
    }
    if ($answer['status'] !== 200 || !is_array($preview) || !is_string($preview['html'] ?? null)) {
        error_log('customer card preview: unexpected answer from the CTI server, HTTP ' . $answer['status']);
        return [502, ['message' => CTI_PREVIEW_FAILED]];
    }

    return [200, ['html' => $preview['html']]];
}

function ctiIsTemplatePreviewResults($results): bool
{
    if (!is_array($results) || !array_is_list($results)) {
        return false;
    }
    foreach ($results as $row) {
        if (!is_array($row) || ($row !== [] && array_is_list($row))) {
            return false;
        }
    }
    $json = json_encode($results, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);

    return $json !== false && strlen($json) <= CTI_TEMPLATE_PREVIEW_MAX_RESULTS_BYTES;
}

function ctiCardTemplatePreviewResponse($data, callable $send): array
{
    if (!is_array($data)) {
        return [400, ['message' => CTI_TEMPLATE_PREVIEW_INVALID]];
    }
    $html = $data['html'] ?? null;
    $template = is_string($html) ? base64_decode($html, true) : false;
    $results = $data['results'] ?? null;
    if ($template === false || trim($template) === '' || strlen($template) > CTI_TEMPLATE_PREVIEW_MAX_BYTES
        || !ctiIsTemplatePreviewResults($results)) {
        return [400, ['message' => CTI_TEMPLATE_PREVIEW_INVALID]];
    }
    $answer = $send('/custcard/render', [
        'template' => base64_encode($template),
        'results' => array_map(fn($row) => (object) $row, $results),
    ]);
    if ($answer === null) {
        return [503, ['message' => CTI_PREVIEW_UNREACHABLE]];
    }
    $body = json_decode((string) $answer['body'], true);
    if ($answer['status'] === 200 && is_array($body) && is_string($body['html'] ?? null)) {
        return [200, ['html' => $body['html']]];
    }
    if ($answer['status'] === 422 && is_array($body) && is_string($body['error'] ?? null)) {
        return [422, ['message' => CTI_TEMPLATE_PREVIEW_ERROR, 'error' => $body['error']]];
    }
    error_log('customer card template preview: unexpected answer from the CTI server, HTTP ' . $answer['status']);

    return [502, ['message' => CTI_PREVIEW_FAILED]];
}

/*
 * Pin the certificates of the TLS devices of a source that skips the TLS
 * verification (rtsps:// for the gateway, https:// image URL and URL gates
 * for nethcti-server): they trust the certificates the devices present now.
 * A validation error is thrown when a certificate cannot be read and none is
 * stored for that device.
 */
function streamingPinCertificate(array $source): array
{
    [$source, $errors] = streaming_pin_certificates($source);
    foreach ($errors as $field => $error) {
        error_log("video source {$source['descr']}: cannot read the device certificate of $field, the stored one is kept: $error");
    }
    return $source;
}

function ctiStreamingDestinations(array $source): array
{
    $destinations = ['url' => (string) $source['url']];
    foreach (array_values($source['gates'] ?? []) as $index => $gate) {
        if (($gate['type'] ?? '') === 'url') {
            $destinations["gates[$index].url"] = (string) $gate['url'];
        }
    }

    return $destinations;
}

function ctiStreamingNodeAddress(array $addresses, ?array $networks = null): bool
{
    $networks ??= streaming_node_networks();
    foreach ($addresses as $address) {
        if (streaming_ip_in_networks((string) $address, $networks)) {
            return true;
        }
    }

    return false;
}

function ctiStreamingCheckNodeDestinations(array $source, ?callable $resolve = null, ?array $networks = null): void
{
    $resolve ??= 'streaming_resolve_host';
    $networks ??= streaming_node_networks();
    foreach (ctiStreamingDestinations($source) as $field => $url) {
        $parsed = streaming_parse_url($url);
        if ($parsed !== null && ctiStreamingNodeAddress($resolve($parsed['host']), $networks)) {
            throw new StreamingValidationException($field, 'the device address is not allowed: the addresses of the PBX node are refused');
        }
    }
}

function ctiStreamingNodeSource(array $source, ?callable $resolve = null, ?array $networks = null): bool
{
    try {
        ctiStreamingCheckNodeDestinations($source, $resolve, $networks);
    } catch (StreamingValidationException $e) {
        return true;
    }

    return false;
}

function ctiStreamingGuardAddresses(bool $superadmin, array $source, ?array $current = null): int
{
    if ($superadmin) {
        return 0;
    }
    if ($current !== null && empty($current['guard_addresses'])
        && ctiStreamingDestinations($source) === ctiStreamingDestinations($current)) {
        return 0;
    }

    return 1;
}

function ctiStreamingCheckDoorPhoneConfirmation(array $data, bool $superadmin): void
{
    if (!$superadmin && !empty($data['door_phone_confirm_address'])) {
        throw new StreamingValidationException('door_phone_confirm_address', 'only the superadmin can confirm the address of a door phone: type the password');
    }
}

function ctiStoreStreamingSource(\PDO $db, array $source, array $profiles, int $guardAddresses, ?string $currentDescr = null): void
{
    $db->beginTransaction();
    try {
        streaming_store_source($db, $source, $profiles, $currentDescr);
        $db->prepare('UPDATE `rest_cti_streaming` SET `guard_addresses` = ? WHERE `descr` = ?')->execute([$guardAddresses, $source['descr']]);
        $db->commit();
    } catch (\Throwable $e) {
        if ($db->inTransaction()) {
            $db->rollBack();
        }
        throw $e;
    }
}

const CTI_CARD_TEMPLATES_DIR = '/var/lib/nethserver/nethcti/templates/customer_card';
const CTI_DBCONN_TYPES = [
    'mysql' => 'MySQL',
    'postgres' => 'PostgreSQL',
    'mssql:7_4' => 'SQL Server 2012/2014',
    'mssql:7_3_A' => 'SQL Server 2008 R2',
    'mssql:7_3_B' => 'SQL Server 2008',
    'mssql:7_2' => 'SQL Server 2005',
    'mssql:7_1' => 'SQL Server 2000',
];

function ctiDbConnections($dbh): array
{
    $sth = $dbh->prepare('SELECT * FROM user_dbconn');
    $sth->execute();

    return $sth->fetchAll(PDO::FETCH_ASSOC);
}

function ctiCreateDbConnection($dbh, $data): int
{
    $sql = 'INSERT INTO user_dbconn(host, port, type, user, pass, name, creation)'.
        ' VALUES (?, ?, ?, ?, ?, ?, NOW())';
    $sth = $dbh->prepare($sql);
    $res = $sth->execute(array(
        $data['host'],
        $data['port'],
        $data['type'],
        $data['user'],
        $data['pass'],
        $data['name']
    ));

    if ($res === FALSE) {
        throw new Exception($sth->errorInfo()[2]);
    }

    return (int) $dbh->lastInsertId();
}

function ctiUpdateDbConnection($dbh, $id, array $data): void
{
    $args = array();
    $fields = array();
    foreach ($data as $p=>$v) {
        $fields[] = $p. ' = ?';
        $args[] = $v;
    }

    $args[] = $id;

    $sql = 'UPDATE user_dbconn SET '. implode(', ', $fields). ' WHERE id = ?';
    $sth = $dbh->prepare($sql);
    $res = $sth->execute($args);

    if ($res === FALSE) {
        throw new Exception($sth->errorInfo()[2]);
    }
}

function ctiDeleteDbConnection($dbh, $id)
{
    $sql = 'DELETE FROM user_dbconn WHERE id = ?';
    $sth = $dbh->prepare($sql);
    $res = $sth->execute(array($id));

    if ($res === FALSE) {
        throw new Exception($sth->errorInfo()[2]);
    }

    return $res;
}

function ctiCustomerCards($dbh, $dbi, array $params): array
{
    $args = array();
    $filters = array();

    $sql = 'SELECT * FROM customer_card';

    foreach ($params as $name => $val) {
        $filters[] = $name. ' = ?';
        $args[] = $val;
    }
    if ($filters) {
        $sql .= ' WHERE '. implode(' AND ', $filters);
    }

    $sth = $dbh->prepare($sql);
    $sth->execute($args);
    $rows = $sth->fetchAll(PDO::FETCH_ASSOC);

    $sql = 'SELECT pp.profile_id FROM rest_cti_profiles_permissions pp'.
    ' JOIN rest_cti_permissions p ON p.id = pp.permission_id'.
    ' WHERE p.id = ?';
    $sth = $dbi->prepare($sql);

    $res = array();
    foreach ($rows as $r) {
        $sth->execute(array($r['permission_id']));
        $profiles = $sth->fetchAll(PDO::FETCH_COLUMN);

        $r['query'] = base64_encode($r['query']);
        $r['profiles'] = $profiles;
        $r['template'] = array(
            'name' => str_replace('_custom', '', $r['template']),
            'custom' => (strpos($r['template'], '_custom') !== FALSE)
        );

        $res[] = $r;
    }

    return $res;
}

function ctiStoredCustomerCard($dbh, $id): ?array
{
    $sth = $dbh->prepare('SELECT name, permission_id FROM customer_card WHERE id = ?');
    $sth->execute(array($id));
    $res = $sth->fetchAll(PDO::FETCH_ASSOC);

    return count($res) === 1 ? $res[0] : null;
}

function ctiCreateCustomerCard($dbh, $dbi, $name, $query, $template, $dbconn_id, $profiles): int
{
    $permission_id = null;
    try {
        $permission_id = ctiCreateCustomerCardPermission($dbi, $name);

        $sql = 'INSERT INTO rest_cti_macro_permissions_permissions'.
            ' SELECT id, ? FROM rest_cti_macro_permissions WHERE name = ?';
        $sth = $dbi->prepare($sql);
        $res = $sth->execute(array($permission_id, 'customer_card'));

        if ($res === FALSE) {
            throw new Exception($sth->errorInfo()[2]);
        }

        $sql = 'INSERT INTO rest_cti_profiles_permissions VALUES(?, ?)';
        $sth = $dbi->prepare($sql);
        foreach ($profiles as $p) {
            $res = $sth->execute(array($p, $permission_id));

            if ($res === FALSE) {
                throw new Exception($sth->errorInfo()[2]);
            }
        }

        $sql = 'INSERT INTO customer_card(name, creation, query, template, dbconn_id, permission_id)'.
            ' VALUES (?, NOW(), ?, ?, ?, ?)';
        $sth = $dbh->prepare($sql);
        $res = $sth->execute(array($name, $query, $template, $dbconn_id, $permission_id));

        if ($res === FALSE) {
            throw new Exception($sth->errorInfo()[2]);
        }

        return (int) $dbh->lastInsertId();
    } catch (Throwable $e) {
        if ($permission_id !== null) {
            try {
                ctiDeleteCustomerCardPermission($dbi, $permission_id);
            } catch (Throwable $cleanup) {
                error_log($cleanup->getMessage());
            }
        }
        throw $e;
    }
}

function ctiApplyCustomerCardUpdate($dbh, $id, $data, $name, $permission_id, bool $renamed): void
{
    $args = array();
    $fields = array();

    if(!$permission_id) {
        $dbi = FreePBX::Database();
        $permission_id = ctiCreateCustomerCardPermission($dbi, $name);
        $data['permission_id'] = $permission_id;
        $sql = 'INSERT INTO rest_cti_macro_permissions_permissions'.
            ' SELECT id, ? FROM rest_cti_macro_permissions WHERE name = ?';
        $sth = $dbi->prepare($sql);
        $res = $sth->execute(array($permission_id, 'customer_card'));

        if ($res === FALSE) {
            throw new Exception($sth->errorInfo()[2]);
        }
    }

    foreach ($data as $p=>$v) {
        if ($p === 'profiles') {
            continue;
        }

        $fields[] = $p. ' = ?';
        $args[] = ($p === 'query' ? base64_decode($v) : $v);
    }

    $args[] = $id;

    $sql = 'UPDATE customer_card SET '. implode(', ', $fields). ' WHERE id = ?';
    $sth = $dbh->prepare($sql);
    $res = $sth->execute($args);

    if ($res === FALSE) {
        throw new Exception($sth->errorInfo()[2]);
    }

    if ($renamed) {
        $sth = FreePBX::Database()->prepare('UPDATE rest_cti_permissions SET displayname = ? WHERE id = ?');
        if ($sth->execute(array($data['name'], $permission_id)) === FALSE) {
            throw new Exception($sth->errorInfo()[2]);
        }
    }

    if (array_key_exists('profiles', $data)) {
        $profiles = $data['profiles'];
        $dbi = FreePBX::Database();
        $sql = 'DELETE FROM rest_cti_profiles_permissions WHERE permission_id = ?';
        $sth = $dbi->prepare($sql);
        $res = $sth->execute(array($permission_id));

        if ($res === FALSE) {
            throw new Exception($sth->errorInfo()[2]);
        }

        $sql = 'INSERT INTO rest_cti_profiles_permissions VALUES(?, ?)';
        $sth = $dbi->prepare($sql);
        foreach ($profiles as $p) {
            $res = $sth->execute(array($p, $permission_id));

            if ($res === FALSE) {
                throw new Exception($sth->errorInfo()[2]);
            }
        }
    }
}

function ctiDeleteCustomerCard($dbh, $id): void
{
    $sql = 'SELECT name, permission_id FROM customer_card WHERE id = ?';
    $sth = $dbh->prepare($sql);
    $sth->execute(array($id));

    $obj = $sth->fetch(PDO::FETCH_ASSOC);

    if (!$obj) {
        throw new Exception('no customer card found');
    }

    $dbi = FreePBX::Database();
    $sql = 'DELETE FROM rest_cti_permissions WHERE id = ?';
    $sth = $dbi->prepare($sql);
    $res = $sth->execute(array($obj['permission_id']));

    if ($res === FALSE) {
        throw new Exception($sth->errorInfo()[2]);
    }

    $sql = 'DELETE FROM customer_card WHERE id = ?';
    $sth = $dbh->prepare($sql);
    $res = $sth->execute(array($id));

    if ($res === FALSE) {
        throw new Exception($sth->errorInfo()[2]);
    }
}

function ctiCardTemplates(string $tpl_path): array
{
    $templates = array();

    if ($handle = opendir($tpl_path)) {
        while (false !== ($name = readdir($handle))) {
            if (preg_match('/^.+\.ejs$/', $name)) {
                $content = file_get_contents($tpl_path. '/'. $name);
                $matches = null;
                preg_match('/<!-- color: (.+) -->/', $content, $matches);

                $templates[] = array(
                    'name' => str_replace('.ejs', '', str_replace('_custom', '', $name)),
                    'custom' => (strpos($name, '_custom') !== FALSE),
                    'html' => base64_encode($content),
                    'color' => ($matches ? $matches[1] : null)
                );
            }
        }
        closedir($handle);
    }

    return $templates;
}

function ctiCardTemplateFile($name, $custom): string
{
    return trim(strtolower(preg_replace('/[^a-zA-Z0-9]/', '', $name))).
        ($custom ? '_custom' : ''). '.ejs';
}

function ctiWriteCardTemplate(string $tpl_path, string $name, $html): void
{
    if (!is_writable($tpl_path) || !file_put_contents($tpl_path. '/'. $name, $html)) {
        throw new Exception('template write error');
    }
}

function ctiDeleteCardTemplate(string $tpl_path, string $name): void
{
    if (file_exists($tpl_path. '/'. $name. '_custom'. '.ejs')) {
        unlink($tpl_path. '/'. $name. '_custom'. '.ejs');
    }
    else if (file_exists($tpl_path. '/'. $name. '.ejs')) {
        unlink($tpl_path. '/'. $name. '.ejs');
    }
    else {
        throw new Exception('template not found');
    }
}

function ctiCreateStreamingSource(\PDO $db, array $data, bool $superadmin): array
{
    ctiStreamingCheckDoorPhoneConfirmation($data, $superadmin);
    $doorSecret = door_phone_request_secret($data, is_string($data['url'] ?? null) ? trim($data['url']) : '');
    if ($doorSecret !== null) {
        $data['secret'] = $doorSecret;
    }
    $source = streaming_normalize_source($data);
    if (!$superadmin) {
        ctiStreamingCheckNodeDestinations($source);
    }
    $source['door_phone'] = $doorSecret !== null ? streaming_door_phone_mac((string) $data['door_phone']) : null;
    streaming_check_door_phone_gates($source);
    $profiles = streaming_normalize_profiles($data['profiles'] ?? []);
    $source = streamingPinCertificate($source);
    ctiStoreStreamingSource($db, $source, $profiles, ctiStreamingGuardAddresses($superadmin, $source));

    return $source;
}

function ctiUpdateStreamingSource(\PDO $db, array $data, bool $superadmin, string $currentDescr): array
{
    $sources = streaming_load_sources($db);
    if (!isset($sources[$currentDescr])) {
        throw new StreamingNotFoundException("video source $currentDescr not found");
    }
    $doorSecret = door_phone_request_secret($data, trim((string) ($data['url'] ?? '')), $sources[$currentDescr]);
    if ($doorSecret !== null) {
        $data['secret'] = $doorSecret;
    }
    $source = streaming_normalize_source($data, $sources[$currentDescr]);
    if (!$superadmin) {
        ctiStreamingCheckNodeDestinations($source);
    }
    $source['door_phone'] = $doorSecret !== null
        ? streaming_door_phone_mac((string) $data['door_phone'])
        : (((string) ($data['secret'] ?? '') === '' && $source['user'] === $sources[$currentDescr]['user']
            && streaming_url_endpoint($source['url']) === streaming_url_endpoint((string) $sources[$currentDescr]['url']))
            ? $sources[$currentDescr]['door_phone'] : null);
    streaming_check_door_phone_gates($source);
    $profiles = streaming_normalize_profiles($data['profiles'] ?? []);
    $source = streamingPinCertificate($source);
    streaming_check_pin_changes($data, $source, $sources[$currentDescr]);
    ctiStoreStreamingSource($db, $source, $profiles, ctiStreamingGuardAddresses($superadmin, $source, $sources[$currentDescr]), $currentDescr);

    return $source;
}

function ctiStreamingSourcesList(\PDO $dbh, ?array $networks): array
{
    $res = [];
    $sth = $dbh->prepare('SELECT `profile_id` FROM `rest_cti_profiles_permissions` JOIN `rest_cti_permissions` ON `rest_cti_permissions`.`id` = `rest_cti_profiles_permissions`.`permission_id` WHERE `rest_cti_permissions`.`name` = ?');
    foreach (streaming_load_sources($dbh) as $source) {
        $item = streaming_public_source($source);
        if ($networks !== null) {
            $item['pbx_server'] = ctiStreamingNodeSource($source, null, $networks);
        }
        $item['profiles'] = [];
        $sth->execute([$item['permission']]);
        foreach ($sth->fetchAll(PDO::FETCH_ASSOC) as $pid) {
            $item['profiles'][] = (string) $pid['profile_id'];
        }
        $res[] = $item;
    }

    return $res;
}

function ctiCheckStreamingSource($data, bool $superadmin, callable $database): array
{
    if (!is_array($data) || !isset($data['url']) || !is_string($data['url']) || $data['url'] === '') {
        return [400, array('status' => 'Invalid source URL')];
    }
    $parsed = streaming_parse_url(trim($data['url']));
    if ($parsed === null) {
        return [400, array('status' => 'Invalid source URL')];
    }
    try {
        ctiStreamingCheckDoorPhoneConfirmation($data, $superadmin);
    } catch (StreamingValidationException $e) {
        return [400, ['status' => $e->getMessage(), 'field' => $e->getField()]];
    }
    if (!$superadmin
        && !streaming_rate_limit(sys_get_temp_dir() . '/nethvoice-streaming-source-test.json', STREAMING_REACHABILITY_LIMIT, STREAMING_REACHABILITY_WINDOW)) {
        return [429, ['status' => 'too many source checks, try again in a minute']];
    }
    $user = isset($data['user']) && is_string($data['user']) ? $data['user'] : '';
    $secret = isset($data['secret']) && is_string($data['secret']) ? $data['secret'] : '';
    if ($parsed['has_credentials']) {
        $user = $user !== '' ? $user : $parsed['user'];
        $secret = $secret !== '' ? $secret : $parsed['secret'];
    }
    $stored = null;
    if (isset($data['descr']) && is_string($data['descr']) && $data['descr'] !== '') {
        $sources = streaming_load_sources($database());
        $stored = $sources[$data['descr']] ?? null;
        if ($stored !== null && streaming_url_endpoint((string) $stored['url']) !== streaming_url_endpoint($parsed['url'])) {
            $stored = null;
        }
    }
    try {
        $doorSecret = door_phone_request_secret(['door_phone' => $data['door_phone'] ?? null, 'door_phone_confirm_address' => $data['door_phone_confirm_address'] ?? false, 'user' => $user, 'secret' => $secret], $parsed['url'], $stored);
    } catch (StreamingValidationException $e) {
        return [400, ['status' => $e->getMessage(), 'field' => $e->getField()]];
    }
    if ($doorSecret !== null) {
        $secret = $doorSecret;
    }
    $usesStoredSecret = false;
    if ($user !== '' && $secret === '' && $stored !== null && $stored['user'] === $user) {
        $secret = (string) $stored['secret'];
        $usesStoredSecret = $secret !== '';
    }
    try {
        $tlsSkipVerify = streaming_bool_field($data, 'tls_skip_verify', $stored !== null && !empty($stored['tls_skip_verify']));
    } catch (StreamingValidationException $e) {
        return [400, ['status' => $e->getMessage(), 'field' => $e->getField()]];
    }

    $preview = !array_key_exists('preview', $data) || $data['preview'] !== false;
    $addresses = streaming_resolve_host($parsed['host']);
    $guard = null;
    if (streaming_host_blocked($parsed['host'], function () use ($addresses) { return $addresses; })) {
        $result = streaming_probe_result($parsed['type'], false, 'address_not_allowed', 'loopback and link-local addresses are refused');
    } elseif (!$superadmin && ctiStreamingNodeAddress($addresses)) {
        $result = streaming_probe_result($parsed['type'], false, 'address_not_allowed', 'the addresses of the PBX node are refused');
    } elseif (($guard = streaming_stored_secret_guard($stored, $parsed['url'], $usesStoredSecret, $tlsSkipVerify)) !== null) {
        $result = $guard;
    } elseif ($parsed['type'] === 'rtsp') {
        $result = streaming_probe_rtsp($parsed['url'], $user, $secret, $tlsSkipVerify, null, null, $preview);
        return [200, streaming_tls_check_warnings($result, $stored, $parsed['url'])];
    } else {
        $result = streaming_probe_image($parsed['url'], $user, $secret, $tlsSkipVerify, null, $addresses[0] ?? null);
        $result = streaming_tls_check_warnings($result, $stored, $parsed['url']);
        if (!$preview && !empty($data['details'])) {
            $result['image'] = null;
            $result['mime'] = null;
        }
    }
    if ($parsed['type'] === 'rtsp' || !empty($data['details'])) {
        return [200, $result];
    }
    if (!$result['success']) {
        error_log('video source check failed: ' . $result['reason'] . ' ' . $result['message']);
        return [500, null];
    }

    return [200, $result['image']];
}

function ctiStreamingGatewayInfo(array $env): array
{
    $settings = streaming_gateway_settings($env);
    $publicIp = (string) ($env['MEDIAMTX_PUBLIC_IP'] ?? '');
    if ($publicIp === '' && $settings !== null && $settings['ice_hosts']) {
        $publicIp = $settings['ice_hosts'][0];
    }

    return [
        'public_ip' => $publicIp !== '' ? $publicIp : null,
        'ice_hosts' => $settings !== null ? $settings['ice_hosts'] : [],
        'ice_udp_port' => $settings !== null ? $settings['ice_udp_port'] : null,
        'ice_tcp_port' => $settings !== null ? $settings['ice_tcp_port'] : null,
        'path_prefix' => '/' . STREAMING_GATEWAY_PREFIX . '/',
    ];
}
