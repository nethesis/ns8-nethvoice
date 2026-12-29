<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

use Psr\Http\Message\ResponseInterface as Response;
use Psr\Http\Message\ServerRequestInterface as Request;

require_once __DIR__ . '/../../lib/libUsers.php';
require_once __DIR__ . '/../../lib/libExtensions.php';
require_once __DIR__ . '/../../lib/libMiddleware.php';
require_once __DIR__ . '/../../lib/libSecurity.php';
require_once __DIR__ . '/../../lib/libUsersAdmin.php';
require_once __DIR__ . '/../../lib/libAdmins.php';
require_once __DIR__ . '/../../lib/libCsvImport.php';
require_once __DIR__ . '/../../lib/libUserLimits.php';
require_once __DIR__ . '/../../lib/libCTI.php';
require_once __DIR__ . '/../../lib/libCTIGroups.php';
require_once __DIR__ . '/../../lib/libAdminPhone.php';
require_once __DIR__ . '/../../lib/libCTIDomainGroups.php';
require_once __DIR__ . '/../../lib/libCTIProfiles.php';
require_once __DIR__ . '/../../lib/libBulk.php';
require_once __DIR__ . '/../../lib/libPhonebook.php';
require_once __DIR__ . '/account.php';

const NETHVOICE_V2_USERS_COMPONENT = 'USERS';
const NETHVOICE_V2_SOFTWARE_DEVICES = ['webrtc', 'nethlink', 'mobile'];
const NETHVOICE_V2_CSV_IMPORT_STATUS = '/var/run/nethvoice/csvimport.code';
const NETHVOICE_V2_EXTENSION = '/^[0-9]+$/D';
const NETHVOICE_V2_MAIN_EXTENSION = '/^[0-9]{2,6}$/D';
const NETHVOICE_V2_RING_TIME_MAX = 120;
const NETHVOICE_V2_BULK_EXTRA_SETTINGS = ['outboundcid_fixed', 'outboundcid_variable'];
const NETHVOICE_V2_BULK_NAMES = [
    'displayname' => 'display_name',
    'callwaiting' => 'call_waiting',
    'ringtime' => 'ring_time',
    'callgroup' => 'call_group',
    'pickupgroup' => 'pickup_group',
    'noanswerdest' => 'no_answer_destination',
    'busydest' => 'busy_destination',
    'notreachabledest' => 'not_reachable_destination',
    'outboundcid' => 'outbound_cid',
    'outboundcid_fixed' => 'outbound_cid_fixed',
    'outboundcid_variable' => 'outbound_cid_variable',
];
const NETHVOICE_V2_ACCOUNT_FIELDS = [
    'invalid_display_name' => 'display_name',
    'display_name_too_long' => 'display_name',
    'invalid_mail' => 'mail',
    'password_rejected' => 'password',
    'password_complexity' => 'password',
    'password_history' => 'password',
    'password_same' => 'password',
];

function nethvoiceV2UsersCaller(Request $request): array
{
    return [
        'username' => (string) $request->getAttribute(NETHVOICE_USERNAME_ATTRIBUTE, ''),
        'superadmin' => nethvoiceRequestIsSuperadmin($request),
    ];
}

function nethvoiceV2UsersApply(): void
{
    system('/var/www/html/freepbx/rest/lib/retrieveHelper.sh > /dev/null &');
}

function nethvoiceV2UsersApplyProfiles(): void
{
    nethvoiceV2UsersApply();
    triggerMiddlewareProfilesReload();
}

function nethvoiceV2UsersId(array $args, string $name = 'id'): int
{
    $value = (string) ($args[$name] ?? '');
    if (preg_match('/^[1-9][0-9]{0,9}$/D', $value) !== 1) {
        nethvoiceV2Fail(400, "invalid $name");
    }

    return (int) $value;
}

function nethvoiceV2UsersExtensionArg(array $args): string
{
    $extension = (string) ($args['extension'] ?? '');
    if (preg_match(NETHVOICE_V2_EXTENSION, $extension) !== 1) {
        nethvoiceV2Fail(400, 'invalid extension');
    }

    return $extension;
}

function nethvoiceV2UsersUserId(string $username): int
{
    $id = getUserID($username);
    if ($id === null) {
        nethvoiceV2Fail(404, 'user not found', 'user_not_found');
    }

    return (int) $id;
}

function nethvoiceV2UsersIntList($value, string $key): array
{
    if (!is_array($value) || !array_is_list($value)) {
        nethvoiceV2Invalid([nethvoiceV2FieldError($key, 'invalid_format')]);
    }
    foreach ($value as $item) {
        if (!is_int($item) || $item < 1) {
            nethvoiceV2Invalid([nethvoiceV2FieldError($key, 'invalid_format', is_scalar($item) ? $item : null)]);
        }
    }

    return array_values(array_unique($value));
}

function nethvoiceV2UsersExtensionList($value, string $key): array
{
    if (!is_array($value) || !array_is_list($value) || $value === []) {
        nethvoiceV2Invalid([nethvoiceV2FieldError($key, $value === [] ? 'required' : 'invalid_format')]);
    }
    foreach ($value as $item) {
        if (!is_string($item) || preg_match(NETHVOICE_V2_EXTENSION, $item) !== 1) {
            nethvoiceV2Invalid([nethvoiceV2FieldError($key, 'invalid_format', is_scalar($item) ? $item : null)]);
        }
    }

    return array_values(array_unique($value));
}

function nethvoiceV2UsersHasControlCharacters($value): bool
{
    $found = false;
    if (is_array($value)) {
        array_walk_recursive($value, function ($item) use (&$found) {
            $found = $found || (is_string($item) && preg_match('/[\x00-\x1F\x7F]/', $item) === 1);
        });

        return $found;
    }

    return is_string($value) && preg_match('/[\x00-\x1F\x7F]/', $value) === 1;
}

