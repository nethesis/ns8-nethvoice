<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

require_once __DIR__ . '/libUsersAdmin.php';
require_once __DIR__ . '/libCTIGroups.php';
require_once __DIR__ . '/../api-v2/lib/Response.php';

const CTI_DOMAIN_GROUPS_TABLE = 'rest_cti_domain_groups';
const CTI_DOMAIN_GROUPS_LOCK = '/var/run/nethvoice/domain-groups.lock';
const CTI_DOMAIN_GROUPS_DRIVERS = ['openldap2', 'msad2', 'openldap', 'msad'];
const CTI_DOMAIN_GROUPS_LINKED = 'linked';
const CTI_DOMAIN_GROUPS_DELETED = 'deleted';
const CTI_DOMAIN_GROUPS_SKIPPED = 'skipped';
const CTI_DOMAIN_GROUPS_INSTANCE_PATTERN = '/^nethvoice(?:[a-z0-9-]*[a-z0-9])?-(?:members|settings)$/D';
const CTI_DOMAIN_GROUPS_BUILTIN = [
    'locals',
    'domain users',
    'domain guests',
    'domain computers',
    'domain controllers',
    'read-only domain controllers',
    'enterprise read-only domain controllers',
    'cloneable domain controllers',
    'schema admins',
    'enterprise admins',
    'key admins',
    'enterprise key admins',
    'group policy creator owners',
    'protected users',
    'administrators',
    'users',
    'guests',
    'account operators',
    'server operators',
    'print operators',
    'backup operators',
    'replicator',
    'dnsadmins',
    'dnsupdateproxy',
    'cert publishers',
    'ras and ias servers',
    'allowed rodc password replication group',
    'denied rodc password replication group',
    'pre-windows 2000 compatible access',
    'windows authorization access group',
    'terminal server license servers',
    'incoming forest trust builders',
    'remote desktop users',
    'network configuration operators',
    'performance monitor users',
    'performance log users',
    'distributed com users',
    'iis_iusrs',
    'cryptographic operators',
    'event log readers',
    'certificate service dcom access',
];

function ctiDomainGroupsLog(string $level, string $message): void
{
    nethvoiceV2Log($level, 'USERS', 'user domain groups: ' . $message);
}

function ctiDomainGroupExcluded(string $name, ?string $prefix): bool
{
    $name = strtolower(trim($name));
    if ($name === '' || $name === USERS_ADMIN_DOMAIN_ADMINS_GROUP) {
        return true;
    }
    if (in_array($name, USERS_ADMIN_PRIVILEGED_GROUPS, true) || in_array($name, CTI_DOMAIN_GROUPS_BUILTIN, true)) {
        return true;
    }
    if (preg_match(USERS_ADMIN_NETHVOICE_GROUP_PATTERN, $name) === 1 || preg_match(CTI_DOMAIN_GROUPS_INSTANCE_PATTERN, $name) === 1) {
        return true;
    }
    $own = array_map('strtolower', array_values(usersAdminOwnGroups($prefix)));
    if ($prefix !== null) {
        $own[] = strtolower($prefix . '-members');
        $own[] = strtolower($prefix . '-settings');
    }
    return in_array($name, $own, true);
}

function ctiDomainGroupKey(array $group): string
{
    $authid = trim((string) ($group['authid'] ?? ''));
    return $authid !== '' ? $authid : 'name:' . mb_strtolower(trim((string) $group['groupname']));
}

function ctiDomainGroupsMemberIds($raw): array
{
    $ids = is_string($raw) ? json_decode($raw, true) : $raw;
    if (!is_array($ids)) {
        return [];
    }
    $members = [];
    foreach ($ids as $id) {
        if (is_int($id) || (is_string($id) && ctype_digit($id))) {
            $members[(int) $id] = true;
        }
    }
    return array_keys($members);
}

function ctiDomainGroupsRead(PDO $db): array
{
    $drivers = implode(', ', array_fill(0, count(CTI_DOMAIN_GROUPS_DRIVERS), '?'));
    $sth = $db->prepare('SELECT `g`.`authid`, `g`.`groupname`, `g`.`users` FROM `userman_groups` `g` JOIN `userman_directories` `d` ON `d`.`id` = `g`.`auth` WHERE `d`.`active` = 1 AND LOWER(`d`.`driver`) IN (' . $drivers . ') ORDER BY `g`.`id`');
    $sth->execute(CTI_DOMAIN_GROUPS_DRIVERS);
    $groups = [];
    foreach ($sth->fetchAll(PDO::FETCH_ASSOC) as $row) {
        if (!is_string($row['groupname'] ?? null) || trim($row['groupname']) === '') {
            continue;
        }
        $groups[] = ['authid' => $row['authid'], 'groupname' => $row['groupname'], 'users' => ctiDomainGroupsMemberIds($row['users'] ?? null)];
    }
    return $groups;
}

