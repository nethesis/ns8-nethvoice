<?php
// Disposable databases only. Failure injection tests recovery after implicit DDL commits.
require_once __DIR__.'/../../var/www/html/freepbx/rest/lib/agents/Schema.php';
use NethVoice\Agents\Schema;
$dsn=getenv('M0_TEST_DSN');
$db=new PDO($dsn,'root','',[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION]);
if ($db->query('SHOW DATABASES LIKE "asterisk"')->fetchColumn()) throw new RuntimeException('fresh_disposable_database_required');
function fresh(PDO $db): void {
    $db->exec('DROP DATABASE IF EXISTS asterisk');
    $db->exec('DROP DATABASE IF EXISTS asteriskcdrdb');
    $db->exec('CREATE DATABASE asterisk');
    $db->exec('CREATE DATABASE asteriskcdrdb');
    $db->exec('CREATE TABLE asterisk.users (extension VARCHAR(20) PRIMARY KEY,name VARCHAR(100))');
    $db->exec('CREATE TABLE asterisk.userman_users (username VARCHAR(100),default_extension VARCHAR(20))');
}
foreach (['asterisk.voice_agent_schema','asterisk.voice_agent_agents','asteriskcdrdb.voice_agent_runs'] as $old) {
    fresh($db);
    $db->exec("CREATE TABLE $old (sentinel INT)");$db->exec("INSERT INTO $old VALUES (42)");
    try { Schema::install($db);throw new LogicException('unsupported_database_adopted'); }
    catch (RuntimeException $e) { assert($e->getMessage()==='unsupported_development_database'); }
    assert((int)$db->query("SELECT sentinel FROM $old")->fetchColumn()===42);
    assert((int)$db->query("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema IN ('asterisk','asteriskcdrdb')")->fetchColumn()===3);
}
fresh($db);
$db->exec("CREATE TABLE asterisk.voice_agent_installation (singleton INT PRIMARY KEY, format VARCHAR(32))");
$db->exec("INSERT INTO asterisk.voice_agent_installation VALUES (1,'alpha-v8')");
try { Schema::install($db); throw new LogicException('alpha_database_adopted'); }
catch (RuntimeException $error) { assert($error->getMessage()==='unsupported_development_database'); }
assert($db->query('SELECT format FROM asterisk.voice_agent_installation')->fetchColumn()==='alpha-v8');
assert((int)$db->query("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema IN ('asterisk','asteriskcdrdb')")->fetchColumn()===3);
class InterruptedInstall extends PDO {
    public int $remaining;
    public function exec(string $statement): int|false {
        $result=parent::exec($statement);
        if (--$this->remaining===0) throw new RuntimeException('simulated_interruption');
        return $result;
    }
}
class StopBeforeMigration extends PDO {
    public string $statementPrefix;
    public function exec(string $statement): int|false {
        if (str_starts_with($statement,$this->statementPrefix)) {
            throw new RuntimeException('stopped_before_migration');
        }
        return parent::exec($statement);
    }
}
fresh($db);
$before=new StopBeforeMigration($dsn,'root','',[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION]);
$before->statementPrefix='ALTER TABLE asteriskcdrdb.voice_agent_run_events MODIFY COLUMN';
try { Schema::install($before); assert(false); }
catch (RuntimeException $e) { assert($e->getMessage()==='stopped_before_migration'); }
assert((int)$db->query('SELECT schema_version FROM asterisk.voice_agent_preview_schema')->fetchColumn()===3);
$eventType="SELECT COLUMN_TYPE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA='asteriskcdrdb' AND TABLE_NAME='voice_agent_run_events' AND COLUMN_NAME='event_type'";
assert(!str_contains($db->query($eventType)->fetchColumn(),'provider_warning'));
Schema::install($db);
assert(str_contains($db->query($eventType)->fetchColumn(),'provider_warning'));
fresh($db);
$before->statementPrefix='ALTER TABLE asterisk.voice_agent_bindings ADD COLUMN IF NOT EXISTS runtime_secrets_encrypted';
try { Schema::install($before); assert(false); }
catch (RuntimeException $e) { assert($e->getMessage()==='stopped_before_migration'); }
assert((int)$db->query('SELECT schema_version FROM asterisk.voice_agent_preview_schema')->fetchColumn()===4);
require_once __DIR__.'/../../var/www/html/freepbx/rest/lib/agents/SecretStore.php';
putenv('SATELLITE_AGENT_CONFIG_KEY=synthetic-migration-key');
$store=new \NethVoice\Agents\SecretStore();
$credentials=['api_key'=>'synthetic-api-key','webhook_secret'=>'synthetic-signing-secret',
    'sip_password'=>'synthetic-sip-password','openai_webhook'=>['state'=>'manual']];