function nethvoiceV2UsersDevice(array $device): array
{
    $line = $device['line'] ?? null;
    $srtp = $device['srtp'] ?? null;

    return [
        'id' => (int) ($device['id'] ?? 0),
        'type' => (string) ($device['type'] ?? ''),
        'extension' => isset($device['extension']) && $device['extension'] !== '' ? (string) $device['extension'] : null,
        'mac' => isset($device['mac']) && $device['mac'] !== '' ? (string) $device['mac'] : null,
        'vendor' => isset($device['vendor']) && $device['vendor'] !== '' ? (string) $device['vendor'] : null,
        'model' => isset($device['model']) && $device['model'] !== '' ? (string) $device['model'] : null,
        'line' => $line === null || $line === '' ? null : (int) $line,
        'srtp' => $srtp === null || $srtp === '' ? null : (bool) (int) $srtp,
        'registered' => ($device['registered'] ?? false) === true,
    ];
}

function nethvoiceV2UsersUser(array $user): array
{
    $extension = (string) ($user['default_extension'] ?? 'none');
    $profile = $user['profile'] ?? null;

    return [
        'id' => (int) $user['id'],
        'username' => (string) $user['username'],
        'display_name' => (string) ($user['displayname'] ?? ''),
        'main_extension' => $extension === '' || $extension === 'none' ? null : $extension,
        'email' => (string) ($user['email'] ?? ''),
        'profile_id' => $profile === null || $profile === '' ? null : (int) $profile,
        'devices' => array_map('nethvoiceV2UsersDevice', array_values(array_filter(is_array($user['devices'] ?? null) ? $user['devices'] : [], 'is_array'))),
    ];
}

function nethvoiceV2UsersList(Request $request, Response $response, array $args): Response
{
    $query = nethvoiceV2Query($request, ['configured']);
    $configured = $query['configured'] ?? null;
    if ($configured !== null && !in_array($configured, ['true', 'false'], true)) {
        nethvoiceV2Invalid([nethvoiceV2FieldError('configured', 'invalid_format', $configured)]);
    }
    $users = array_map('nethvoiceV2UsersUser', array_values(array_filter(getAllUsers('true', true), fn($user) => is_array($user) && isset($user['id'], $user['username']))));
    if ($configured !== null) {
        $users = array_values(array_filter($users, fn($user) => ($user['main_extension'] !== null) === ($configured === 'true')));
    }
    if (!array_intersect([NETHVOICE_SUPERADMIN, 'users', 'phones'], nethvoiceRequestPermissions($request))) {
        $users = array_map(fn($user) => array_replace($user, ['devices' => array_map(fn($device) => array_replace($device, ['mac' => null]), $user['devices'])]), $users);
    }

    return nethvoiceV2Ok($response, 'users listed', ['users' => $users]);
}

function nethvoiceV2UsersSyncStatus(Request $request, Response $response, array $args): Response
{
    return nethvoiceV2Ok($response, 'synchronization status', ['running' => usersSyncRunning()]);
}

function nethvoiceV2UsersSync(Request $request, Response $response, array $args): Response
{
    $started = usersAdminStartSynchronization();
    if ($started) {
        triggerMiddlewareProfilesReloadAfterUserSync();
        nethvoiceV2Log('INFO', NETHVOICE_V2_USERS_COMPONENT, 'user synchronization started');
    }

    return nethvoiceV2Accepted($response, $started ? 'synchronization started' : 'synchronization already running', ['started' => $started]);
}

function nethvoiceV2UsersExport(Request $request, Response $response, array $args): Response
{
    $content = base64_encode(usersCsvExport());
    if (!nethvoiceRequestIsSuperadmin($request)) {
        $content = nethvoiceBase64CsvWithoutColumn($content, NETHVOICE_CSV_PASSWORD_COLUMN);
    }

    return nethvoiceV2Ok($response, 'users exported', ['filename' => 'users.csv', 'content_type' => 'text/csv', 'content' => $content]);
}

function nethvoiceV2UsersImportStart(Request $request, Response $response, array $args): Response
{
    $body = nethvoiceV2Body($request, ['file', 'rfc4180', 'create_only']);
    if (!is_string($body['file'] ?? null) || $body['file'] === '') {
        nethvoiceV2Invalid([nethvoiceV2FieldError('file', isset($body['file']) ? 'invalid_format' : 'required')]);
    }
    foreach (['rfc4180', 'create_only'] as $flag) {
        if (array_key_exists($flag, $body) && !is_bool($body[$flag])) {
            nethvoiceV2Invalid([nethvoiceV2FieldError($flag, 'invalid_format')]);
        }
    }
    // With an external user domain the users are created in the account provider: the import would create none.
    if (!usersAdminDefaultClient()->isConfigured()) {
        return nethvoiceV2Result($response, usersAdminError(409, 'domain_not_manageable'), 'import started');
    }
    $options = [];
    if (!nethvoiceRequestIsSuperadmin($request)) {
        $options[] = '--caller=' . (string) $request->getAttribute(NETHVOICE_USERNAME_ATTRIBUTE, '');
        $options[] = 'restricted';
    }
    if (($body['rfc4180'] ?? false) === true) {
        $options[] = 'rfc4180';
    }
    if (($body['create_only'] ?? false) === true) {
        $options[] = 'create-only';
    }
    $options[] = '--origin=' . (($body['create_only'] ?? false) === true ? 'ui' : 'csv');
    $base64 = preg_replace('/^data:[a-z\.\-\/]*;base64,/', '', $body['file']);
    [$status, $payload] = csvImportStart($base64, $options, function ($arguments) {
        system("/usr/local/bin/php /var/www/html/freepbx/rest/lib/csvimport.php ".$arguments." > /dev/null 2>&1 &");
    }, NETHVOICE_V2_CSV_IMPORT_STATUS);
    if ($status === 400) {
        nethvoiceV2Invalid([nethvoiceV2FieldError('file', 'invalid_format')]);
    }
    if ($status !== 200) {
        nethvoiceV2Fail($status, (string) ($payload['message'] ?? ''), $status === 413 ? 'payload_too_large' : (is_string($payload['code'] ?? null) ? $payload['code'] : null));
    }
    nethvoiceV2Log('INFO', NETHVOICE_V2_USERS_COMPONENT, 'CSV import ' . $payload['id'] . ' started');

    return nethvoiceV2Accepted($response, 'import started', ['id' => $payload['id']]);
}

