<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

const FREEPBX_ACCOUNT_PREFIX = 'pbx-';
const FREEPBX_ACCOUNT_SECTIONS = '*';
const FREEPBX_ACCOUNT_MAX_LENGTH = 190;
const FREEPBX_ACCOUNT_PASSWORD_PATTERN = '/^![0-9a-f]{38}$/D';

function freepbxAccountName(string $owner): string
{
    return FREEPBX_ACCOUNT_PREFIX . strtolower($owner);
}

function freepbxAccountNameLike(string $username): bool
{
    return str_starts_with(strtolower($username), FREEPBX_ACCOUNT_PREFIX);
}

function freepbxAccountPassword(): string
{
    return '!' . bin2hex(random_bytes(19));
}

function freepbxAccountPasswordUnusable(string $hash): bool
{
    return preg_match(FREEPBX_ACCOUNT_PASSWORD_PATTERN, $hash) === 1;
}

function freepbxAccountOwner($dbh, string $username): ?string
{
    if (!freepbxAccountNameLike($username)) {
        return null;
    }
    $stmt = $dbh->prepare('SELECT owner FROM rest_freepbx_accounts WHERE username = ?');
    $stmt->execute([$username]);
    $owner = $stmt->fetchColumn();

    return is_string($owner) ? $owner : null;
}

function freepbxAccountManaged($dbh, string $username): bool
{
    if (!freepbxAccountNameLike($username)) {
        return false;
    }
    try {
        return freepbxAccountOwner($dbh, $username) !== null;
    } catch (\Throwable $e) {
        error_log('[ERROR][FREEPBX-ACCOUNTS] cannot check the account ' . $username . ': ' . $e->getMessage());
        return true;
    }
}

final class FreepbxAccounts
{
    private $endSessions;
    private $clock;

    public function __construct(private $dbh, ?callable $endSessions = null, ?callable $clock = null)
    {
        $this->endSessions = $endSessions ?? fn(string $owner) => freepbxSessionEndAll($owner);
        $this->clock = $clock ?? 'time';
    }

    public function all(): array
    {
        $accounts = [];
        foreach ($this->query('SELECT username, owner FROM rest_freepbx_accounts') as $row) {
            $accounts[(string) $row['username']] = (string) $row['owner'];
        }
        return $accounts;
    }

    public function ensure(string $owner): ?string
    {
        $name = freepbxAccountName($owner);
        if ($owner === '' || strlen($name) > FREEPBX_ACCOUNT_MAX_LENGTH) {
            $this->log('ERROR', 'no FreePBX account for ' . $owner . ': the name is too long');
            return null;
        }
        $managed = $this->query('SELECT username, owner FROM rest_freepbx_accounts WHERE username = ?', [$name])[0] ?? null;
        $row = $this->query('SELECT password_sha1, sections FROM ampusers WHERE username = ?', [$name])[0] ?? null;
        if ($managed === null) {
            if ($row !== null) {
                $this->log('ERROR', 'no FreePBX account for ' . $owner . ': a local account named ' . $name . ' exists');
                return null;
            }
            foreach ($this->query('SELECT username FROM rest_freepbx_accounts WHERE owner = ?', [$owner]) as $stale) {
                $this->drop((string) $stale['username']);
            }
            try {
                $this->execute('INSERT INTO rest_freepbx_accounts (username, owner, created_at) VALUES (?, ?, ?)', [$name, $owner, gmdate('Y-m-d H:i:s', ($this->clock)())]);
            } catch (\PDOException $e) {
                $current = $this->query('SELECT owner FROM rest_freepbx_accounts WHERE username = ?', [$name])[0]['owner'] ?? null;
                return is_string($current) && strcasecmp($current, $owner) === 0 ? $name : null;
            }
            try {
                $this->execute('INSERT INTO ampusers (username, password_sha1, sections) VALUES (?, ?, ?)', [$name, freepbxAccountPassword(), FREEPBX_ACCOUNT_SECTIONS]);
            } catch (\PDOException $e) {
                $this->execute('DELETE FROM rest_freepbx_accounts WHERE username = ?', [$name]);
                $this->log('ERROR', 'no FreePBX account for ' . $owner . ': ' . $name . ' cannot be created');
                return null;
            }
            $this->log('NOTICE', 'created the FreePBX account ' . $name . ' of ' . $owner);
            return $name;
        }
        if (strcasecmp((string) $managed['owner'], $owner) !== 0) {
            $this->log('ERROR', 'no FreePBX account for ' . $owner . ': ' . $name . ' belongs to ' . $managed['owner']);
            return null;
        }
        if ($row === null) {
            $this->execute('INSERT INTO ampusers (username, password_sha1, sections) VALUES (?, ?, ?)', [$name, freepbxAccountPassword(), FREEPBX_ACCOUNT_SECTIONS]);
            $this->log('WARNING', 'the FreePBX account ' . $name . ' of ' . $owner . ' was missing: created again');
        } elseif (!freepbxAccountPasswordUnusable((string) $row['password_sha1']) || (string) $row['sections'] !== FREEPBX_ACCOUNT_SECTIONS) {
            $this->execute('UPDATE ampusers SET password_sha1 = ?, sections = ? WHERE username = ?', [freepbxAccountPassword(), FREEPBX_ACCOUNT_SECTIONS, $name]);
            $this->log('WARNING', 'the password or the sections of the FreePBX account ' . $name . ' of ' . $owner . ' were changed: restored');
        }
        return (string) $managed['username'];
    }

    public function remove(string $owner): bool
    {
        $accounts = $this->query('SELECT username FROM rest_freepbx_accounts WHERE owner = ?', [$owner]);
        foreach ($accounts as $account) {
            $this->drop((string) $account['username']);
        }
        if ($accounts === []) {
            return false;
        }
        try {
            ($this->endSessions)($owner);
        } catch (\Throwable $e) {
            $this->log('ERROR', 'cannot delete the FreePBX sessions of ' . $owner . ': ' . $e->getMessage());
        }
        return true;
    }

    public function reconcile(array $owners): void
    {
        $keep = [];
        foreach ($owners as $owner) {
            $keep[strtolower($owner)] = $owner;
        }
        foreach ($this->all() as $name => $owner) {
            if (!isset($keep[strtolower($owner)]) || $name !== freepbxAccountName($owner)) {
                $this->remove($owner);
            }
        }
        foreach ($keep as $owner) {
            $this->ensure($owner);
        }
    }

    private function drop(string $name): void
    {
        $this->execute('DELETE FROM ampusers WHERE username = ?', [$name]);
        $this->execute('DELETE FROM rest_freepbx_accounts WHERE username = ?', [$name]);
        $this->log('NOTICE', 'removed the FreePBX account ' . $name);
    }

    private function log(string $level, string $message): void
    {
        error_log('[' . $level . '][FREEPBX-ACCOUNTS] ' . $message);
    }

    private function query(string $sql, array $parameters = []): array
    {
        $stmt = $this->dbh->prepare($sql);
        $stmt->execute($parameters);
        return $stmt->fetchAll(\PDO::FETCH_ASSOC);
    }

    private function execute(string $sql, array $parameters): void
    {
        $this->dbh->prepare($sql)->execute($parameters);
    }
}