function ctiDomainGroupsUsers(PDO $db): array
{
    $users = [];
    foreach ($db->query('SELECT `id`, `username` FROM `userman_users`')->fetchAll(PDO::FETCH_ASSOC) as $row) {
        if (!in_array(strtolower((string) $row['username']), USERS_ADMIN_PROTECTED_ACCOUNTS, true)) {
            $users[(int) $row['id']] = true;
        }
    }
    return $users;
}

function ctiDomainGroupsLinks(PDO $db): array
{
    $links = [];
    foreach ($db->query('SELECT `domain_id`, `domain_name`, `group_id`, `state`, `members` FROM `' . CTI_DOMAIN_GROUPS_TABLE . '`')->fetchAll(PDO::FETCH_ASSOC) as $row) {
        $links[(string) $row['domain_id']] = [
            'domain_name' => (string) $row['domain_name'],
            'group_id' => $row['group_id'] === null ? null : (int) $row['group_id'],
            'state' => (string) $row['state'],
            'members' => ctiDomainGroupsMemberIds($row['members']),
        ];
    }
    return $links;
}

function ctiDomainGroupsLinkedIds($db): array
{
    try {
        $sth = $db->prepare('SELECT `group_id` FROM `' . CTI_DOMAIN_GROUPS_TABLE . '` WHERE `state` = ? AND `group_id` IS NOT NULL');
        $sth->execute([CTI_DOMAIN_GROUPS_LINKED]);
        $ids = [];
        foreach ($sth->fetchAll(PDO::FETCH_ASSOC) as $row) {
            $ids[(int) $row['group_id']] = true;
        }
        return $ids;
    } catch (Throwable $e) {
        ctiDomainGroupsLog('ERROR', 'cannot read the imported groups: ' . $e->getMessage());
        return [];
    }
}

function ctiDomainGroupsSaveLink(PDO $db, string $key, ?array $link, string $name, ?int $groupId, string $state, array $members, string $now): void
{
    sort($members);
    $encoded = json_encode(array_values($members));
    if ($link === null) {
        $db->prepare('INSERT INTO `' . CTI_DOMAIN_GROUPS_TABLE . '` (`domain_id`, `domain_name`, `group_id`, `state`, `members`, `created_at`, `synced_at`) VALUES (?, ?, ?, ?, ?, ?, ?)')
            ->execute([$key, $name, $groupId, $state, $encoded, $now, $now]);
        return;
    }
    $previous = $link['members'];
    sort($previous);
    if ($link['domain_name'] === $name && $link['group_id'] === $groupId && $link['state'] === $state && $previous === $members) {
        return;
    }
    $db->prepare('UPDATE `' . CTI_DOMAIN_GROUPS_TABLE . '` SET `domain_name` = ?, `group_id` = ?, `state` = ?, `members` = ?, `synced_at` = ? WHERE `domain_id` = ?')
        ->execute([$name, $groupId, $state, $encoded, $now, $key]);
}

function ctiDomainGroupsAddMembers(PDO $db, int $groupId, array $userIds): int
{
    if ($userIds === []) {
        return 0;
    }
    $sth = $db->prepare('SELECT `user_id` FROM `rest_cti_users_groups` WHERE `group_id` = ?');
    $sth->execute([$groupId]);
    $current = array_fill_keys(array_map('intval', $sth->fetchAll(PDO::FETCH_COLUMN)), true);
    $insert = $db->prepare('INSERT INTO `rest_cti_users_groups` (`user_id`, `group_id`) VALUES (?, ?)');
    $added = 0;
    foreach ($userIds as $userId) {
        if (!isset($current[$userId])) {
            $insert->execute([$userId, $groupId]);
            $current[$userId] = true;
            $added++;
        }
    }
    return $added;
}

function ctiDomainGroupsCreate(string $name)
{
    require_once __DIR__ . '/libCTI.php';
    return ctiCreateGroup($name);
}

function ctiDomainGroupsApply(): void
{
    require_once __DIR__ . '/libMiddleware.php';
    usersAdminScheduleReload();
    triggerMiddlewareProfilesReload();
}