function nethvoiceV2UsersImportStatus(Request $request, Response $response, array $args): Response
{
    $id = (string) ($args['id'] ?? '');
    $state = preg_match(CSV_IMPORT_ID_PATTERN, $id) === 1 ? csvImportState($id, NETHVOICE_V2_CSV_IMPORT_STATUS) : null;
    if ($state === null) {
        nethvoiceV2Fail(404, 'import not found');
    }
    $failed = $state['state'] === 'failed';
    if ($failed) {
        nethvoiceV2Log('WARNING', NETHVOICE_V2_USERS_COMPONENT, "CSV import $id failed");
    } elseif ($state['state'] === 'completed') {
        nethvoiceV2Log('INFO', NETHVOICE_V2_USERS_COMPONENT, "CSV import $id completed");
    }

    return nethvoiceV2Ok($response, 'import ' . $state['state'], [
        'id' => $id,
        'state' => $state['state'],
        'progress' => max(0, min(100, (int) $state['progress'])),
        'error' => $failed ? $state['errors'] : null,
        'problems' => $failed && is_array($state['problems']) ? array_values($state['problems']) : [],
    ]);
}

function nethvoiceV2UsersMobiles(Request $request, Response $response, array $args): Response
{
    $mobiles = array_map(fn($row) => [
        'username' => (string) $row['username'],
        'mobile' => $row['mobile'] === null || $row['mobile'] === '' ? null : (string) $row['mobile'],
    ], usersMobiles());

    return nethvoiceV2Ok($response, 'mobile numbers listed', ['mobiles' => $mobiles]);
}

function nethvoiceV2UsersSetMobile(Request $request, Response $response, array $args): Response
{
    $body = nethvoiceV2Body($request, ['mobile']);
    $mobile = $body['mobile'] ?? null;
    if (!is_string($mobile)) {
        nethvoiceV2Invalid([nethvoiceV2FieldError('mobile', $mobile === null ? 'required' : 'invalid_format')]);
    }
    if (strlen($mobile) > 32 || nethvoiceV2UsersHasControlCharacters($mobile) || strlen((string) usersNormalizeMobile($mobile)) > USERS_MOBILE_MAX_LENGTH) {
        nethvoiceV2Invalid([nethvoiceV2FieldError('mobile', 'invalid_format')]);
    }
    $username = (string) $args['username'];
    nethvoiceV2UsersUserId($username);
    usersSetMobile($username, $mobile);
    nethvoiceV2UsersApply();
    nethvoiceV2Log('INFO', NETHVOICE_V2_USERS_COMPONENT, "mobile number of $username " . (usersNormalizeMobile($mobile) === null ? 'removed' : 'saved'));

    return nethvoiceV2Ok($response, 'mobile number saved', ['mobile' => usersNormalizeMobile($mobile)]);
}

function nethvoiceV2UsersAccountChanges(array $body): string
{
    $changes = array_values(array_intersect(['display_name', 'mail'], array_keys($body)));
    if (array_key_exists('locked', $body)) {
        $changes[] = $body['locked'] === true ? 'locked' : 'unlocked';
    }

    return implode(', ', $changes);
}

function nethvoiceV2UsersUpdateAccount(Request $request, Response $response, array $args): Response
{
    $body = nethvoiceV2Body($request, ['display_name', 'mail', 'locked']);
    $username = (string) $args['username'];
    $result = usersAdminUpdateAccount(usersAdminDefaultClient(), $username, $body, nethvoiceV2UsersCaller($request), 'usersAdminSynchronize', 'usersAdminApplyDisplayName');
    if ($result[0] === 200 && ($body['locked'] ?? null) === true) {
        adminsDefault()->sync();
        revokeMiddlewareSessions($username);
    }
    nethvoiceV2AccountLogResult(NETHVOICE_V2_USERS_COMPONENT, $result, "account $username updated: " . nethvoiceV2UsersAccountChanges($body), "account $username not updated");

    return nethvoiceV2Result($response, $result, 'account updated', null, NETHVOICE_V2_ACCOUNT_FIELDS);
}

function nethvoiceV2UsersSetAccountPassword(Request $request, Response $response, array $args): Response
{
    $body = nethvoiceV2Body($request, ['password']);
    $username = (string) $args['username'];
    $result = usersAdminChangePassword(usersAdminDefaultClient(), $username, $body, nethvoiceV2UsersCaller($request));
    nethvoiceV2AccountLogResult(NETHVOICE_V2_USERS_COMPONENT, $result, "password of $username changed", "password of $username not changed");

    return nethvoiceV2Result($response, $result, 'password changed', fn() => null, NETHVOICE_V2_ACCOUNT_FIELDS);
}

function nethvoiceV2UsersDeleteAccount(Request $request, Response $response, array $args): Response
{
    $username = (string) $args['username'];
    $prepared = preg_match(USERS_ADMIN_USERNAME_PATTERN, $username) === 1 && prepareUserRemoval($username);
    $result = usersAdminDeleteAccount(usersAdminDefaultClient(), $username, nethvoiceV2UsersCaller($request), 'usersAdminSynchronize', 'usersAdminDeleteNethvoiceData');
    if ($result[0] === 200) {
        if (!adminsDefault()->userDeleted($username)) {
            nethvoiceV2Log('ERROR', NETHVOICE_V2_USERS_COMPONENT, "account $username deleted, but its administrator grant could not be removed: remove it from Admin control");
        }
        nethvoiceV2Log('INFO', NETHVOICE_V2_USERS_COMPONENT, "account $username deleted");
    } elseif ($prepared) {
        discardUserRemoval($username);
    }

    return nethvoiceV2Result($response, $result, 'account deleted');
}

