<?php
// SPDX-License-Identifier: GPL-3.0-or-later
namespace NethVoice\Agents;

/**
 * Routing calls to a voice agent spends the provider key, so it needs the
 * ampusers wildcard grant on every page, as saving an agent in VisualPlan.
 */
final class AgentDestinationGuard
{
    public static function userMayRoute(): bool
    {
        $user = $_SESSION['AMP_user'] ?? null;
        if (!is_object($user) || $user->getMode() !== 'database' || !$user->checkSection('*')) return false;
        // The session copy can be stale: check the current grant.
        return in_array('*', $user->getAmpUser($user->username)['sections'] ?? [], true);
    }

    /** Signed-in GUI users without the grant must not see agent destinations. */
    public static function hidden(string $sapi = PHP_SAPI): bool
    {
        return $sapi !== 'cli' && isset($_SESSION['AMP_user']) && !self::userMayRoute();
    }

    /** True when any key or value names an agent context, as in voice-agent-<id>,s,1. */
    public static function mentionsAgent($value): bool
    {
        if (is_array($value)) {
            foreach ($value as $key => $item) {
                if (self::mentionsAgent((string)$key) || self::mentionsAgent($item)) return true;
            }
            return false;
        }
        return is_string($value) && preg_match('/voice-agent-[a-z][a-z0-9_-]{0,47}(,|%|$)/i', $value) === 1;
    }

    public static function denied(array ...$inputs): bool
    {
        foreach ($inputs as $input) {
            if (self::mentionsAgent($input) && !self::userMayRoute()) return true;
        }
        return false;
    }

    /** Stop a request that would save an agent destination without the grant. */
    public static function check(array ...$inputs): void
    {
        if (!self::denied(...$inputs)) return;
        http_response_code(403);
        header('Content-Type: text/plain; charset=utf-8');
        echo "Routing calls to a voice agent needs full administrator access.\n";
        exit;
    }
}
