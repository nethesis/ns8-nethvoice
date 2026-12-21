<?php
// SPDX-License-Identifier: GPL-3.0-or-later
namespace NethVoice\Agents;
require_once __DIR__.'/Monitoring.php';

/** Privileged maintenance is separate from the runtime monitoring writer. */
final class Retention
{
    /** Explicit maintenance cleanup, separate from the insert-only runtime. */
    public static function purgeRunContent(\PDO $db, string $runId): int
    {
        if (!preg_match('/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/D',$runId)) throw new \InvalidArgumentException('invalid_identifier');
        $q=$db->prepare('DELETE FROM asteriskcdrdb.voice_agent_transcripts WHERE run_id=?');
        $q->execute([$runId]);
        return $q->rowCount();
    }
    public static function installed(\PDO $db): bool
    {
        return (bool)$db->query("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='asteriskcdrdb' AND table_name='voice_agent_runs'")->fetchColumn();
    }
    /** Bound completed history while preserving unresolved user deliveries for manual retry. */
    private static function cleanMessages(\PDO $db): bool
    {
        $bodies=$db->exec("UPDATE asteriskcdrdb.voice_agent_messages SET body=NULL WHERE state='delivered'
            AND body IS NOT NULL AND created_at<UTC_TIMESTAMP()-INTERVAL 30 DAY LIMIT 1000");
        $days=Monitoring::retentionDays();
        $q=$db->prepare("SELECT id FROM asteriskcdrdb.voice_agent_messages
            WHERE created_at<DATE_SUB(UTC_TIMESTAMP(),INTERVAL ? DAY)
            AND (state='delivered' OR (state='failed' AND kind IN ('invitation','instructions','chat_turn')))
            ORDER BY sequence LIMIT 1000 FOR UPDATE");
        $q->execute([$days]);
        $ids=$q->fetchAll(\PDO::FETCH_COLUMN);
        if ($ids) {
            $marks=implode(',',array_fill(0,count($ids),'?'));
            $db->prepare("DELETE FROM asteriskcdrdb.voice_agent_message_attempts WHERE message_id IN ($marks)")->execute($ids);
            $db->prepare("DELETE FROM asteriskcdrdb.voice_agent_messages WHERE id IN ($marks)")->execute($ids);
        }
        $q=$db->prepare("DELETE FROM asteriskcdrdb.voice_agent_conversations
            WHERE active_until<UTC_TIMESTAMP() AND created_at<DATE_SUB(UTC_TIMESTAMP(),INTERVAL ? DAY)
            AND NOT EXISTS (SELECT 1 FROM asteriskcdrdb.voice_agent_messages m
                WHERE m.conversation_id=asteriskcdrdb.voice_agent_conversations.id) LIMIT 1000");
        $q->execute([$days]);
        $conversations=$q->rowCount();
        $q=$db->prepare("DELETE FROM asteriskcdrdb.voice_agent_message_sessions
            WHERE started_at<DATE_SUB(UTC_TIMESTAMP(),INTERVAL ? DAY)
            AND NOT EXISTS (SELECT 1 FROM asteriskcdrdb.voice_agent_conversations c
                WHERE c.caller_session=asteriskcdrdb.voice_agent_message_sessions.id)
            AND NOT EXISTS (SELECT 1 FROM asteriskcdrdb.voice_agent_conversations c
                WHERE c.recipient_session=asteriskcdrdb.voice_agent_message_sessions.id) LIMIT 1000");
        $q->execute([$days]);
        return max($bodies,count($ids),$conversations,$q->rowCount())===1000;
    }

    public static function clean(\PDO $db, int $budgetSeconds = 30): int
    {
        $db->exec("SET time_zone='+00:00'");
        foreach (glob('/var/run/nethvoice/agent-audio/*.wav')?:[] as $file) {
            if (preg_match('/^[a-f0-9]{32}\.wav$/D',basename($file)) && is_file($file)
                && filemtime($file)<time()-600) @unlink($file);
        }
        $deadline=microtime(true)+max(1,$budgetSeconds);
        $removed=0;
        do {
            $db->beginTransaction();
            try {
                $transcripts=$db->exec('DELETE FROM asteriskcdrdb.voice_agent_transcripts WHERE expires_at<=NOW() LIMIT 1000');
                $moreMessages=self::cleanMessages($db);

                // The effective metadata policy also expires orphaned running rows.
                $q=$db->prepare('SELECT run_id FROM asteriskcdrdb.voice_agent_runs WHERE started_at<=DATE_SUB(UTC_TIMESTAMP(),INTERVAL ? DAY) ORDER BY started_at LIMIT 1000 FOR UPDATE');
                $q->execute([Monitoring::retentionDays()]);
                $ids=$q->fetchAll(\PDO::FETCH_COLUMN);
                if ($ids) {
                    $marks=implode(',',array_fill(0,count($ids),'?'));
                    foreach (['voice_agent_transcripts','voice_agent_pending_calls','voice_agent_run_events','voice_agent_runs'] as $table) {
                        $q=$db->prepare('DELETE FROM asteriskcdrdb.'.$table.' WHERE run_id IN ('.$marks.')');
                        $q->execute($ids);
                    }
                }
                $q=$db->prepare('DELETE FROM asteriskcdrdb.voice_agent_metric_hours WHERE hour_start<DATE_SUB(UTC_TIMESTAMP(),INTERVAL ? DAY) LIMIT 1000');
                $q->execute([Monitoring::retentionDays()]);
                $metrics=$q->rowCount();
                $db->commit();
                $removed+=count($ids);
            } catch (\Throwable $error) { $db->rollBack(); throw $error; }
        } while (($transcripts===1000 || $moreMessages || $metrics===1000 || count($ids)===1000) && microtime(true)<$deadline);
        return $removed;
    }
}