function nethvoiceV2UsersMainExtensionFailure(array $result): never
{
    [$payload, $status] = $result;
    $text = is_array($payload) && is_string($payload['message'] ?? null) ? $payload['message'] : null;
    if ($status === 422) {
        nethvoiceV2Invalid([nethvoiceV2FieldError('extension', 'in_use')], $text === null ? null : ['message' => $text]);
    }
    if ($status === 404) {
        nethvoiceV2Fail(404, 'user not found', 'user_not_found');
    }
    nethvoiceV2Fail($status >= 400 && $status < 600 ? $status : 500, $text);
}

function nethvoiceV2UsersSetMainExtension(Request $request, Response $response, array $args): Response
{
    $body = nethvoiceV2Body($request, ['extension', 'outbound_cid']);
    $extension = $body['extension'] ?? null;
    if (!is_string($extension) || preg_match(NETHVOICE_V2_MAIN_EXTENSION, $extension) !== 1) {
        nethvoiceV2Invalid([nethvoiceV2FieldError('extension', $extension === null ? 'required' : 'invalid_format', is_scalar($extension) ? $extension : null)]);
    }
    $outboundcid = $body['outbound_cid'] ?? '';
    if (!is_string($outboundcid) || nethvoiceV2UsersHasControlCharacters($outboundcid)) {
        nethvoiceV2Invalid([nethvoiceV2FieldError('outbound_cid', 'invalid_format')]);
    }
    $username = (string) $args['username'];
    if (mainExtensionsLimitReached($username, $extension)) {
        nethvoiceV2Fail(409, 'community version is limited to ' . communityUsersLimit() . ' users', 'users_limit');
    }
    $result = createMainExtensionForUser($username, $extension, $outboundcid, 'existing');
    nethvoiceV2UsersApply();
    if ($result !== true) {
        nethvoiceV2UsersMainExtensionFailure($result);
    }
    nethvoiceV2Log('INFO', NETHVOICE_V2_USERS_COMPONENT, "main extension $extension assigned to $username");

    return nethvoiceV2Ok($response, 'main extension saved', ['extension' => $extension]);
}

function nethvoiceV2UsersRemoveMainExtension(Request $request, Response $response, array $args): Response
{
    $username = (string) $args['username'];
    $result = createMainExtensionForUser($username, '');
    nethvoiceV2UsersApply();
    if ($result !== true && ($result[1] ?? 500) !== 200) {
        nethvoiceV2UsersMainExtensionFailure($result);
    }
    nethvoiceV2Log('INFO', NETHVOICE_V2_USERS_COMPONENT, "main extension of $username removed");

    return nethvoiceV2Ok($response, 'main extension removed');
}

function nethvoiceV2UsersSetGroups(Request $request, Response $response, array $args): Response
{
    $body = nethvoiceV2Body($request, ['group_ids']);
    if (!array_key_exists('group_ids', $body)) {
        nethvoiceV2Invalid([nethvoiceV2FieldError('group_ids', 'required')]);
    }
    $groupIds = nethvoiceV2UsersIntList($body['group_ids'], 'group_ids');
    $userId = nethvoiceV2UsersUserId((string) $args['username']);
    $db = FreePBX::Database();
    $known = array_map(fn($group) => (int) $group['id'], ctiGroupsList($db));
    $unknown = array_diff($groupIds, $known);
    if ($unknown) {
        nethvoiceV2Invalid([nethvoiceV2FieldError('group_ids', 'not_found', reset($unknown))]);
    }
    ctiSetUserGroups($db, $userId, $groupIds);
    nethvoiceV2UsersApplyProfiles();
    nethvoiceV2Log('INFO', NETHVOICE_V2_USERS_COMPONENT, 'groups of ' . $args['username'] . ' set to [' . implode(',', $groupIds) . ']');

    return nethvoiceV2Ok($response, 'groups saved', ['group_ids' => $groupIds]);
}

function nethvoiceV2UsersProfileExists($db, int $id): bool
{
    $sth = $db->prepare('SELECT COUNT(*) FROM `rest_cti_profiles` WHERE `id` = ?');
    $sth->execute([$id]);

    return (int) $sth->fetchColumn() > 0;
}

function nethvoiceV2UsersSetProfile(Request $request, Response $response, array $args): Response
{
    $body = nethvoiceV2Body($request, ['profile_id']);
    $profileId = $body['profile_id'] ?? null;
    if (!is_int($profileId) || $profileId < 1) {
        nethvoiceV2Invalid([nethvoiceV2FieldError('profile_id', $profileId === null ? 'required' : 'invalid_format')]);
    }
    $userId = nethvoiceV2UsersUserId((string) $args['username']);
    if (!nethvoiceV2UsersProfileExists(FreePBX::Database(), $profileId)) {
        nethvoiceV2Invalid([nethvoiceV2FieldError('profile_id', 'not_found', $profileId)]);
    }
    $result = setCTIUserProfile($userId, $profileId);
    if ($result !== true) {
        nethvoiceV2Fail(500, 'cannot assign the profile');
    }
    nethvoiceV2UsersApplyProfiles();
    nethvoiceV2Log('INFO', NETHVOICE_V2_USERS_COMPONENT, "profile $profileId assigned to " . $args['username']);

    return nethvoiceV2Ok($response, 'profile assigned', ['profile_id' => $profileId]);
}

function nethvoiceV2UserDomain(Request $request, Response $response, array $args): Response
{
    return nethvoiceV2Ok($response, 'user domain status', usersAdminDomainStatus(usersAdminDefaultClient()));
}

