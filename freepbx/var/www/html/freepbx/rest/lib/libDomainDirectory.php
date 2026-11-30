<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

const DOMAIN_DIRECTORY_INVALID_CREDENTIALS = 49;

interface DomainAdminsDirectory
{
    public function authenticate(string $username, string $password): array|false|null;

    public function read(array $groupNames): ?array;
}

function domainDirectoryEscape(string $value): string
{
    return preg_replace_callback('/[\\\\*()\x00]/', fn($match) => sprintf('\\%02x', ord($match[0])), $value);
}

function domainDirectoryAny(string $attribute, array $values): string
{
    $terms = array_map(fn($value) => '(' . $attribute . '=' . domainDirectoryEscape((string) $value) . ')', array_values($values));
    return count($terms) === 1 ? $terms[0] : '(|' . implode('', $terms) . ')';
}

function domainDirectoryValues(array $entry, string $attribute): array
{
    $values = $entry[strtolower($attribute)] ?? [];
    if (!is_array($values)) {
        return [];
    }
    unset($values['count']);
    return array_values(array_filter($values, fn($value) => is_string($value) && $value !== ''));
}

function domainDirectoryValue(array $entry, string $attribute): ?string
{
    return domainDirectoryValues($entry, $attribute)[0] ?? null;
}

function domainDirectoryEntries($entries): array
{
    if (!is_array($entries)) {
        return [];
    }
    unset($entries['count']);
    return array_values(array_filter($entries, 'is_array'));
}

class LdapDomainDirectory implements DomainAdminsDirectory
{
    public function __construct(
        private string $host,
        private string $port,
        private string $bindDn,
        private string $bindPassword,
        private string $baseDn,
        private string $schema
    ) {
    }

    public function authenticate(string $username, string $password): array|false|null
    {
        if ($username === '' || $password === '') {
            return false;
        }
        $connection = $this->serviceConnection();
        if ($connection === null) {
            return null;
        }
        $user = $this->findUser($connection, $username);
        if (!is_array($user)) {
            return $user;
        }
        $userConnection = $this->connect();
        if ($userConnection === null) {
            return null;
        }
        if (!@ldap_bind($userConnection, $user['dn'], $password)) {
            return ldap_errno($userConnection) === DOMAIN_DIRECTORY_INVALID_CREDENTIALS ? false : null;
        }
        $groups = $this->search($connection, $this->isAd()
            ? '(&(objectClass=group)(member=' . domainDirectoryEscape($user['dn']) . '))'
            : '(&(objectClass=posixGroup)(memberUid=' . domainDirectoryEscape($user['user']) . '))', ['cn']);
        if ($groups === null) {
            return null;
        }
        return [
            'uid' => $user['user'],
            'groups' => array_values(array_filter(array_map(fn($group) => domainDirectoryValue($group, 'cn'), $groups))),
        ];
    }

    public function read(array $groupNames): ?array
    {
        $connection = $this->serviceConnection();
        if ($connection === null) {
            return null;
        }
        if (!$groupNames) {
            return ['groups' => [], 'users' => []];
        }
        $memberAttribute = $this->isAd() ? 'member' : 'memberUid';
        $entries = $this->search($connection, '(&(objectClass=' . ($this->isAd() ? 'group' : 'posixGroup') . ')' . domainDirectoryAny('cn', $groupNames) . ')', ['cn', $memberAttribute]);
        if ($entries === null) {
            return null;
        }
        $groups = [];
        $members = [];
        foreach ($entries as $entry) {
            $name = domainDirectoryValue($entry, 'cn');
            if ($name === null) {
                continue;
            }
            $values = domainDirectoryValues($entry, $memberAttribute);
            $groups[] = ['group' => $name, 'members' => $values];
            foreach ($values as $value) {
                $members[strtolower($value)] = $value;
            }
        }
        $users = $this->isAd() ? $this->usersByDn($connection, array_values($members)) : $this->usersByName($connection, array_values($members));
        if ($users === null) {
            return null;
        }
        $result = [];
        foreach ($groups as $group) {
            $names = [];
            foreach ($group['members'] as $member) {
                if (isset($users[strtolower($member)])) {
                    $names[] = $users[strtolower($member)]['user'];
                }
            }
            $result[] = ['group' => $group['group'], 'users' => $names];
        }
        return ['groups' => $result, 'users' => array_values(array_unique(array_values($users), SORT_REGULAR))];
    }

    private function isAd(): bool
    {
        return strtolower($this->schema) === 'ad';
    }

    private function nameAttribute(): string
    {
        return $this->isAd() ? 'sAMAccountName' : 'uid';
    }

