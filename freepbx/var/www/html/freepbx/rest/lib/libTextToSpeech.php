<?php

#
# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
#

# Monthly limits and usage of the CTI text to speech, stored by nethcti-middleware
# in the ai_limits and ai_usage tables of nethcti3 (it creates them at startup).

const TEXT_TO_SPEECH_FEATURE = 'text_to_speech';
const TEXT_TO_SPEECH_LIMIT_MIN = 1;
const TEXT_TO_SPEECH_LIMIT_MAX = 100000000;

function textToSpeechDatabase()
{
    return new \PDO(
        'mysql:host=' . getenv('NETHCTI_DB_HOST') . ';port=' . getenv('NETHCTI_DB_PORT') . ';dbname=nethcti3;charset=utf8mb4',
        getenv('NETHCTI_DB_USER'),
        getenv('NETHCTI_DB_PASSWORD'),
        array(\PDO::ATTR_ERRMODE => \PDO::ERRMODE_EXCEPTION)
    );
}

# True when the tables of nethcti-middleware do not exist yet (SQLSTATE 42S02).
function textToSpeechTableMissing(\Throwable $error): bool
{
    if (!$error instanceof \PDOException) {
        return false;
    }

    return (is_array($error->errorInfo) && ($error->errorInfo[0] ?? null) === '42S02') || (string) $error->getCode() === '42S02';
}

function textToSpeechLimit($value): ?int
{
    return $value === null || $value === false ? null : (int) $value;
}

# Returns ['limits' => [...], 'usage' => ['month' => 'YYYY-MM', 'characters' => int]];
# no limits and no usage when the tables do not exist yet.
function textToSpeechLimits($db): array
{
    # The month of the database, as the middleware counts it
    $month = (string) $db->query("SELECT DATE_FORMAT(NOW(), '%Y-%m')")->fetchColumn();
    if (preg_match('/^[0-9]{4}-[0-9]{2}$/D', $month) !== 1) {
        $month = date('Y-m');
    }
    $limits = ['monthly_characters' => null, 'user_monthly_characters' => null];
    $characters = 0;
    try {
        $statement = $db->prepare('SELECT monthly_limit, user_monthly_limit FROM ai_limits WHERE feature = ?');
        $statement->execute([TEXT_TO_SPEECH_FEATURE]);
        $row = $statement->fetch(\PDO::FETCH_ASSOC);
        if (is_array($row)) {
            $limits = [
                'monthly_characters' => textToSpeechLimit($row['monthly_limit'] ?? null),
                'user_monthly_characters' => textToSpeechLimit($row['user_monthly_limit'] ?? null),
            ];
        }
        $statement = $db->prepare("SELECT amount FROM ai_usage WHERE feature = ? AND month = ? AND username = ''");
        $statement->execute([TEXT_TO_SPEECH_FEATURE, $month]);
        $characters = (int) $statement->fetchColumn();
    } catch (\PDOException $error) {
        if (!textToSpeechTableMissing($error)) {
            throw $error;
        }
    }

    return ['limits' => $limits, 'usage' => ['month' => $month, 'characters' => $characters]];
}

# Stores the limits (null: no limit); false when the tables do not exist yet.
function textToSpeechSetLimits($db, ?int $monthly, ?int $userMonthly): bool
{
    try {
        $db->prepare('INSERT INTO ai_limits (feature, monthly_limit, user_monthly_limit) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE monthly_limit = VALUES(monthly_limit), user_monthly_limit = VALUES(user_monthly_limit)')
            ->execute([TEXT_TO_SPEECH_FEATURE, $monthly, $userMonthly]);
    } catch (\PDOException $error) {
        if (textToSpeechTableMissing($error)) {
            return false;
        }
        throw $error;
    }

    return true;
}