function nethvoiceV2UserDomainAccounts(Request $request, Response $response, array $args): Response
{
    return nethvoiceV2Result($response, usersAdminListAccounts(usersAdminDefaultClient()), 'accounts listed', fn($accounts) => ['accounts' => $accounts]);
}

function nethvoiceV2UserLimits(Request $request, Response $response, array $args): Response
{
    $limits = mainExtensionsUserLimits(true);

    return nethvoiceV2Ok($response, 'user limits', [
        'configured' => (int) $limits['configured'],
        'limit' => is_int($limits['limit']) ? $limits['limit'] : null,
        'configurable' => is_int($limits['configurable']) ? $limits['configurable'] : null,
    ]);
}

function nethvoiceV2OrphanExtensions(Request $request, Response $response, array $args): Response
{
    return nethvoiceV2Ok($response, 'extensions of removed users listed', ['orphans' => array_values(listOrphanExtensions())]);
}

function nethvoiceV2ReleaseOrphanExtensions(Request $request, Response $response, array $args): Response
{
    $body = nethvoiceV2Body($request, ['extensions']);
    $extensions = nethvoiceV2UsersExtensionList($body['extensions'] ?? null, 'extensions');
    $result = releaseOrphanExtensions($extensions);
    if ($result !== true) {
        nethvoiceV2Fail($result[1] ?? 500, (string) ($result[0]['message'] ?? ''));
    }
    nethvoiceV2UsersApply();
    nethvoiceV2Log('INFO', NETHVOICE_V2_USERS_COMPONENT, 'released the extensions ' . implode(',', $extensions));

    return nethvoiceV2Ok($response, 'extensions released');
}

function nethvoiceV2ReassignMainExtension(Request $request, Response $response, array $args): Response
{
    $extension = nethvoiceV2UsersExtensionArg($args);
    $body = nethvoiceV2Body($request, ['username']);
    $username = is_string($body['username'] ?? null) ? trim($body['username']) : '';
    if ($username === '') {
        nethvoiceV2Invalid([nethvoiceV2FieldError('username', 'required')]);
    }
    $superadmin = nethvoiceRequestIsSuperadmin($request);
    if (!$superadmin) {
        $refusal = mainExtensionReassignRefusal($extension, $username, (string) $request->getAttribute(NETHVOICE_USERNAME_ATTRIBUTE, ''));
        if ($refusal !== null) {
            nethvoiceV2Fail($refusal[0], (string) ($refusal[1]['message'] ?? ''), is_string($refusal[1]['code'] ?? null) ? $refusal[1]['code'] : null);
        }
    }
    $keyLabels = null;
    $result = reassignMainExtension($extension, $username, $keyLabels);
    if ($result !== true) {
        $status = $result[1] ?? 500;
        $text = (string) ($result[0]['message'] ?? '');
        if ($status === 422) {
            nethvoiceV2Invalid([nethvoiceV2FieldError('username', 'invalid')], $text === '' ? null : ['message' => $text]);
        }
        nethvoiceV2Fail($status, $text);
    }
    usageFactsUserOrigin($username, 'existing');
    triggerMiddlewareProfilesReloadAfterUserSync();
    nethvoiceV2UsersApply();
    nethvoiceV2Log('INFO', NETHVOICE_V2_USERS_COMPONENT, "main extension $extension moved to $username");

    return nethvoiceV2Ok($response, 'main extension reassigned', [
        'key_labels_updated' => (int) ($keyLabels['key_labels_updated'] ?? 0),
        'key_labels_incomplete' => ($keyLabels['key_labels_incomplete'] ?? false) === true,
    ]);
}

function nethvoiceV2UsersVoicemail(array $args, bool $enabled): void
{
    $extension = nethvoiceV2UsersExtensionArg($args);
    if (!voicemailSetState($extension, $enabled)) {
        nethvoiceV2Fail(404, 'extension not found');
    }
    nethvoiceV2UsersApply();
    nethvoiceV2Log('INFO', NETHVOICE_V2_USERS_COMPONENT, "voicemail of $extension " . ($enabled ? 'enabled' : 'disabled'));
}

function nethvoiceV2EnableVoicemail(Request $request, Response $response, array $args): Response
{
    nethvoiceV2UsersVoicemail($args, true);

    return nethvoiceV2Ok($response, 'voicemail enabled');
}

function nethvoiceV2DisableVoicemail(Request $request, Response $response, array $args): Response
{
    nethvoiceV2UsersVoicemail($args, false);

    return nethvoiceV2Ok($response, 'voicemail disabled');
}

function nethvoiceV2UsersSoftwareDeviceArgs(array $args): array
{
    $extension = nethvoiceV2UsersExtensionArg($args);
    $type = (string) ($args['type'] ?? '');
    if (!in_array($type, NETHVOICE_V2_SOFTWARE_DEVICES, true)) {
        nethvoiceV2Fail(404, 'unknown device type');
    }
    $owner = FreePBX::create()->Userman->getUserByDefaultExtension($extension);
    if (!is_array($owner) || empty($owner['username'])) {
        nethvoiceV2Fail(404, 'main extension not found');
    }

    return [$extension, $type];
}

function nethvoiceV2UsersSoftwareExtensions(string $type, string $extension): array
{
    return array_values(array_filter(match ($type) {
        'webrtc' => [getWebRTCExtension($extension), getWebRTCMobileExtension($extension)],
        'nethlink' => [getNethLinkExtension($extension), getNethLinkMobileExtension($extension)],
        'mobile' => [getMobileAppExtension($extension)],
    }, fn($device) => !empty($device)));
}

