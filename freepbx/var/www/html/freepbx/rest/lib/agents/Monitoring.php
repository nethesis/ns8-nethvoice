<?php
// SPDX-License-Identifier: GPL-3.0-or-later
namespace NethVoice\Agents;
require_once __DIR__.'/Preview.php';

/** Read-only monitoring API. Satellite owns observations and metric projections. */
final class Monitoring
{
    private \PDO $db;
    private ?int $schemaVersion=null;
    public const PHASES=['snapshot','binding','admission','origination','webhook_wait','routing_context','provider_accept','provider_sideband','provider_answer','media_bridge','media_prepare','provider_start','provider_audio','provider_stream','greeting','response','tool','transfer','fallback','cleanup'];
    public const OUTCOMES=['running','completed','fallback','failed','interrupted','transferred','ended_by_agent'];
    public const TOOLS=['pbx.find_destinations','pbx.find_recent_callers','pbx.transfer','telephony.hangup','consultation.request_reason'];
    public function __construct(\PDO $db) { $this->db=$db; $db->exec("SET time_zone='+00:00'"); }
    public static function retentionDays(): int
    {
        $value=Preview::value('VOICE_AGENT_MONITORING_RETENTION_DAYS');
        if ($value==='') return 90;
        if (!preg_match('/^[0-9]{1,4}$/D',$value) || (int)$value<1 || (int)$value>3650) {
            error_log('voice_agent_monitoring_retention_invalid'); return 90;
        }
        return (int)$value;
    }
    private static function fail(string $code='invalid_monitoring_filter'): never { throw new \RuntimeException($code,422); }
    private static function date(string $value): \DateTimeImmutable
    {
        if (!preg_match('/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?Z$/D',$value)) self::fail();
        try { $date=new \DateTimeImmutable($value); } catch (\Exception $e) { self::fail(); }
        $errors=\DateTimeImmutable::getLastErrors();
        if ($errors && ($errors['warning_count'] || $errors['error_count'])) self::fail();
        return $date;
    }
    /** Shared typed filters; hour-aligned windows keep lists and rollups consistent. */
    public static function filters(array $query, bool $summary=false): array
    {
        $allowed=$summary?['from','to','agent_id','provider','adapter','timezone']:['from','to','agent_id','provider','adapter','outcome','error_code','tool_id','phase','query','page','page_size'];
        if (array_diff(array_keys($query),$allowed)) self::fail();
        foreach ($query as $value) if (!is_string($value) && !is_int($value)) self::fail();
        $now=new \DateTimeImmutable('now',new \DateTimeZone('UTC'));
        $earliest=$now->modify('-'.self::retentionDays().' days')->setTime((int)$now->format('H'),0);
        $from=isset($query['from'])?self::date($query['from']):$earliest;
        $to=isset($query['to'])?self::date($query['to']):$now->modify('+1 hour')->setTime((int)$now->modify('+1 hour')->format('H'),0);
        if ($to<=$earliest || $to>$now->modify('+1 day') || $from>=$to) self::fail();
        if ($from<$earliest) $from=$earliest;
        $from=$from->setTime((int)$from->format('H'),0);
        if ($to->format('i:s.u')!=='00:00.000000') $to=$to->modify('+1 hour')->setTime((int)$to->modify('+1 hour')->format('H'),0);
        $result=['from'=>$from->format('Y-m-d H:i:s'),'to'=>$to->format('Y-m-d H:i:s')];
        if (isset($query['timezone'])) {
            if (!is_string($query['timezone']) || !in_array($query['timezone'],\DateTimeZone::listIdentifiers(\DateTimeZone::ALL_WITH_BC),true)) self::fail('invalid_monitoring_timezone');
            $result['timezone']=$query['timezone'];
        }
        foreach (['query','error_code'] as $key) {
            if (!isset($query[$key]) || $query[$key]==='') continue;
            if (!is_string($query[$key]) || mb_strlen($query[$key])>($key==='query'?100:64)) self::fail();
            if ($key==='error_code' && !preg_match('/^[a-z0-9_]{1,64}$/D',$query[$key])) self::fail();
            $result[$key]=$query[$key];
        }
        foreach (['agent_id'=>null,'provider'=>['openai','grok','unknown'],'adapter'=>['realtime','live','live_ws','unknown'],'outcome'=>self::OUTCOMES] as $key=>$values) {
            if (!isset($query[$key]) || $query[$key]==='') continue;
            $list=array_values(array_unique(explode(',',(string)$query[$key])));
            if (count($list)>100) self::fail();
            foreach ($list as $item) if ($values===null?!preg_match('/^[a-z][a-z0-9_-]{0,47}$/D',$item):!in_array($item,$values,true)) self::fail();
            $result[$key]=$list;
        }
        foreach (['tool_id'=>self::TOOLS,'phase'=>self::PHASES] as $key=>$values) {
            if (!isset($query[$key]) || $query[$key]==='') continue;
            if (!in_array($query[$key],$values,true)) self::fail();
            $result[$key]=$query[$key];
        }
        $page=(string)($query['page']??'1');
        if (!preg_match('/^[1-9][0-9]{0,4}$/D',$page) || (int)$page>10000) self::fail('invalid_page');
        $result['page']=(int)$page;
        if (!$summary) {
            $pageSize=(string)($query['page_size']??'25');
            if (!in_array($pageSize,['10','25','50','100'],true)) self::fail('invalid_page_size');
            $result['page_size']=(int)$pageSize;
        }
        return $result;
    }
    private function query(string $sql,array $args=[]): \PDOStatement
    {
        $q=$this->db->prepare('SET STATEMENT max_statement_time=2 FOR '.$sql); $q->execute($args); return $q;
    }
    private static function where(array $filters,string $alias='r',bool $metrics=false,int $searchSchema=0): array
    {
        $column=$metrics?'hour_start':'started_at';
        $parts=["$alias.$column>=?","$alias.$column<?"]; $args=[$filters['from'],$filters['to']];
        foreach (['agent_id','provider','adapter','outcome'] as $key) {
            if (!isset($filters[$key])) continue;
            $values=$filters[$key]; $any=[];
            if (!$metrics && in_array($key,['provider','adapter'],true) && in_array('unknown',$values,true)) { $any[]="$alias.$key IS NULL"; $values=array_values(array_diff($values,['unknown'])); }
            if ($values) { $any[]="$alias.$key IN (".implode(',',array_fill(0,count($values),'?')).')'; array_push($args,...$values); }
            $parts[]='('.implode(' OR ',$any).')';
        }
        if (isset($filters['error_code'])) {
            $parts[]="($alias.error_code=? OR EXISTS (SELECT 1 FROM asteriskcdrdb.voice_agent_run_events e WHERE e.run_id=$alias.run_id AND (e.error_code=? OR e.provider_code=? OR CONCAT('provider_http_',e.http_status)=?)))";
            array_push($args,...array_fill(0,4,$filters['error_code']));
        }
        foreach (['tool_id','phase'] as $key) if (isset($filters[$key])) {
            $parts[]="EXISTS (SELECT 1 FROM asteriskcdrdb.voice_agent_run_events e WHERE e.run_id=$alias.run_id AND e.$key=?)"; $args[]=$filters[$key];
        }
        if (isset($filters['query'])) {
            // LOCATE treats %, _ and backslashes as literal data.
            $columns=['r.run_id','r.agent_id','a.name'];
            // Only the POST search may match call details, as their columns become available.
            if ($searchSchema>=6) array_push($columns,'r.caller_number','r.called_number');
            if ($searchSchema>=12) $columns[]='r.caller_name';
            $parts[]='('.implode(' OR ',array_map(fn($column)=>"LOCATE(?,$column)>0",$columns)).')';
            array_push($args,...array_fill(0,count($columns),$filters['query']));
        }
        return [implode(' AND ',$parts),$args];
    }
    private const RUN_COLUMNS='r.run_id,r.parent_run_id,r.agent_id,a.name AS agent_name,r.workflow_version,r.started_at,r.ended_at,r.outcome,r.error_code,r.monitoring_version,r.provider,r.adapter,r.model,r.duration_ms,r.setup_duration_ms,r.first_output_ms,r.trace_status,r.usage_json,r.usage_complete,(r.outcome=\'running\' AND COALESCE(r.deadline_at,DATE_ADD(r.started_at,INTERVAL 3660 SECOND))<NOW()) AS incomplete';
    private function schemaVersion(): int
    {
        // FreePBX can start before the Satellite apply worker upgrades the schema.
        return $this->schemaVersion ??= (int)$this->query('SELECT schema_version FROM asterisk.voice_agent_preview_schema WHERE singleton=1')->fetchColumn();
    }
    private function runColumns(): string
    {
        $version=$this->schemaVersion();
        return self::RUN_COLUMNS
            .($version>=6? ',r.caller_number,r.called_number' : ',NULL AS caller_number,NULL AS called_number')
            .($version>=12? ',r.caller_name' : ',NULL AS caller_name');
    }
    public static function reason(?string $code): ?string
    {
        if ($code===null) return null;
        static $reasons;
        $reasons ??= json_decode(file_get_contents(__DIR__.'/contracts/monitoring-reasons.json'),true,16,JSON_THROW_ON_ERROR);
        if (in_array($code,$reasons,true) || preg_match('/^provider_http_[1-5][0-9]{2}$/D',$code)
            || (preg_match('/^provider_hangup_([0-9]{1,3})$/D',$code,$m) && (int)$m[1]<=127)) return $code;
        return 'other';
    }

