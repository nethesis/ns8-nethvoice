<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

const DOMAIN_DIRECTORY_INVALID_CREDENTIALS = 49;
const DOMAIN_DIRECTORY_SIZE_LIMIT_EXCEEDED = 4;

interface UserDirectory
{
    public function authenticate(string $username, string $password): array|false|null;

    // The users found, keyed by lowercase name: a name missing from a non-null answer does not exist.
    // Null when the directory cannot answer completely.
    public function users(array $usernames): ?array;

    public function search(string $text, int $limit): ?array;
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

/**
 * Whether a directory entry is locked: AD by the ACCOUNTDISABLE bit of userAccountControl (null when
 * the attribute is missing or not a number); RFC2307 (OpenLDAP of NS8) by the presence of
 * pwdAccountLockedTime, as ns8-core does (agent/ldapclient/rfc2307.py). An RFC2307 entry without the
 * attribute counts as not locked: it is also what a bind account that cannot read it sees.
 */
function domainDirectoryLocked(array $entry, bool $ad): ?bool
{
    if ($ad) {
        $control = domainDirectoryValue($entry, 'userAccountControl');
        return $control !== null && ctype_digit($control) ? ((int) $control & 2) === 2 : null;
    }
    return domainDirectoryValues($entry, 'pwdAccountLockedTime') !== [];
}

class LdapDomainDirectory implements UserDirectory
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
        // A password ldap_bind() refuses to send (NUL byte: ValueError) is a wrong password, as for an
        // unknown user: the answer must not tell whether the user exists.
        try {
            $bound = @ldap_bind($userConnection, $user['dn'], $password);
        } catch (\Throwable $e) {
            return false;
        }
        if (!$bound) {
            return ldap_errno($userConnection) === DOMAIN_DIRECTORY_INVALID_CREDENTIALS ? false : null;
        }
        return ['uid' => $user['user'], 'display_name' => $user['display_name']];
    }

    public function users(array $usernames): ?array
    {
        $connection = $this->serviceConnection();
        return $connection === null ? null : $this->usersByName($connection, array_values(array_filter($usernames, fn($name) => is_string($name) && $name !== '')));
    }

    public function search(string $text, int $limit): ?array
    {
        $connection = $this->serviceConnection();
        if ($connection === null) {
            return null;
        }
        $text = domainDirectoryEscape($text);
        $match = $text === '' ? '' : '(|(' . $this->nameAttribute() . '=*' . $text . '*)(displayName=*' . $text . '*)(cn=*' . $text . '*))';
        $entries = $this->query($connection, '(&' . $this->userFilter() . $match . ')', $this->userAttributes(), $limit);
        if ($entries === null) {
            return null;
        }
        return array_values(array_filter(array_map(fn($entry) => $this->user($entry), $entries)));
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
        if ($connection === null) {
            return null;
        }
        try {
            $bound = @ldap_bind($connection, $this->bindDn, $this->bindPassword);
        } catch (\Throwable $e) {
            $bound = false;
        }
        return $bound ? $connection : null;
    }

    // The attributes read for a user. pwdAccountLockedTime is operational (ppolicy): it is returned only
    // when requested by name, and it is simply absent when the bind account cannot read it.
    private function userAttributes(): array
    {
        return [$this->nameAttribute(), 'displayName', 'cn', $this->isAd() ? 'userAccountControl' : 'pwdAccountLockedTime'];
    }

    // $complete: a result cut by a size limit is an error, so that a missing user is really missing.
    private function query($connection, string $filter, array $attributes, int $limit = 0, bool $complete = false): ?array
    {
        $result = @ldap_search($connection, $this->baseDn, $filter, $attributes, 0, $limit);
        $accepted = $complete ? [0] : [0, DOMAIN_DIRECTORY_SIZE_LIMIT_EXCEEDED];
        if ($result === false || !in_array(ldap_errno($connection), $accepted, true)) {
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
        return [
            'user' => $name,
            'display_name' => domainDirectoryValue($entry, 'displayName') ?? domainDirectoryValue($entry, 'cn'),
            'locked' => domainDirectoryLocked($entry, $this->isAd()),
        ];
    }

    private function findUser($connection, string $username): array|false|null
    {
        $entries = $this->query($connection, '(&' . $this->userFilter() . '(' . $this->nameAttribute() . '=' . domainDirectoryEscape($username) . '))', $this->userAttributes());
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
            $entries = $this->query($connection, '(&' . $this->userFilter() . domainDirectoryAny($this->nameAttribute(), $chunk) . ')', $this->userAttributes(), 0, true);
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
}

function domainDirectoryDefault(): ?UserDirectory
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