function nethvoiceV2AddSoftwareDevice(Request $request, Response $response, array $args): Response
{
    [$extension, $type] = nethvoiceV2UsersSoftwareDeviceArgs($args);
    $existing = nethvoiceV2UsersSoftwareExtensions($type, $extension);
    if ($existing) {
        return nethvoiceV2Ok($response, 'device already present', ['extension' => (string) $existing[0]]);
    }
    $device = createExtension($extension, false);
    if ($device === false) {
        nethvoiceV2Fail(500, 'cannot create the extension of the device');
    }
    $assigned = match ($type) {
        'webrtc' => useExtensionAsWebRTC($device),
        'nethlink' => useExtensionAsNethLink($device),
        'mobile' => useExtensionAsMobileApp($device),
    };
    if ($assigned === false) {
        deleteExtension($device);
        nethvoiceV2Fail(500, 'cannot associate the extension to the device');
    }
    nethvoiceV2UsersApply();
    nethvoiceV2Log('INFO', NETHVOICE_V2_USERS_COMPONENT, "$type device $device added to main extension $extension");

    return nethvoiceV2Ok($response, 'device added', ['extension' => (string) $device]);
}

function nethvoiceV2RemoveSoftwareDevice(Request $request, Response $response, array $args): Response
{
    [$extension, $type] = nethvoiceV2UsersSoftwareDeviceArgs($args);
    $devices = nethvoiceV2UsersSoftwareExtensions($type, $extension);
    foreach ($devices as $device) {
        if (!deleteExtension($device)) {
            nethvoiceV2Fail(500, 'cannot delete the extension of the device');
        }
    }
    if ($devices) {
        nethvoiceV2UsersApply();
        nethvoiceV2Log('INFO', NETHVOICE_V2_USERS_COMPONENT, "$type device " . implode(',', $devices) . " removed from main extension $extension");
    }

    return nethvoiceV2Ok($response, $devices ? 'device removed' : 'no device to remove');
}

function nethvoiceV2BulkSettings(Request $request, Response $response, array $args): Response
{
    $query = nethvoiceV2Query($request, ['extensions']);
    $value = $query['extensions'] ?? '';
    if ($value === '') {
        nethvoiceV2Invalid([nethvoiceV2FieldError('extensions', 'required')]);
    }
    $extensions = nethvoiceV2UsersExtensionList(explode(',', $value), 'extensions');

    $settings = [];
    foreach (bulkSettingsRead($extensions) as $key => $value) {
        $settings[NETHVOICE_V2_BULK_NAMES[$key] ?? $key] = $value;
    }

    return nethvoiceV2Ok($response, 'settings read', ['settings' => (object) $settings]);
}

function nethvoiceV2ApplyBulkSettings(Request $request, Response $response, array $args): Response
{
    $body = nethvoiceV2Body($request, ['extensions', 'settings']);
    $extensions = nethvoiceV2UsersExtensionList($body['extensions'] ?? null, 'extensions');
    $settings = $body['settings'] ?? null;
    if (!is_array($settings) || ($settings !== [] && array_is_list($settings))) {
        nethvoiceV2Invalid([nethvoiceV2FieldError('settings', $settings === null ? 'required' : 'invalid_format')]);
    }
    $errors = [];
    $names = array_flip(NETHVOICE_V2_BULK_NAMES);
    $values = [];
    foreach ($settings as $key => $value) {
        $key = (string) $key;
        $name = $names[$key] ?? ($key === 'profile' ? $key : null);
        if ($name === null || (!in_array($name, BULK_SETTINGS, true) && !in_array($name, NETHVOICE_V2_BULK_EXTRA_SETTINGS, true))) {
            $errors[] = nethvoiceV2FieldError("settings.$key", 'unknown_field');
        } elseif (nethvoiceV2UsersHasControlCharacters($value)) {
            $errors[] = nethvoiceV2FieldError("settings.$key", 'invalid_format');
        } else {
            $values[$name] = $value;
        }
    }
    $ringtime = $settings['ring_time'] ?? null;
    if ($ringtime !== null && (!(is_int($ringtime) || is_string($ringtime)) || preg_match('/^[0-9]+$/D', (string) $ringtime) !== 1 || (int) $ringtime > NETHVOICE_V2_RING_TIME_MAX)) {
        $errors[] = nethvoiceV2FieldError('settings.ring_time', 'out_of_range', is_scalar($ringtime) ? $ringtime : null);
    }
    $variable = $settings['outbound_cid_variable'] ?? null;
    if ($variable !== null && (!is_int($variable) || $variable < 0)) {
        $errors[] = nethvoiceV2FieldError('settings.outbound_cid_variable', 'invalid_format');
    }
    if ($errors) {
        nethvoiceV2Invalid($errors);
    }
    $failure = bulkSettingsApply($extensions, $values);
    nethvoiceV2UsersApply();
    if ($failure !== '') {
        nethvoiceV2Log('ERROR', NETHVOICE_V2_USERS_COMPONENT, 'bulk settings of ' . implode(',', $extensions) . ': ' . trim($failure));
        nethvoiceV2Fail(500, 'unable to apply the settings');
    }
    nethvoiceV2Log('INFO', NETHVOICE_V2_USERS_COMPONENT, 'bulk settings applied to ' . implode(',', $extensions));

    return nethvoiceV2Ok($response, 'settings applied');
}

function nethvoiceV2Voicemails(Request $request, Response $response, array $args): Response
{
    $voicemails = [];
    foreach (voicemailBoxes() as $extension => $box) {
        $voicemails[] = [
            'extension' => (string) $extension,
            'name' => is_array($box) ? (string) ($box['name'] ?? '') : '',
            'email' => is_array($box) ? (string) ($box['email'] ?? '') : '',
        ];
    }

    return nethvoiceV2Ok($response, 'voicemails listed', ['voicemails' => $voicemails]);
}