function ctiDomainGroupsImport(PDO $db, ?string $prefix, ?callable $create = null, ?callable $now = null): array
{
    $create = $create ?? 'ctiDomainGroupsCreate';
    $now = ($now ?? fn() => gmdate('Y-m-d H:i:s'))();
    $report = ['created' => [], 'linked' => [], 'members_added' => 0, 'skipped' => [], 'forgotten' => [], 'failed' => []];
    $users = ctiDomainGroupsUsers($db);
    $links = ctiDomainGroupsLinks($db);
    $wizard = $db->query('SELECT `id`, `name` FROM `rest_cti_groups`')->fetchAll(PDO::FETCH_ASSOC);
    $existing = array_fill_keys(array_map(fn($group) => (int) $group['id'], $wizard), true);

    foreach (ctiDomainGroupsRead($db) as $group) {
        $name = trim((string) $group['groupname']);
        if (ctiDomainGroupExcluded($name, $prefix)) {
            continue;
        }
        $key = ctiDomainGroupKey($group);
        $link = $links[$key] ?? null;
        $members = array_values(array_filter($group['users'], fn($id) => isset($users[$id])));
        sort($members);
        try {
            if ($link !== null && $link['state'] === CTI_DOMAIN_GROUPS_DELETED) {
                ctiDomainGroupsSaveLink($db, $key, $link, $name, null, CTI_DOMAIN_GROUPS_DELETED, $link['members'], $now);
                continue;
            }
            if ($link !== null && $link['state'] === CTI_DOMAIN_GROUPS_LINKED) {
                if ($link['group_id'] === null || !isset($existing[$link['group_id']])) {
                    ctiDomainGroupsSaveLink($db, $key, $link, $name, null, CTI_DOMAIN_GROUPS_DELETED, $link['members'], $now);
                    $report['forgotten'][] = $name;
                    continue;
                }
                $new = array_values(array_diff($members, $link['members']));
                $db->beginTransaction();
                try {
                    $report['members_added'] += ctiDomainGroupsAddMembers($db, $link['group_id'], $new);
                    ctiDomainGroupsSaveLink($db, $key, $link, $name, $link['group_id'], CTI_DOMAIN_GROUPS_LINKED, $members, $now);
                    $db->commit();
                } catch (Throwable $e) {
                    $db->rollBack();
                    throw $e;
                }
                continue;
            }

            $groupId = null;
            foreach ($wizard as $candidate) {
                if (mb_strtolower(trim((string) $candidate['name'])) === mb_strtolower($name)) {
                    $groupId = (int) $candidate['id'];
                    break;
                }
            }
            if ($groupId === null) {
                $issue = ctiGroupNameIssue($wizard, null, $name);
                if ($issue !== null) {
                    if ($link === null) {
                        ctiDomainGroupsLog('WARNING', 'group "' . $name . '" not imported: ' . $issue[1]);
                    }
                    ctiDomainGroupsSaveLink($db, $key, $link, $name, null, CTI_DOMAIN_GROUPS_SKIPPED, [], $now);
                    $report['skipped'][] = $name;
                    continue;
                }
                $created = $create($name);
                if ($created === false || $created === null) {
                    throw new RuntimeException('cannot create the group');
                }
                $groupId = (int) $created;
                $wizard[] = ['id' => $groupId, 'name' => $name];
                $existing[$groupId] = true;
                $report['created'][] = $name;
            } else {
                $report['linked'][] = $name;
            }
            $db->beginTransaction();
            try {
                $report['members_added'] += ctiDomainGroupsAddMembers($db, $groupId, $members);
                ctiDomainGroupsSaveLink($db, $key, $link, $name, $groupId, CTI_DOMAIN_GROUPS_LINKED, $members, $now);
                $db->commit();
            } catch (Throwable $e) {
                $db->rollBack();
                throw $e;
            }
            $links[$key] = ['domain_name' => $name, 'group_id' => $groupId, 'state' => CTI_DOMAIN_GROUPS_LINKED, 'members' => $members];
        } catch (Throwable $e) {
            ctiDomainGroupsLog('ERROR', 'cannot import the group "' . $name . '": ' . $e->getMessage());
            $report['failed'][] = $name;
        }
    }
    return $report;
}

function ctiDomainGroupsSummary(array $report): string
{
    $parts = [];
    foreach (['created' => 'created', 'linked' => 'linked to an existing group'] as $key => $label) {
        if ($report[$key] !== []) {
            $parts[] = count($report[$key]) . ' ' . $label . ' (' . implode(', ', $report[$key]) . ')';
        }
    }
    if ($report['members_added'] > 0) {
        $parts[] = $report['members_added'] . ' members added';
    }

    return 'import done, ' . implode(', ', $parts);
}

function ctiDomainGroupsChanged(array $report): bool
{
    return $report['created'] !== [] || $report['linked'] !== [] || $report['members_added'] > 0;
}

function ctiDomainGroupsSync(?PDO $db = null, ?string $prefix = null, ?callable $apply = null, ?callable $create = null, string $lockFile = CTI_DOMAIN_GROUPS_LOCK): bool
{
    try {
        $db = $db ?? FreePBX::Database();
        $prefix = $prefix ?? usersAdminGroupPrefix();
        $report = usersAdminWithMembersLock($lockFile, fn() => ctiDomainGroupsImport($db, $prefix, $create));
        if (ctiDomainGroupsChanged($report)) {
            ctiDomainGroupsLog('INFO', ctiDomainGroupsSummary($report));
            ($apply ?? 'ctiDomainGroupsApply')();
        }
        return $report['failed'] === [];
    } catch (Throwable $e) {
        ctiDomainGroupsLog('ERROR', 'import failed: ' . $e->getMessage());
        return false;
    }
}
