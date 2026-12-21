<?php
// SPDX-License-Identifier: GPL-3.0-or-later
namespace NethVoice\Agents;
require_once __DIR__.'/Preview.php';

final class Messaging
{
    private const FLAGS=['chat_enabled','internal_enabled','voicemail_enabled','callback_enabled'];
    private const STATES=['pending','delivering','delivered','retry_scheduled','uncertain','failed'];

    public function __construct(private \PDO $db) {}

    private function query(string $sql, array $parameters=[]): \PDOStatement
    {
        $statement=$this->db->prepare($sql);
        $statement->execute($parameters);
        return $statement;
    }

    public function settings(string $id): array
    {
        $row=$this->query('SELECT revision,chat_enabled,chat_model,context_messages,context_hours,internal_enabled,
            voicemail_enabled,callback_enabled,callback_start,callback_end FROM asterisk.voice_agent_messaging_settings WHERE agent_id=?',[$id])
            ->fetch(\PDO::FETCH_ASSOC);
        $row=$row?:['revision'=>0,'chat_model'=>null,'context_messages'=>30,'context_hours'=>24,'callback_start'=>'09:00','callback_end'=>'18:00'];
        foreach (self::FLAGS as $flag) $row[$flag]=!empty($row[$flag]);
        foreach (['revision','context_messages','context_hours'] as $field) $row[$field]=(int)$row[$field];
        return $row+['chat_username'=>'voice-agent.'.$id,
            'audio_configured'=>Preview::value('VOICE_AGENT_AUDIO_CONFIGURED')==='true'];
    }

    public function save(string $id, array $input, int $revision, array $agent): array
    {
        $fields=array_merge(self::FLAGS,['chat_model','context_messages','context_hours','callback_start','callback_end']);
        if (array_diff($fields,array_keys($input)) || array_diff(array_keys($input),$fields)) {
            throw new \RuntimeException('invalid_messaging_settings',422);
        }
        foreach (self::FLAGS as $flag) {
            if (!is_bool($input[$flag])) throw new \RuntimeException('invalid_messaging_settings',422);
        }
        $start=$input['callback_start'];
        $end=$input['callback_end'];
        foreach ([$start,$end] as $time) {
            if (!is_string($time) || !preg_match('/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/D',$time)) {
                throw new \RuntimeException('invalid_messaging_settings',422);
            }
        }
        if ($start >= $end) throw new \RuntimeException('invalid_messaging_settings',422);
        $model=$input['chat_model'];
        if (($model!==null && (!is_string($model) || !preg_match('~^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$~D',$model)))
            || !is_int($input['context_messages']) || $input['context_messages']<1 || $input['context_messages']>100
            || !is_int($input['context_hours']) || $input['context_hours']<1 || $input['context_hours']>168) {
            throw new \RuntimeException('invalid_messaging_settings',422);
        }
        if ($agent['agent_type']==='cleverai') throw new \RuntimeException('invalid_agent_type',422);
        if ($input['chat_enabled']) {
            $published=$agent['published']??null;
            if (!$published || !$agent['enabled']) throw new \RuntimeException('agent_unavailable',422);
            $modelId=$model??($published['chat_model']??null);
            if (!$modelId && !in_array($published['conversation']['model'],['gpt-live-1','gpt-live-1.1'],true)) {
                throw new \RuntimeException('consultation_chat_model_required',422);
            }
            if ($modelId && !ProviderCatalog::supportsChatModel($published['provider'],$modelId)) {
                throw new \RuntimeException('consultation_chat_model_unsupported',422);
            }
        }
        if ($revision===0) {
            $result=$this->query('INSERT IGNORE INTO asterisk.voice_agent_messaging_settings
                (agent_id,chat_enabled,chat_model,context_messages,context_hours,internal_enabled,voicemail_enabled,
                 callback_enabled,callback_start,callback_end,chat_since) VALUES (?,?,?,?,?,?,?,?,?,?,IF(?,UTC_TIMESTAMP(6),NULL))',
                [$id,(int)$input['chat_enabled'],$model,$input['context_messages'],$input['context_hours'],
                 (int)$input['internal_enabled'],(int)$input['voicemail_enabled'],(int)$input['callback_enabled'],$start,$end,
                 (int)$input['chat_enabled']]);
        } else {
            $result=$this->query('UPDATE asterisk.voice_agent_messaging_settings SET
                chat_since=CASE WHEN ?=0 THEN NULL WHEN chat_enabled=0 THEN UTC_TIMESTAMP(6) ELSE chat_since END,
                chat_enabled=?,chat_model=?,context_messages=?,context_hours=?,internal_enabled=?,voicemail_enabled=?,
                callback_enabled=?,callback_start=?,callback_end=?,revision=revision+1 WHERE agent_id=? AND revision=?',
                [(int)$input['chat_enabled'],(int)$input['chat_enabled'],$model,$input['context_messages'],
                 $input['context_hours'],(int)$input['internal_enabled'],(int)$input['voicemail_enabled'],
                 (int)$input['callback_enabled'],$start,$end,$id,$revision]);
        }
        if ($result->rowCount()!==1) throw new \RuntimeException('revision_conflict',409);
        return $this->settings($id);
    }

    public function messages(?string $state, int $page): array
    {
        if ($state!==null && !in_array($state,self::STATES,true)) throw new \RuntimeException('invalid_filter',422);
        $where=$state===null?'':' WHERE m.state=?';
        $parameters=$state===null?[]:[$state];
        $offset=($page-1)*25;
        $rows=$this->query("SELECT m.id,m.revision,m.kind,m.state,
            COALESCE(m.channel,(SELECT t.channel FROM asteriskcdrdb.voice_agent_message_attempts t
                WHERE t.message_id=m.id AND t.attempt=m.attempts)) AS channel,m.attempts,m.created_at,
            IF(m.state IN ('pending','retry_scheduled','uncertain'),m.next_at,NULL) AS next_at,
            m.error_code,c.agent_id,c.assistant_id FROM asteriskcdrdb.voice_agent_messages m
            JOIN asteriskcdrdb.voice_agent_conversations c ON c.id=m.conversation_id
            $where ORDER BY m.sequence DESC LIMIT 26 OFFSET $offset",$parameters)->fetchAll(\PDO::FETCH_ASSOC);
        return ['items'=>array_slice($rows,0,25),'has_more'=>count($rows)>25];
    }

    public function attempts(string $id): array
    {
        self::validateId($id);
        return ['items'=>$this->query('SELECT attempt,channel,started_at,finished_at,outcome,error_code
            FROM asteriskcdrdb.voice_agent_message_attempts WHERE message_id=? ORDER BY attempt',[$id])->fetchAll(\PDO::FETCH_ASSOC)];
    }

    public function retry(string $id,int $revision): array
    {
        self::validateId($id);
        // An uncertain outcome stays on its original channel for reconciliation.
        $result=$this->query("UPDATE asteriskcdrdb.voice_agent_messages SET
            state=IF(error_code='delivery_unverified','uncertain','pending'),next_at=UTC_TIMESTAMP(6),
            expires_at=DATE_ADD(UTC_TIMESTAMP(6),INTERVAL 48 HOUR),revision=revision+1
            WHERE id=? AND revision=? AND state='failed' AND body IS NOT NULL
              AND kind IN ('question','answer','relay','chat_turn','delivery_notice')",[$id,$revision]);
        if ($result->rowCount()!==1) throw new \RuntimeException('retry_unavailable',409);
        return ['scheduled'=>true];
    }

    private static function validateId(string $id): void
    {
        if (!preg_match('/^[0-9a-f]{32}$/D',$id)) throw new \RuntimeException('invalid_identifier',422);
    }

    public static function installPermission(\PDO $db): void
    {
        $tables=$db->query("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='asterisk'
            AND table_name IN ('rest_cti_permissions','rest_cti_macro_permissions','rest_cti_macro_permissions_permissions')")->fetchColumn();
        if ((int)$tables!==3) return;
        $db->exec("INSERT IGNORE INTO asterisk.rest_cti_permissions (name,displayname,description)
            VALUES ('agent_messaging','Agent messaging','Exchange messages with voice agents on behalf of internal users')");
        $db->exec("INSERT IGNORE INTO asterisk.rest_cti_macro_permissions_permissions (macro_permission_id,permission_id)
            SELECT m.id,p.id FROM asterisk.rest_cti_macro_permissions m
            CROSS JOIN asterisk.rest_cti_permissions p WHERE m.name='nethvoice_cti' AND p.name='agent_messaging'");
    }
}