function nethvoiceV2Destinations(Request $request, Response $response, array $args): Response
{
    $destinations = bulkDestinations();
    // The test phones of the administrators are not destinations.
    $adminPhones = adminPhoneHiddenExtensions();
    if (is_array($destinations) && $adminPhones !== []) {
        foreach ($destinations as $category => $group) {
            if (is_array($group)) {
                $kept = array_filter($group, fn($item) => !is_array($item) || !adminPhoneIsDestination($item['destination'] ?? '', $adminPhones));
                $destinations[$category] = array_is_list($group) ? array_values($kept) : $kept;
            }
        }
    }

    return nethvoiceV2Ok($response, 'destinations listed', ['destinations' => is_array($destinations) && $destinations !== [] ? $destinations : (object) []]);
}

function nethvoiceV2UsersGroups($db): array
{
    $imported = ctiDomainGroupsLinkedIds($db);
    return array_map(fn($group) => ['id' => (int) $group['id'], 'name' => (string) $group['name'], 'source' => isset($imported[(int) $group['id']]) ? 'user_domain' : 'nethvoice'], ctiGroupsList($db));
}

function nethvoiceV2UsersGroupNameFailure(int $status, string $message, $name = null): never
{
    $code = match (true) {
        str_starts_with($message, 'Enter the group name') => 'required',
        str_starts_with($message, 'The group name must be at most') => 'too_long',
        str_starts_with($message, 'The group name cannot contain commas') => 'invalid_format',
        str_starts_with($message, 'The group name must contain a letter or a digit') => 'needs_letter_or_digit',
        str_starts_with($message, 'A group with this name already exists') => 'already_exists',
        str_starts_with($message, 'A group with a similar name already exists') => 'too_similar',
        default => null,
    };
    if ($code === null) {
        nethvoiceV2Fail($status, $message);
    }
    nethvoiceV2Invalid([nethvoiceV2FieldError('name', $code, in_array($code, ['already_exists', 'too_similar'], true) && is_string($name) ? trim($name) : null)], ['message' => $message]);
}

function nethvoiceV2UsersGroupFailure(int $status, $body, $name = null): never
{
    $message = is_array($body) && is_string($body['message'] ?? null) ? $body['message'] : (NETHVOICE_V2_MESSAGES[$status] ?? 'error');
    if (is_array($body) && is_array($body['errors'] ?? null)) {
        nethvoiceV2Fail($status, $message, null, ['details' => array_values($body['errors'])]);
    }
    if ($status === 404) {
        nethvoiceV2Fail(404, 'group not found');
    }
    nethvoiceV2UsersGroupNameFailure($status, $message, $name);
}

function nethvoiceV2Groups(Request $request, Response $response, array $args): Response
{
    return nethvoiceV2Ok($response, 'groups listed', ['groups' => nethvoiceV2UsersGroups(FreePBX::Database())]);
}

function nethvoiceV2CreateGroup(Request $request, Response $response, array $args): Response
{
    $body = nethvoiceV2Body($request, ['name']);
    $db = FreePBX::Database();
    $issue = ctiGroupNameIssue(ctiGroupsList($db), null, $body['name'] ?? null);
    if ($issue !== null) {
        nethvoiceV2UsersGroupNameFailure($issue[0], $issue[1], $body['name'] ?? null);
    }
    $id = ctiCreateGroup(trim($body['name']));
    if ($id === false) {
        nethvoiceV2Fail(500, 'cannot create the group');
    }
    nethvoiceV2UsersApplyProfiles();
    nethvoiceV2Log('INFO', NETHVOICE_V2_USERS_COMPONENT, "group $id created");

    return nethvoiceV2Created($response, 'group created', ['id' => (int) $id]);
}

function nethvoiceV2RenameGroup(Request $request, Response $response, array $args): Response
{
    $id = nethvoiceV2UsersId($args);
    $body = nethvoiceV2Body($request, ['name']);
    [$status, $result, $renamed] = ctiRenameGroup(FreePBX::Database(), phonebookDatabase(), NethCTI::Database(), PHONEBOOK_SOURCES_DIR, $id, $body['name'] ?? null);
    if ($renamed) {
        nethvoiceV2UsersApplyProfiles();
        nethvoiceV2Log('INFO', NETHVOICE_V2_USERS_COMPONENT, "group $id renamed");
    }
    if ($status !== 200) {
        nethvoiceV2UsersGroupFailure($status, $result, $body['name'] ?? null);
    }

    return nethvoiceV2Ok($response, 'group renamed', is_array($result) && $result !== [] ? $result : null);
}

function nethvoiceV2DeleteGroup(Request $request, Response $response, array $args): Response
{
    $id = nethvoiceV2UsersId($args);
    $db = FreePBX::Database();
    [$status, $body] = ctiDeleteGroup($db, $id, fn($name) => ctiDeleteGroupSharing($db, phonebookDatabase(), NethCTI::Database(), PHONEBOOK_SOURCES_DIR, $name));
    if ($status !== 200) {
        nethvoiceV2UsersGroupFailure($status, $body);
    }
    nethvoiceV2UsersApplyProfiles();
    nethvoiceV2Log('INFO', NETHVOICE_V2_USERS_COMPONENT, "group $id deleted");

    return nethvoiceV2Ok($response, 'group deleted');
}

function nethvoiceV2UsersRequireGroup($db, int $id): void
{
    foreach (ctiGroupsList($db) as $group) {
        if ((int) $group['id'] === $id) {
            return;
        }
    }
    nethvoiceV2Fail(404, 'group not found');
}

function nethvoiceV2GroupMembers(Request $request, Response $response, array $args): Response
{
    $id = nethvoiceV2UsersId($args);
    $db = FreePBX::Database();
    nethvoiceV2UsersRequireGroup($db, $id);
    $members = array_values(array_unique(array_map(fn($member) => (int) $member->user_id, ctiGroupMembers($db, $id))));

    return nethvoiceV2Ok($response, 'group members listed', ['user_ids' => $members]);
}