    private function userFilter(): string
    {
        return $this->isAd() ? '(objectClass=user)(objectCategory=person)' : '(objectClass=posixAccount)';
    }

    private function connect()
    {
        if (!function_exists('ldap_connect') || $this->host === '' || $this->baseDn === '') {
            return null;
        }
        $host = str_contains($this->host, ':') ? '[' . $this->host . ']' : $this->host;
        $connection = @ldap_connect('ldap://' . $host . ($this->port === '' ? '' : ':' . $this->port));
        if ($connection === false) {
            return null;
        }
        ldap_set_option($connection, LDAP_OPT_PROTOCOL_VERSION, 3);
        ldap_set_option($connection, LDAP_OPT_REFERRALS, 0);
        ldap_set_option($connection, LDAP_OPT_NETWORK_TIMEOUT, 5);
        ldap_set_option($connection, LDAP_OPT_TIMELIMIT, 10);
        return $connection;
    }

    private function serviceConnection()
    {
        $connection = $this->connect();
        if ($connection === null || !@ldap_bind($connection, $this->bindDn, $this->bindPassword)) {
            return null;
        }
        return $connection;
    }

    private function search($connection, string $filter, array $attributes): ?array
    {
        $result = @ldap_search($connection, $this->baseDn, $filter, $attributes);
        if ($result === false) {
            return null;
        }
        $entries = @ldap_get_entries($connection, $result);
        return $entries === false ? null : domainDirectoryEntries($entries);
    }

    private function user(array $entry): ?array
    {
        $name = domainDirectoryValue($entry, $this->nameAttribute());
        if ($name === null) {
            return null;
        }
        $control = domainDirectoryValue($entry, 'userAccountControl');
        return [
            'user' => $name,
            'display_name' => domainDirectoryValue($entry, 'displayName') ?? domainDirectoryValue($entry, 'cn'),
            'locked' => $this->isAd() && $control !== null && ctype_digit($control) ? ((int) $control & 2) === 2 : null,
        ];
    }

    private function findUser($connection, string $username): array|false|null
    {
        $entries = $this->search($connection, '(&' . $this->userFilter() . '(' . $this->nameAttribute() . '=' . domainDirectoryEscape($username) . '))', [$this->nameAttribute(), 'displayName', 'cn', 'userAccountControl']);
        if ($entries === null) {
            return null;
        }
        if (count($entries) !== 1 || !is_string($entries[0]['dn'] ?? null)) {
            return false;
        }
        $user = $this->user($entries[0]);
        return $user === null || ($user['locked'] ?? false) ? false : $user + ['dn' => $entries[0]['dn']];
    }

    private function usersByName($connection, array $names): ?array
    {
        $users = [];
        foreach (array_chunk($names, 50) as $chunk) {
            $entries = $this->search($connection, '(&' . $this->userFilter() . domainDirectoryAny($this->nameAttribute(), $chunk) . ')', [$this->nameAttribute(), 'displayName', 'cn']);
            if ($entries === null) {
                return null;
            }
            foreach ($entries as $entry) {
                $user = $this->user($entry);
                if ($user !== null) {
                    $users[strtolower($user['user'])] = $user;
                }
            }
        }
        return $users;
    }

    private function usersByDn($connection, array $dns): ?array
    {
        $users = [];
        foreach ($dns as $dn) {
            $result = @ldap_read($connection, $dn, '(&' . $this->userFilter() . ')', [$this->nameAttribute(), 'displayName', 'cn', 'userAccountControl']);
            if ($result === false) {
                if (ldap_errno($connection) === 32) {
                    continue;
                }
                return null;
            }
            $entries = @ldap_get_entries($connection, $result);
            $user = $entries === false ? null : $this->user(domainDirectoryEntries($entries)[0] ?? []);
            if ($user !== null) {
                $users[strtolower($dn)] = $user;
            }
        }
        return $users;
    }
}

function domainDirectoryDefault(): ?DomainAdminsDirectory
{
    $env = fn(string $name) => (string) ($_ENV[$name] ?? getenv($name) ?: '');
    if ($env('NETHVOICE_LDAP_HOST') === '' || $env('NETHVOICE_LDAP_BASE') === '') {
        return null;
    }
    return new LdapDomainDirectory(
        $env('NETHVOICE_LDAP_HOST'),
        $env('NETHVOICE_LDAP_PORT'),
        $env('NETHVOICE_LDAP_USER'),
        $env('NETHVOICE_LDAP_PASS'),
        $env('NETHVOICE_LDAP_BASE'),
        $env('NETHVOICE_LDAP_SCHEMA')
    );
}
