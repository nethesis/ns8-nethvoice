<?php
// SPDX-License-Identifier: GPL-3.0-or-later
namespace NethVoice\Agents;

/** Projection only: VisualPlan never owns or creates agent configuration. */
final class VisualPlan
{
    public static function widget(array $agent, array $labels = [], int $x = 0, int $y = 0, bool $previewEnabled = true): array
    {
        $id=$agent['agent_id'];
        if (!preg_match('/^[a-z][a-z0-9_-]{0,47}$/D',$id)) throw new \RuntimeException('invalid_agent_reference',422);
        $fallback=($agent['agent_type']??null)==='cleverai'?$agent['draft']['fallback_destination_id']:($agent['published']['fallback_destination_id']??null);
        $entities=[['text'=>$agent['name'],'id'=>'satellite-agent-destination%'.$id,'type'=>'input']];
        if ($previewEnabled) {
            $entities[]=['text'=>$labels['base_agent_fallback_string']??'Fallback','id'=>'agent_fallback%'.$id,'type'=>'output','destination'=>self::nativeFallback($fallback??'hangup')];
            $entities[]=['text'=>$labels['base_details_string']??'Configure','id'=>$id,'type'=>'text','destination'=>'','cssClass'=>'link'];
        }
        return ['type'=>'Base','id'=>'satellite-agent-destination%'.$id,'name'=>$labels['base_agent_string']??'Agent',
            'x'=>$x,'y'=>$y,'radius'=>20,'bgColor'=>'#7c3aed',
            'userData'=>['agent_id'=>$id,'system_managed'=>true,'routable'=>$previewEnabled && (bool)$agent['routable'],'kind'=>$agent['kind'],'revision'=>$agent['revision']??1],
            'entities'=>$entities];
    }
    public static function nativeFallback(string $id): string
    {
        if ($id==='hangup') return 'app-blackhole,hangup,1';
        if (preg_match('/^extension:([0-9]{1,20})$/D',$id,$m)) return 'from-did-direct,'.$m[1].',1';
        return str_starts_with($id,'native:')?substr($id,7):'app-blackhole,hangup,1';
    }

    private static function isAgentDestination(?string $destination): bool
    {
        return preg_match('/^voice-agent-[a-z][a-z0-9_-]{0,47},s,1$/D',$destination??'')===1;
    }

    private static function previewDisabled(): never
    {
        throw new \RuntimeException('agent_preview_disabled',409);
    }

    public static function cqrOptionPositions(array $entities, array $savedEntries = []): array
    {
        $positions=array_keys($savedEntries);
        $next=$positions?max($positions)+1:1;
        $options=[];
        foreach ($entities as $index=>$entity) {
            if ($index>3 && !is_numeric($entity['id']??'')) {
                $options[$index]=$positions[count($options)]??$next++;
            }
        }
        return $options;
    }

