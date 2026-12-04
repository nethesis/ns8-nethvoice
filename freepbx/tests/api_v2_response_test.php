<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// Envelope rules of the REST API v2 errors and redaction of the v2 log lines.

$rest = __DIR__ . '/../var/www/html/freepbx/rest';
require $rest . '/vendor/autoload.php';
require $rest . '/api-v2/lib/Response.php';

use Slim\Psr7\Response;

function check($condition, string $message): void
{
    if (!$condition) {
        throw new RuntimeException($message);
    }
}

function envelopeOf(int $status, ?string $message, ?array $data): array
{
    $response = nethvoiceV2Error(new Response(), $status, $message, $data);

    return [$response->getStatusCode(), json_decode((string) $response->getBody(), true)];
}

function thrown(callable $operation): NethvoiceV2Error
{
    try {
        $operation();
    } catch (NethvoiceV2Error $error) {
        return $error;
    }
    throw new RuntimeException('no error thrown');
}

$tests = [];

$tests['a validation error always says validation failed and keeps the library sentence in the details'] = function () {
    [$status, $json] = envelopeOf(400, 'Enter the password to connect to a different server', ['type' => 'validation_error', 'errors' => [['key' => 'password', 'message' => 'required']]]);
    check($status === 400 && $json === ['code' => 400, 'message' => 'validation failed', 'data' => ['type' => 'validation_error', 'errors' => [['key' => 'password', 'message' => 'required']], 'details' => ['message' => 'Enter the password to connect to a different server']]], 'unexpected envelope: ' . json_encode($json));
    [, $json] = envelopeOf(400, 'validation failed', ['type' => 'validation_error', 'errors' => [['key' => 'name', 'message' => 'required']]]);
    check(!array_key_exists('details', $json['data']), 'the generic message must not become a detail: ' . json_encode($json));
    [, $json] = envelopeOf(400, 'invalid', ['type' => 'validation_error', 'errors' => [['key' => 'name', 'message' => 'x']], 'details' => ['problems' => [1]]]);
    check($json['data']['details'] === ['message' => 'invalid', 'problems' => [1]], 'other details must be kept: ' . json_encode($json));
    [, $json] = envelopeOf(400, 'invalid', ['type' => 'validation_error', 'errors' => [['key' => 'name', 'message' => 'x']], 'details' => ['a', 'b']]);
    check($json['data']['details'] === ['a', 'b'], 'a list of details must be kept as it is: ' . json_encode($json));
};

$tests['a validation error without field errors becomes a bad request with its sentence'] = function () {
    [$status, $json] = envelopeOf(400, 'Invalid customer card preview fields', ['type' => 'validation_error']);
    check($status === 400 && $json === ['code' => 400, 'message' => 'Invalid customer card preview fields', 'data' => ['type' => 'bad_request']], 'unexpected envelope: ' . json_encode($json));
    [$status, $json] = envelopeOf(422, null, null);
    check($status === 400 && $json === ['code' => 400, 'message' => 'bad request', 'data' => ['type' => 'bad_request']], 'a bare 422 must be a bad request: ' . json_encode($json));
    [$status, $json] = envelopeOf(400, 'validation failed', ['type' => 'validation_error', 'errors' => []]);
    check($status === 400 && $json['message'] === 'bad request' && $json['data'] === ['type' => 'bad_request'], 'an empty error list must be a bad request: ' . json_encode($json));
    [$status, $json] = envelopeOf(422, 'invalid', ['errors' => [['key' => 'name', 'message' => 'invalid']]]);
    check($status === 400 && $json['message'] === 'validation failed' && $json['data']['type'] === 'validation_error', 'a 422 with fields must be a validation error: ' . json_encode($json));
};

$tests['other errors are not changed'] = function () {
    [$status, $json] = envelopeOf(409, 'the phone is assigned to a user', ['type' => 'phone_assigned']);
    check($status === 409 && $json === ['code' => 409, 'message' => 'the phone is assigned to a user', 'data' => ['type' => 'phone_assigned']], 'unexpected envelope: ' . json_encode($json));
    [$status, $json] = envelopeOf(403, null, null);
    check($status === 403 && $json === ['code' => 403, 'message' => 'forbidden', 'data' => ['type' => 'forbidden']], 'unexpected default: ' . json_encode($json));
};