    private static function row(array $row): array
    {
        $row['error_code']=self::reason($row['error_code']);
        $row['usage']=$row['usage_json']!==null?json_decode($row['usage_json'],true):null; unset($row['usage_json']);
        foreach (['workflow_version','monitoring_version','duration_ms','setup_duration_ms','first_output_ms'] as $key) $row[$key]=$row[$key]===null?null:(int)$row[$key];
        $row['usage_complete']=(bool)$row['usage_complete']; $row['incomplete']=(bool)$row['incomplete'];
        return $row;
    }
    public function runs(array $query,bool $searchCallDetails=false): array
    {
        $f=self::filters($query);
        [$where,$args]=self::where($f,searchSchema:$searchCallDetails?$this->schemaVersion():0);
        $pageSize=$f['page_size'];
        $offset=($f['page']-1)*$pageSize;
        $fromWhere=' FROM asteriskcdrdb.voice_agent_runs r LEFT JOIN asterisk.voice_agent_agents a ON a.agent_id=r.agent_id WHERE '.$where;
        $rows=$this->query('SELECT '.$this->runColumns().$fromWhere.' ORDER BY r.started_at DESC,r.run_id DESC LIMIT '.($pageSize+1).' OFFSET '.$offset,$args)->fetchAll(\PDO::FETCH_ASSOC);
        $total=(int)$this->query('SELECT COUNT(*)'.$fromWhere,$args)->fetchColumn();
        return [
            'items'=>array_map([self::class,'row'],array_slice($rows,0,$pageSize)),
            'page'=>$f['page'],
            'page_size'=>$pageSize,
            'has_more'=>count($rows)>$pageSize,
            'total'=>$total,
        ];
    }
    public function run(string $id): array
    {
        if (!preg_match('/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/D',$id)) self::fail('invalid_identifier');
        $row=$this->query('SELECT '.$this->runColumns().',r.linkedid,v.published_by FROM asteriskcdrdb.voice_agent_runs r
            LEFT JOIN asterisk.voice_agent_agents a ON a.agent_id=r.agent_id
            LEFT JOIN asterisk.voice_agent_versions v ON v.agent_id=r.agent_id AND v.workflow_version=r.workflow_version
            WHERE r.run_id=? AND r.started_at>=DATE_SUB(NOW(),INTERVAL ? DAY)',[$id,self::retentionDays()])->fetch(\PDO::FETCH_ASSOC);
        if (!$row) throw new \RuntimeException('run_not_found',404);
        $row['call_record_url']=null;
        if (!empty($row['linkedid'])) {
            // The native CDR report enforces its own authorization and retention.
            // Runs can outlive the recent-caller view window.
            $call=$this->query("SELECT uniqueid,calldate FROM asteriskcdrdb.cdr WHERE linkedid=? AND calldate BETWEEN
                CONVERT_TZ(?, '+00:00', 'SYSTEM') - INTERVAL 1 HOUR AND CONVERT_TZ(?, '+00:00', 'SYSTEM') + INTERVAL 1 HOUR
                ORDER BY calldate,sequence LIMIT 1",[$row['linkedid'],$row['started_at'],$row['started_at']])->fetch(\PDO::FETCH_ASSOC);
            if ($call && preg_match('/^[a-zA-Z0-9._:-]{1,128}$/D',$call['uniqueid'])) {
                $row['call_record_url']='/freepbx/admin/config.php?'.http_build_query([
                    'display'=>'cdr','action'=>'cdr_record','uid'=>$call['uniqueid'],'calldate'=>$call['calldate']
                ],'', '&', PHP_QUERY_RFC3986).'#CDR';
            }
        }
        unset($row['linkedid']);
        return self::row($row);
    }
    public function trace(string $id,array $query): array
    {
        $this->run($id);
        if (array_diff(array_keys($query),['cursor'])) self::fail();
        $args=[$id]; $where='run_id=?';
        if (isset($query['cursor'])) {
            if (!is_string($query['cursor']) || strlen($query['cursor'])>256) self::fail();
            $cursor=json_decode(base64_decode($query['cursor'],true)?:'',true);
            if (!is_array($cursor) || count($cursor)!==2 || !is_string($cursor[0]??null) || !is_string($cursor[1]??null) || !preg_match('/^[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{6}$/D',$cursor[0]) || !preg_match('/^[a-f0-9-]{36}$/D',$cursor[1])) self::fail();
            $where.=' AND (occurred_at,event_id)>(?,?)'; array_push($args,...$cursor);
        }
        $rows=$this->query('SELECT event_id,event_type,occurred_at,error_code,tool_id,destination_id,result_count,span_id,parent_span_id,phase,status,elapsed_ms,duration_ms,http_status,provider_code FROM asteriskcdrdb.voice_agent_run_events WHERE '.$where.' ORDER BY occurred_at,event_id LIMIT 101',$args)->fetchAll(\PDO::FETCH_ASSOC);
        $items=array_slice($rows,0,100); $last=end($items);
        foreach ($items as &$item) $item['error_code']=self::reason($item['error_code']);
        unset($item);
        foreach ($items as &$item) foreach (['result_count','elapsed_ms','duration_ms','http_status'] as $key) $item[$key]=$item[$key]===null?null:(int)$item[$key]; unset($item);
        return ['items'=>$items,'next_cursor'=>count($rows)>100?base64_encode(json_encode([$last['occurred_at'],$last['event_id']])):null];
    }
    private static function histogram(array $rows): array
    {
        $count=0; $total=0; $bins=[];
        foreach ($rows as $row) { $count+=(int)$row['samples']; $total+=(float)$row['total']; $bins[(int)$row['bucket']]=($bins[(int)$row['bucket']]??0)+(int)$row['samples']; }
        ksort($bins); $quantile=static function(float $q) use($bins,$count): ?int {
            if (!$count) return null; $seen=0;
            foreach ($bins as $bound=>$number) { $seen+=$number; if ($seen>=ceil($q*$count)) return (int)$bound; }
            return null;
        };
        return ['samples'=>$count,'mean_ms'=>$count?round($total/$count,1):null,'p50_ms'=>$quantile(.5),'p95_ms'=>$quantile(.95),'approximate'=>true];
    }
    public function summary(array $query): array
    {
        $f=self::filters($query,true); [$where,$args]=self::where($f);
        $counts=$this->query("SELECT COUNT(*) total_runs,COALESCE(SUM(r.trace_status='partial'),0) partial_runs,COALESCE(SUM(r.outcome='running' AND COALESCE(r.deadline_at,DATE_ADD(r.started_at,INTERVAL 3660 SECOND))<NOW()),0) incomplete_runs FROM asteriskcdrdb.voice_agent_runs r WHERE ".$where,$args)->fetch(\PDO::FETCH_ASSOC);
        $counts=array_map('intval',$counts); $counts['instrumented_runs']=$counts['total_runs'];
        $outcomes=$this->query('SELECT outcome,COUNT(*) count FROM asteriskcdrdb.voice_agent_runs r WHERE '.$where.' GROUP BY outcome',$args)->fetchAll(\PDO::FETCH_ASSOC);
        $long=(strtotime($f['to'])-strtotime($f['from']))>366*86400;
        $format=$long?'%Y-%m-01':'%Y-%m-%d';
        $timezone=$f['timezone']??'UTC';
        $localTime='r.started_at';
        $trendArgs=$args;
        if ($timezone!=='UTC') {
            if ($this->query("SELECT CONVERT_TZ('2020-01-01 00:00:00','+00:00',?)",[$timezone])->fetchColumn()===null) self::fail('monitoring_timezone_unavailable');
            $localTime="CONVERT_TZ(r.started_at,'+00:00',?)";
            array_unshift($trendArgs,$timezone);
        }
        $trends=$this->query("SELECT DATE_FORMAT($localTime,'$format') day,outcome,COUNT(*) count FROM asteriskcdrdb.voice_agent_runs r WHERE ".$where." GROUP BY day,outcome ORDER BY day",$trendArgs)->fetchAll(\PDO::FETCH_ASSOC);
        [$metricWhere,$metricArgs]=self::where($f,'m',true);
        $rows=$this->query('SELECT metric,dimension,result,bucket,SUM(samples) samples,SUM(total) total FROM asteriskcdrdb.voice_agent_metric_hours m WHERE '.$metricWhere.' GROUP BY metric,dimension,result,bucket',$metricArgs)->fetchAll(\PDO::FETCH_ASSOC);
        $groups=[]; $errors=[];
        foreach ($rows as $row) {
            if ($row['metric']==='provider_error') $errors[]=['phase'=>$row['dimension'],'error_code'=>self::reason($row['result']),'count'=>(int)$row['samples']];
            else $groups[$row['metric']][$row['dimension']][$row['result']][]=$row;
        }
        $latencies=[]; foreach (['run_duration','setup_duration','first_output'] as $metric) {
            $parts=[]; foreach ($groups[$metric]['']??[] as $rows) array_push($parts,...$rows);
            $latencies[$metric]=self::histogram($parts);
        }
        $performance=[]; foreach (['phase_duration'=>'phases','tool_duration'=>'tools'] as $metric=>$key) {
            $performance[$key]=[];
            foreach ($groups[$metric]??[] as $dimension=>$results) foreach ($results as $status=>$parts) $performance[$key][]=['id'=>$dimension,'status'=>$status]+self::histogram($parts);
        }
        foreach ($groups['tool_invocations']??[] as $id=>$results) foreach ($results as $status=>$parts) {
            $index=null;
            foreach ($performance['tools'] as $i=>$item) if ($item['id']===$id && $item['status']===$status) $index=$i;
            if ($index===null) { $performance['tools'][]=['id'=>$id,'status'=>$status]+self::histogram([]); $index=count($performance['tools'])-1; }
            $performance['tools'][$index]['invocations']=array_sum(array_column($parts,'samples'));
        }
        $daily=$this->query("SELECT DATE_FORMAT(hour_start,'$format') day,metric,bucket,SUM(samples) samples,SUM(total) total FROM asteriskcdrdb.voice_agent_metric_hours m WHERE ".$metricWhere." AND metric IN ('setup_duration','run_duration') GROUP BY day,metric,bucket ORDER BY day",$metricArgs)->fetchAll(\PDO::FETCH_ASSOC);
        $dailyGroups=[]; foreach ($daily as $item) $dailyGroups[$item['day']][$item['metric']][]=$item;
        $latencyTrends=[]; foreach ($dailyGroups as $day=>$metrics) foreach ($metrics as $metric=>$parts) $latencyTrends[]=['day'=>$day,'metric'=>$metric]+self::histogram($parts);
        return ['monitoring_version'=>2,'from'=>$f['from'],'to'=>$f['to'],'resolution'=>$long?'month':'day','latency_trends'=>$latencyTrends,'coverage'=>$counts,'outcomes'=>$outcomes,'trends'=>$trends,'latencies'=>$latencies,'errors'=>$errors]+$performance;
    }
    public function health(): array
    {
        $delivery=$this->schemaVersion()>=9?'(degraded OR confirmed_delivery_gap) AS degraded,historical_delivery_warning':'degraded,0 AS historical_delivery_warning';
        $sql='SELECT observed_at,ari_connected,active_calls,'.$delivery.',spool_writable,queue_depth,pending_bytes,'
            .'oldest_pending_seconds,dropped,retries,invalid_webhook_signatures,last_write_at FROM asteriskcdrdb.voice_agent_runtime_health WHERE singleton=1';
        $row=$this->query($sql)->fetch(\PDO::FETCH_ASSOC);
        if (!$row) return ['stale'=>true,'observed_at'=>null];
        foreach (['active_calls','queue_depth','pending_bytes','oldest_pending_seconds','dropped','retries','invalid_webhook_signatures'] as $key) $row[$key]=(int)$row[$key];
        foreach (['ari_connected','degraded','historical_delivery_warning','spool_writable'] as $key) $row[$key]=(bool)$row[$key];
        $row['stale']=(new \DateTimeImmutable('now',new \DateTimeZone('UTC')))->getTimestamp()-(new \DateTimeImmutable($row['observed_at'],new \DateTimeZone('UTC')))->getTimestamp()>60;
        return $row;
    }
}