    /** Read the same native fields that create.php will update. Client destination hints are ignored. */
    private static function savedOutputs(array $widget): array
    {
        $type=explode('%',$widget['id'],2)[0];
        $data=$widget['userData']??[];
        $entities=$widget['entities']??[];
        $id=$data['id']??'';
        $extension=$data['extension']??'';
        if (in_array($type,['app-announcement','ivr','cqr','timeconditions'],true) && $id!=='' &&
            (!is_scalar($id) || !ctype_digit((string)$id))) self::previewDisabled();
        $fields=[];
        $entries=[];
        switch ($type) {
            case 'incoming':
                $number=explode('(',$entities[0]['text']??'',2)[0];
                [$did,$callerId]=array_pad(explode('/',$number,2),2,'');
                $fields=[0=>core_did_get(trim($did),trim($callerId))['destination']??null];
                break;
            case 'ext-group':
                $fields=[5=>ringgroups_get($extension)['postdest']??null];
                break;
            case 'ext-queues':
                $fields=[8=>queues_get($extension)['goto']??null];
                break;
            case 'app-announcement':
                $fields=[2=>$id!==''?(announcement_get($id)['post_dest']??null):null];
                break;
            case 'ivr':
                $settings=$id!==''?ivr_get_details($id):[];
                $fields=[2=>$settings['invalid_destination']??null,3=>$settings['timeout_destination']??null];
                if ($id!=='') {
                    $rows=ivr_get_entries($id);
                    if (!is_array($rows)) self::previewDisabled();
                    foreach ($rows as $entry) $entries[$entry['selection']]=$entry;
                }
                break;
            case 'cqr':
                if (empty($id)) {
                    $rows=nethcqr_get_details();
                    if (!is_array($rows)) self::previewDisabled();
                    foreach ($rows as $row) {
                        if (($row['name']??null)===($data['name']??null)) {
                            $id=$row['id_cqr']??'';
                            break;
                        }
                    }
                }
                if ($id!=='' && (!is_scalar($id) || !ctype_digit((string)$id))) self::previewDisabled();
                $settings=$id!==''?nethcqr_get_details($id):[];
                if (!is_array($settings)) self::previewDisabled();
                $fields=[2=>$settings[0]['default_destination']??null];
                $entries=$id!==''?nethcqr_get_entries($id):[];
                if (!is_array($entries)) self::previewDisabled();
                break;
            case 'timeconditions':
                $settings=$id!==''?timeconditions_get($id):[];
                $fields=[2=>$settings['truegoto']??null,3=>$settings['falsegoto']??null];
                break;
            case 'app-daynight':
                $code=$data['code']??'';
                if (!is_scalar($code) || !ctype_digit((string)$code)) self::previewDisabled();
                $settings=daynight_get_obj($code);
                if (!is_array($settings)) self::previewDisabled();
                $fields=[1=>$settings['day']??null,2=>$settings['night']??null];
                break;
        }
        $usedDigits=[];
        if ($type==='ivr') {
            foreach (array_slice($entities,4,null,true) as $index=>$entity) {
                $key=$entity['text']??'';
                $fields[$index]=$entries[$key]['dest']??null;
                // Duplicates cannot stand for two independent native selections.
                if (self::isAgentDestination($fields[$index]) && isset($usedDigits[$key])) self::previewDisabled();
                $usedDigits[$key]=true;
                if (isset($entries[$key])) $entries[$key]['seen']=true;
            }
        } elseif ($type==='cqr') {
            foreach (self::cqrOptionPositions($entities,$entries) as $index=>$position) {
                $entry=$entries[$position]??[];
                $fields[$index]=$entry['destination']??null;
                if (self::isAgentDestination($fields[$index]) && ($entry['condition']??null)!==($entities[$index]['text']??null)) self::previewDisabled();
                if (isset($entries[$position])) $entries[$position]['seen']=true;
            }
        }
        foreach ($entries as $entry) {
            if (empty($entry['seen']) && self::isAgentDestination($entry['dest']??$entry['destination']??null)) self::previewDisabled();
        }
        $outputs=[];
        foreach ($fields as $index=>$destination) {
            $entityId=$entities[$index]['id']??null;
            if ($entityId!==null) {
                $port='output_'.$entityId;
                if (array_key_exists($port,$outputs) && (self::isAgentDestination($destination) || self::isAgentDestination($outputs[$port]))) self::previewDisabled();
                $outputs[$port]=$destination;
            } elseif (self::isAgentDestination($destination)) self::previewDisabled();
        }
        return $outputs;
    }