function nethvoiceV2AllGroupMembers(Request $request, Response $response, array $args): Response
{
    nethvoiceV2Query($request, []);
    $members = [];
    foreach (ctiAllGroupMemberIds(FreePBX::Database()) as $groupId => $userIds) {
        $members[] = ['group_id' => $groupId, 'user_ids' => $userIds];
    }

    return nethvoiceV2Ok($response, 'group members listed', ['members' => $members]);
}

function nethvoiceV2SetGroupMembers(Request $request, Response $response, array $args): Response
{
    $id = nethvoiceV2UsersId($args);
    $body = nethvoiceV2Body($request, ['user_ids']);
    if (!array_key_exists('user_ids', $body)) {
        nethvoiceV2Invalid([nethvoiceV2FieldError('user_ids', 'required')]);
    }
    $userIds = nethvoiceV2UsersIntList($body['user_ids'], 'user_ids');
    $db = FreePBX::Database();
    nethvoiceV2UsersRequireGroup($db, $id);
    ctiSetGroupMembers($db, $id, $userIds);
    nethvoiceV2UsersApplyProfiles();
    nethvoiceV2Log('INFO', NETHVOICE_V2_USERS_COMPONENT, "members of group $id set to " . ($userIds === [] ? 'none' : 'the users ' . implode(',', $userIds)));

    return nethvoiceV2Ok($response, 'group members saved', ['user_ids' => $userIds]);
}

function nethvoiceV2Profiles(Request $request, Response $response, array $args): Response
{
    $profiles = getCTIPermissionProfiles(false, false, true);
    if (!is_array($profiles)) {
        nethvoiceV2Fail(500, 'cannot read the profiles');
    }

    return nethvoiceV2Ok($response, 'profiles listed', ['profiles' => array_values($profiles)]);
}

function nethvoiceV2Profile(Request $request, Response $response, array $args): Response
{
    $id = nethvoiceV2UsersId($args);
    $profile = getCTIPermissionProfiles($id, false, true);
    if (!is_array($profile) || !isset($profile['name'])) {
        nethvoiceV2Fail(404, 'profile not found');
    }

    return nethvoiceV2Ok($response, 'profile read', ['profile' => $profile]);
}

function nethvoiceV2UsersProfileBody(Request $request): array
{
    $body = nethvoiceV2Body($request, ['name', 'macro_permissions', 'outbound_routes_permissions']);
    if (array_key_exists('macro_permissions', $body) && !is_array($body['macro_permissions'])) {
        nethvoiceV2Invalid([nethvoiceV2FieldError('macro_permissions', 'invalid_format')]);
    }
    if (array_key_exists('outbound_routes_permissions', $body) && (!is_array($body['outbound_routes_permissions']) || !array_is_list($body['outbound_routes_permissions']))) {
        nethvoiceV2Invalid([nethvoiceV2FieldError('outbound_routes_permissions', 'invalid_format')]);
    }
    if (nethvoiceV2UsersHasControlCharacters($body['name'] ?? '')) {
        nethvoiceV2Invalid([nethvoiceV2FieldError('name', 'invalid_format')]);
    }

    return $body;
}

function nethvoiceV2UsersProfileCheck(?int $status, ?string $message, $name = null): void
{
    if ($status === 409) {
        nethvoiceV2AlreadyExists('name', is_string($name) ? trim($name) : null, $message);
    }
    if ($status === 422) {
        nethvoiceV2Invalid([nethvoiceV2FieldError('name', 'invalid')], (string) $message === '' ? null : ['message' => (string) $message]);
    }
    if ($status === 404) {
        nethvoiceV2Fail(404, 'profile not found');
    }
    if ($status !== null) {
        nethvoiceV2Fail($status, $message);
    }
}

function nethvoiceV2CreateProfile(Request $request, Response $response, array $args): Response
{
    $body = nethvoiceV2UsersProfileBody($request);
    [$status, $message, $profile] = ctiProfileCreateCheck($body);
    nethvoiceV2UsersProfileCheck($status, $message, $body['name'] ?? null);
    $id = postCTIProfile($profile);
    if (!$id) {
        nethvoiceV2Fail(500, 'cannot create the profile');
    }
    nethvoiceV2UsersApplyProfiles();
    nethvoiceV2Log('INFO', NETHVOICE_V2_USERS_COMPONENT, "profile $id created");

    return nethvoiceV2Created($response, 'profile created', ['id' => (int) $id]);
}

function nethvoiceV2UpdateProfile(Request $request, Response $response, array $args): Response
{
    $id = nethvoiceV2UsersId($args);
    $body = nethvoiceV2UsersProfileBody($request);
    [$status, $message, $profile] = ctiProfileUpdateCheck($id, $body);
    nethvoiceV2UsersProfileCheck($status, $message, $body['name'] ?? null);
    $outcome = ctiProfileWithLock(fn() => postCTIProfile($profile, $id));
    if ($outcome === null) {
        nethvoiceV2Fail(423, strtolower(CTI_PROFILES_LOCKED));
    }
    if (!$outcome[0]) {
        nethvoiceV2Fail(500, 'cannot save the profile');
    }
    nethvoiceV2UsersApplyProfiles();
    nethvoiceV2Log('INFO', NETHVOICE_V2_USERS_COMPONENT, "profile $id updated");

    return nethvoiceV2Ok($response, 'profile updated');
}

function nethvoiceV2DeleteProfile(Request $request, Response $response, array $args): Response
{
    $id = nethvoiceV2UsersId($args);
    if (!nethvoiceV2UsersProfileExists(FreePBX::Database(), $id)) {
        nethvoiceV2Fail(404, 'profile not found');
    }
    if (!deleteCTIProfile($id)) {
        nethvoiceV2Fail(500, 'cannot delete the profile');
    }
    nethvoiceV2UsersApplyProfiles();
    nethvoiceV2Log('INFO', NETHVOICE_V2_USERS_COMPONENT, "profile $id deleted");

    return nethvoiceV2Ok($response, 'profile deleted');
}