$private=$store->encryptSecret(json_encode($credentials,JSON_THROW_ON_ERROR));
$insert=$db->prepare("INSERT INTO asterisk.voice_agent_bindings (binding_id,name,provider,settings_json,secrets_encrypted,sync_status) VALUES (?,'Migration fixture','openai',?,?,'synced')");
$insert->execute(['trunk_migration','{}',$private]);
$insert->execute(['trunk_external','{"execution":"cleverai"}','']);
putenv('SATELLITE_AGENT_CONFIG_KEY');
try { Schema::install($db); assert(false); }
catch (RuntimeException $e) { assert($e->getMessage()==='encryption_unavailable'); }
assert((int)$db->query('SELECT schema_version FROM asterisk.voice_agent_preview_schema')->fetchColumn()===4);
assert($db->query('SELECT secrets_encrypted FROM asterisk.voice_agent_runtime_bindings')->fetchColumn()===$private);
putenv('SATELLITE_AGENT_CONFIG_KEY=synthetic-migration-key');
Schema::install($db);
$projection=$db->query('SELECT binding_id,secrets_encrypted FROM asterisk.voice_agent_runtime_bindings')->fetchAll(PDO::FETCH_ASSOC);
assert(count($projection)===1 && $projection[0]['binding_id']==='trunk_migration');
assert(json_decode($store->decryptSecret($projection[0]['secrets_encrypted']),true)===array_slice($credentials,0,2));
assert($db->query("SELECT secrets_encrypted FROM asterisk.voice_agent_bindings WHERE binding_id='trunk_migration'")->fetchColumn()===$private);
Schema::install($db);
assert($db->query('SELECT secrets_encrypted FROM asterisk.voice_agent_runtime_bindings')->fetchColumn()===$projection[0]['secrets_encrypted']);
foreach ([1,2,4,9,15,20,27,33] as $boundary) {
    fresh($db);
    $interrupted=new InterruptedInstall($dsn,'root','',[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION]);
    $interrupted->remaining=$boundary;
    try { Schema::install($interrupted); }
    catch (RuntimeException $e) { assert($e->getMessage()==='simulated_interruption'); }
    unset($interrupted);
    Schema::install($db);Schema::install($db);
    assert((int)$db->query('SELECT schema_version FROM asterisk.voice_agent_preview_schema')->fetchColumn()===13);
    assert((int)$db->query('SELECT COUNT(*) FROM asterisk.voice_agent_agents')->fetchColumn()===2);
    assert((int)$db->query('SELECT COUNT(*) FROM asterisk.voice_agent_drafts')->fetchColumn()===2);
    assert((int)$db->query('SELECT COUNT(*) FROM asterisk.voice_agent_versions')->fetchColumn()===0);
    assert((int)$db->query("SELECT enabled FROM asterisk.voice_agent_agents WHERE agent_id='receptionist'")->fetchColumn()===0);
    assert((int)$db->query('SELECT COUNT(*) FROM asterisk.voice_agent_builtin_tools')->fetchColumn()===5);
}
// Simulate an interrupted v12 upgrade after the enum change was committed.
$db->exec("ALTER TABLE asteriskcdrdb.voice_agent_run_events MODIFY COLUMN tool_id
    enum('pbx.find_destinations','pbx.transfer','pbx.find_recent_callers','telephony.hangup') DEFAULT NULL");
$db->exec('UPDATE asterisk.voice_agent_preview_schema SET schema_version=12 WHERE singleton=1');
$before=new StopBeforeMigration($dsn,'root','',[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION]);
$before->statementPrefix='UPDATE asterisk.voice_agent_preview_schema SET schema_version=13 ';
try { Schema::install($before); assert(false); }
catch (RuntimeException $error) { assert($error->getMessage()==='stopped_before_migration'); }
Schema::install($db);
assert(str_contains($db->query("SHOW COLUMNS FROM asteriskcdrdb.voice_agent_run_events LIKE 'tool_id'")->fetch()['Type'],'consultation.request_reason'));
// Upgrade an existing v10 chat queue and run history after an implicit DDL commit.
$db->exec('ALTER TABLE asteriskcdrdb.voice_agent_messages DROP COLUMN compose_attempts');
$db->exec('ALTER TABLE asteriskcdrdb.voice_agent_runs DROP COLUMN caller_name');
$db->exec('UPDATE asterisk.voice_agent_preview_schema SET schema_version=10 WHERE singleton=1');
$before=new StopBeforeMigration($dsn,'root','',[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION]);
$before->statementPrefix='UPDATE asterisk.voice_agent_preview_schema SET schema_version=11 ';
try { Schema::install($before); assert(false); }
catch (RuntimeException $error) { assert($error->getMessage()==='stopped_before_migration'); }
Schema::install($db);
assert((int)$db->query('SELECT schema_version FROM asterisk.voice_agent_preview_schema')->fetchColumn()===13);
assert($db->query("SHOW COLUMNS FROM asteriskcdrdb.voice_agent_messages LIKE 'compose_attempts'")->fetchColumn()==='compose_attempts');
assert($db->query("SHOW COLUMNS FROM asteriskcdrdb.voice_agent_runs LIKE 'caller_name'")->fetchColumn()==='caller_name');
$catalog=$db->query("SELECT manifest_json FROM asterisk.voice_agent_builtin_tools WHERE tool_id='pbx.transfer' AND tool_version=2")->fetchColumn();
$legacy=json_decode($catalog,true,512,JSON_THROW_ON_ERROR);
$legacy['defaults']['queue_denylist']=$legacy['defaults']['queue_allowlist'];
unset($legacy['defaults']['queue_allowlist']);
$fields=&$legacy['configuration_schema'];
$fields['required']=array_map(fn($key)=>$key==='queue_allowlist'?'queue_denylist':$key,$fields['required']);
$fields['properties']['queue_denylist']=array_replace($fields['properties']['queue_allowlist'],['title'=>'Excluded queues']);
unset($fields['properties']['queue_allowlist']);
$legacy=json_encode($legacy,JSON_THROW_ON_ERROR|JSON_UNESCAPED_SLASHES);
// Upgrade an existing health row from v8 and repeat after an interrupted DDL commit.
$db->exec('ALTER TABLE asteriskcdrdb.voice_agent_runtime_health DROP COLUMN historical_delivery_warning, DROP COLUMN confirmed_delivery_gap');
$db->exec('INSERT INTO asteriskcdrdb.voice_agent_runtime_health (singleton,observed_at,ari_connected,active_calls,degraded,queue_depth,pending_bytes,oldest_pending_seconds,dropped,retries) VALUES (1,NOW(),1,0,0,0,0,0,0,0)');
$db->exec('UPDATE asterisk.voice_agent_preview_schema SET schema_version=8 WHERE singleton=1');
require_once __DIR__.'/../../var/www/html/freepbx/rest/lib/agents/Monitoring.php';
$oldHealth=(new \NethVoice\Agents\Monitoring($db))->health();
assert(!$oldHealth['historical_delivery_warning'] && !$oldHealth['degraded']);
$before=new StopBeforeMigration($dsn,'root','',[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION]);
$before->statementPrefix='UPDATE asterisk.voice_agent_preview_schema SET schema_version=9 ';
try { Schema::install($before); assert(false); }
catch (RuntimeException $error) { assert($error->getMessage()==='stopped_before_migration'); }
Schema::install($db);
$db->exec('UPDATE asteriskcdrdb.voice_agent_runtime_health SET historical_delivery_warning=1 WHERE singleton=1');
$health=(new \NethVoice\Agents\Monitoring($db))->health();
assert($health['historical_delivery_warning'] && !$health['degraded']);
$db->exec('UPDATE asteriskcdrdb.voice_agent_runtime_health SET confirmed_delivery_gap=1,degraded=0 WHERE singleton=1');
assert((new \NethVoice\Agents\Monitoring($db))->health()['degraded']);
$db->exec('UPDATE asteriskcdrdb.voice_agent_runtime_health SET confirmed_delivery_gap=0 WHERE singleton=1');
// Emulate a populated v7 database with a historical transfer manifest and a missing tool.
$db->exec('DROP TRIGGER asterisk.voice_agent_tools_no_update');
$db->exec('DROP TRIGGER asterisk.voice_agent_tools_no_delete');
$db->prepare("UPDATE asterisk.voice_agent_builtin_tools SET manifest_json=? WHERE tool_id='pbx.transfer' AND tool_version=2")->execute([$legacy]);
$db->exec("DELETE FROM asterisk.voice_agent_builtin_tools WHERE tool_id='pbx.find_recent_callers'");
$db->exec("CREATE TRIGGER asterisk.voice_agent_tools_no_update BEFORE UPDATE ON asterisk.voice_agent_builtin_tools FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='immutable_builtin_tool'");
$db->exec("CREATE TRIGGER asterisk.voice_agent_tools_no_delete BEFORE DELETE ON asterisk.voice_agent_builtin_tools FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='immutable_builtin_tool'");
$db->exec('UPDATE asterisk.voice_agent_preview_schema SET schema_version=7 WHERE singleton=1');
Schema::install($db);Schema::install($db);
assert((int)$db->query('SELECT COUNT(*) FROM asterisk.voice_agent_builtin_tools')->fetchColumn()===5);
assert($db->query("SELECT manifest_json FROM asterisk.voice_agent_builtin_tools WHERE tool_id='pbx.transfer' AND tool_version=2")->fetchColumn()===$legacy);
try { $db->exec("UPDATE asterisk.voice_agent_builtin_tools SET manifest_json=manifest_json WHERE tool_id='pbx.transfer'"); assert(false); }
catch (PDOException $error) { assert($error->getCode()==='45000'); }
$db->exec('DROP DATABASE asterisk');$db->exec('DROP DATABASE asteriskcdrdb');
echo "Fresh baseline rejects development databases unchanged and resumes interrupted setup\n";