    /** Keep disabled Agents in their original native output slots, including omitted edges. */
    public static function validatePreviewOff(array $widgets, array $connections): void
    {
        $nodes=[];
        $agents=[];
        foreach ($widgets as $widget) {
            $id=$widget['id']??'';
            if (isset($nodes[$id])) self::previewDisabled();
            $nodes[$id]=$widget;
            if (str_starts_with($id,'satellite-agent-destination%')) {
                if (!preg_match('/^satellite-agent-destination%([a-z][a-z0-9_-]{0,47})$/D',$id,$match) ||
                    ($widget['userData']['agent_id']??null)!==$match[1]) self::previewDisabled();
                $agents[$id]='voice-agent-'.$match[1].',s,1';
            }
        }
        $posted=[];
        $usedAgents=[];
        foreach ($connections as $edge) {
            $source=$edge['source']['node']??'';
            $port=$edge['source']['port']??'';
            $target=$edge['target']['node']??'';
            if (str_starts_with($source,'satellite-agent-destination%') || str_starts_with(ltrim($target),'voice-agent-')) self::previewDisabled();
            $destination=null;
            if (str_starts_with($target,'satellite-agent-destination%')) {
                if (!isset($agents[$target],$nodes[$source]) || ($edge['target']['port']??null)!=='input_'.$target) self::previewDisabled();
                $destination=$agents[$target];
                $usedAgents[$target]=true;
            }
            if (array_key_exists($port,$posted[$source]??[]) && ($destination!==null || $posted[$source][$port]!==null)) self::previewDisabled();
            $posted[$source][$port]=$destination;
        }
        if (count($usedAgents)!==count($agents)) self::previewDisabled();
        foreach ($nodes as $id=>$widget) {
            $outputs=self::savedOutputs($widget);
            foreach ($outputs as $port=>$saved) {
                $requested=$posted[$id][$port]??null;
                if (($requested!==null || self::isAgentDestination($saved)) && $requested!==$saved) self::previewDisabled();
            }
            foreach ($posted[$id]??[] as $port=>$requested) {
                if ($requested!==null && !array_key_exists($port,$outputs)) self::previewDisabled();
            }
        }
    }
    public static function resolve(array $widget, callable $get): string
    {
        if (!preg_match('/^satellite-agent-destination%([a-z][a-z0-9_-]{0,47})$/D',$widget['id']??'',$match) ||
            ($widget['userData']['agent_id']??null)!==$match[1]) throw new \RuntimeException('invalid_agent_reference',422);
        $agent=$get($match[1]);
        if (!$agent['routable']) throw new \RuntimeException('agent_not_ready',409);
        return 'voice-agent-'.$agent['agent_id'].',s,1';
    }
    public static function validateGraph(array $widgets, array $connections, callable $get): void
    {
        $agents=[];$nodes=[];$outgoing=[];
        foreach ($widgets as $widget) { if (isset($nodes[$widget['id']])) throw new \RuntimeException('invalid_agent_reference',422); $nodes[$widget['id']]=true; }
        foreach ($widgets as $widget) {
            if (!str_starts_with($widget['id']??'', 'satellite-agent-destination%')) continue;
            if (isset($agents[$widget['id']])) throw new \RuntimeException('invalid_agent_reference',422);
            self::resolve($widget,$get);
            $agents[$widget['id']]=true;
        }
        foreach ($connections as $connection) {
            $source=$connection['source']['node']??'';
            $target=$connection['target']['node']??'';
            if (str_starts_with($source,'satellite-agent-destination%')) {
                $suffix=substr($source,strlen('satellite-agent-destination%'));
                if (!isset($agents[$source]) || !isset($nodes[$target]) || isset($outgoing[$source]) || ($connection['source']['port']??'')!=='output_agent_fallback%'.$suffix) throw new \RuntimeException('invalid_agent_reference',422);
                $outgoing[$source]=$target;
            }
            if (str_starts_with($target,'satellite-agent-destination%') && (!isset($agents[$target]) || ($connection['target']['port']??'')!=='input_'.$target)) throw new \RuntimeException('invalid_agent_reference',422);

        }
        // Reject fallback paths that return to an Agent through any VisualPlan block.
        $adj=[];foreach ($connections as $edge) $adj[$edge['source']['node']][]=$edge['target']['node'];
        foreach ($agents as $origin=>$_) {
            $queue=$adj[$origin]??[];$seen=[];
            while ($queue) {
                $node=array_pop($queue);
                if ($node===$origin) throw new \RuntimeException('fallback_cycle',422);
                if (isset($seen[$node])) continue;
                $seen[$node]=true;foreach ($adj[$node]??[] as $next) $queue[]=$next;
            }
        }
    }
}