$tests['a name in use is a validation error with already_exists'] = function () {
    $error = thrown(fn() => nethvoiceV2AlreadyExists('name', 'Sales', 'Customer card name already in use'));
    check($error->status() === 400 && $error->data() === ['type' => 'validation_error', 'errors' => [['key' => 'name', 'message' => 'already_exists', 'value' => 'Sales']], 'details' => ['message' => 'Customer card name already in use']], 'unexpected error: ' . json_encode($error->data()));
    $error = thrown(fn() => nethvoiceV2AlreadyExists('mac'));
    check($error->data() === ['type' => 'validation_error', 'errors' => [['key' => 'mac', 'message' => 'already_exists']]], 'unexpected error without value: ' . json_encode($error->data()));
};

$tests['too many requests carries Retry-After'] = function () {
    $error = thrown(fn() => nethvoiceV2TooManyRequests('too many checks', 60));
    check($error->status() === 429 && $error->headers() === ['Retry-After' => '60'] && $error->data() === ['type' => 'too_many_requests'], 'unexpected error: ' . json_encode([$error->headers(), $error->data()]));
};

$tests['log lines never carry credentials'] = function () {
    $cases = [
        'connect to mysql://root:Db-Secret-1@db.example.org:3306/crm failed' => 'connect to mysql://[******]@db.example.org:3306/crm failed',
        'GET https://qa@erp.example.invalid/api' => 'GET https://[******]@erp.example.invalid/api',
        '{"password":"P\\"w","name":"crm","api_key":"k1"}' => '{"password":"[******]","name":"crm","api_key":"[******]"}',
        'Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123' => 'Authorization: Bearer [******]',
        'key nvk_Ab12.Cd34-ef refused' => 'key nvk_[******] refused',
        'url?password=Hunter-2&user=bob secret: Abc token=t1 SIP_SECRET=s' => 'url?password=[******]&user=bob secret: [******] token=[******] SIP_SECRET=[******]',
        'session 0123456789abcdef0123456789abcdef01234567 closed' => 'session [******] closed',
    ];
    foreach ($cases as $input => $expected) {
        check(nethvoiceV2Sanitize($input) === $expected, "unexpected redaction of $input: " . nethvoiceV2Sanitize($input));
    }
    foreach ([
        'group 9 created',
        'trunk 5 updated: username, password, codecs',
        'POST /phonebook-sources/{id}/sync: cannot run /var/www/html/freepbx/rest/lib/retrieveHelper.sh',
        'main extension 201 assigned to alice',
    ] as $kept) {
        check(nethvoiceV2Sanitize($kept) === $kept, "a plain line was changed: $kept -> " . nethvoiceV2Sanitize($kept));
    }
    $log = tempnam(sys_get_temp_dir(), 'v2log');
    $previous = ini_set('error_log', $log);
    nethvoiceV2Log('ERROR', 'integrations', "cannot reach mysql://crm:Crm-Pass-9@192.0.2.10/crm\nnext");
    ini_set('error_log', $previous === false ? '' : $previous);
    $line = (string) file_get_contents($log);
    unlink($log);
    check(str_contains($line, '[ERROR][INTEGRATIONS] cannot reach mysql://[******]@192.0.2.10/crm next') && !str_contains($line, 'Crm-Pass-9'), 'the log line was not redacted: ' . $line);
};

$failures = 0;
foreach ($tests as $name => $test) {
    try {
        $test();
        echo "ok - $name\n";
    } catch (Throwable $e) {
        $failures++;
        echo "not ok - $name: {$e->getMessage()}\n";
    }
}
if ($failures > 0) {
    echo "FAIL: $failures of " . count($tests) . " tests\n";
    exit(1);
}
echo 'PASS: API v2 responses, ' . count($tests) . " tests\n";
