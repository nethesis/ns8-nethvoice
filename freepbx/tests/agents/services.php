<?php
// Disposable MariaDB only; synthetic identities and credentials.
require_once __DIR__ . '/../../var/www/html/freepbx/rest/lib/agents/Service.php';
use NethVoice\Agents\Service;
use NethVoice\Agents\Schema;
$db = new PDO('mysql:host=127.0.0.1;port=' . getenv('M0_TEST_PORT'), 'root', '', [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
$native = new class {
    public int $reloads = 0;
    public bool $exists=true;
    public bool $ready=true;
    public function defaultLanguage(): string { return "it"; }
    public function trunkExists(array $row): bool { return $this->exists; }
    public function trunkReady(array $row): bool { return $this->exists && $this->ready; }
    public function destination(string $id): string { if ($id==="hangup") return "app-blackhole,hangup,1"; if ($id==="extension:203") return "from-did-direct,203,1"; if ($id==="native:ivr-7,s,1") return "ivr-7,s,1"; if (preg_match("/^native:voice-agent-[a-z][a-z0-9_-]{0,47},s,1$/D",$id)) return substr($id,7); throw new RuntimeException("destination_unavailable",422); }
    public bool $applyOk=true;
    public bool $applyThrows=false;
    public function extensions(): array { return [['id'=>'extension:203','name'=>'Test extension']]; }
    public function directory(): array { return ['items'=>[['id'=>'extension:203','type'=>'extension','name'=>'Test extension','description'=>'','available'=>true]],'modules'=>['extension'=>true,'queue'=>false,'ivr'=>false]]; }
    public function provision(string $operation, array $binding, ?array $previous): int { $this->exists=true; return 9001; }
    public function apply(): bool { $this->reloads++; if ($this->applyThrows) throw new RuntimeException('synthetic_reload_failure'); return $this->applyOk; }
    public bool $inUse=false;
    public function inUse(string $id): bool { return $this->inUse; }
};
putenv('SATELLITE_AGENT_CONFIG_KEY=synthetic-disposable-key');
$service = new Service($db, $native,new \NethVoice\Agents\ProviderCatalog(fn()=>['data'=>array_map(fn($item)=>['id'=>$item['id']],\NethVoice\Agents\ProviderCatalog::capabilities('openai')['models'])]));
function check($condition, $name) { if (!$condition) throw new RuntimeException($name); }
function denied(callable $call, string $code) {
    try { $call(); } catch (Throwable $error) { check($error->getMessage() === $code, $code.": got ".$error->getMessage()); return; }
    throw new RuntimeException('expected_' . $code);
}
$internal = $service->get('receptionist');
$external = $service->save(null,['name'=>'Independent custom','draft'=>$internal['draft']],0,'test-admin');
check(array_column(array_filter($service->all(),fn($agent)=>$agent['kind']==='builtin'),'agent_id')===['consultation_assistant','receptionist'],'default_builtins');
$consultation=$service->get('consultation_assistant');
check($consultation['kind']==='builtin' && $consultation['agent_type']==='consultation','consultation_builtin');
check(!$consultation['enabled'] && !$consultation['published'] && !$consultation['routable'],'consultation_requires_publication');
check($consultation['draft']['conversation']['language']==='it','consultation_native_language');
check($consultation['draft']['conversation']['instructions']===Service::consultationDraft('it')['conversation']['instructions'],'localized_consultation_prompt');
check($service->catalog()['consultation_defaults']['conversation']===$consultation['draft']['conversation'],'localized_consultation_catalog');
check(!array_filter($consultation['draft']['tool_bindings'],fn($b)=>$b['enabled']),'no_general_consultation_tools');
denied(fn()=>$service->remove('consultation_assistant',$consultation['revision'],'test-admin'),'builtin_protected');
denied(fn()=>$service->publish('consultation_assistant',$consultation['revision'],'test-admin'),'provider_required');
check($internal['kind'] === 'builtin' && !$internal['enabled'], 'seed_disabled');
check($internal['draft']['contract_version']===8,'receptionist_latest_routing');
check(str_contains($internal['draft']['conversation']['instructions'],'Sei l’assistente di reception'),'receptionist_prompt_seeded');
check($internal['draft']['conversation']['instructions']===Service::receptionistDraft('it')['conversation']['instructions'],'localized_receptionist_prompt');
$seed=Service::receptionistDraft();
$legacy=$seed;
$legacy['conversation']['instructions']=str_replace(
    'An explicit request for one exact destination confirms the choice. Ask once if you suggest a destination. Claim success only after the tool confirms the transfer.',
    'Ask the caller to confirm the named destination before attempting the transfer, and claim it succeeded only after the tool confirms success.',
    $seed['conversation']['instructions']);
$writeSeed=$db->prepare("UPDATE asterisk.voice_agent_drafts SET definition_json=? WHERE agent_id='receptionist'");
$writeSeed->execute([json_encode($legacy,JSON_THROW_ON_ERROR)]);
$legacyReceptionist=$service->get('receptionist');
check($legacy!==$seed && $legacy['conversation']['language']==='en','historical_receptionist_fixture');
check($legacyReceptionist['revision']===$internal['revision'] && $legacyReceptionist['draft']['conversation']['language']==='it' &&
    $legacyReceptionist['draft']['conversation']['instructions']===$legacy['conversation']['instructions'],'historical_seed_follows_native_language');
$writeSeed->execute([json_encode($seed,JSON_THROW_ON_ERROR)]);
check($external['draft']['tool_bindings'][1]['enabled'] && $external['draft']['tool_bindings'][0]['enabled'], 'default_transfer_enabled');
check($external['draft']['conversation']['language']==='it','freepbx_language_default');
putenv('OPENAI_API_KEY=synthetic-environment-key');
$models=array_column($service->models(['provider'=>'openai'])['items'],null,'id');
check(str_starts_with($models['gpt-live-1.1']['defaults']['backend_instructions'],'Usa solo gli strumenti'),'localized_backend_prompt');
$envTrunk=$service->saveTrunk(null,['name'=>'Environment provider','provider'=>'openai','openai_project_id'=>'proj_env','api_key'=>'','webhook_secret'=>'whsec_'.base64_encode('synthetic-webhook')],0,'test-admin');
check($envTrunk['api_key_source']==='environment','environment_key_supported');
check(!str_contains(json_encode($envTrunk),'synthetic-environment-key'),'environment_key_hidden');
denied(fn() => $service->publish('receptionist', $internal['revision'], 'test-admin'), 'provider_required');
$trunk = $service->saveTrunk(null, ['name'=>'Test provider','provider'=>'openai', 'openai_project_id'=>'proj_test', 'api_key'=>'synthetic-api', 'webhook_secret'=>'whsec_' . base64_encode('synthetic-webhook')], 0, 'test-admin');
check($trunk['api_key_configured'] && !str_contains(json_encode($trunk), 'synthetic-api'), 'secret_not_returned');
$draft = $internal['draft'];
$draft['conversation']['voice'] = 'ash';
$draft['conversation']['model'] = 'gpt-realtime-2.1';
$draft['conversation']['instructions'] = 'Synthetic test agent';
$draft['conversation']['language'] = 'fr';
$draft['provider_binding_id'] = $trunk['binding_id'];
$draft['tool_bindings'][0]['enabled']=true;
$draft['tool_bindings'][0]['config']['max_results']=5;
$draft['tool_bindings'][1]['enabled']=true;
$draft['tool_bindings'][1]['config']['extensions_enabled']=true;
$draft['tool_bindings'][1]['config']['extension_allowlist']=['extension:203'];
$unauthorizedFallback=array_replace($draft,['fallback_destination_id'=>'extension:203']);
denied(fn()=>$service->save('receptionist',['name'=>'Test Receptionist','draft'=>$unauthorizedFallback],$internal['revision'],'test-admin'),'fallback_managed_by_visualplan');
$saved = $service->save('receptionist', ['name'=>'Test Receptionist','draft'=>$draft], $internal['revision'], 'test-admin');
denied(fn() => $service->save('receptionist', ['name'=>'Stale','draft'=>$draft], $internal['revision'], 'test-admin'), 'revision_conflict');
Schema::install($db);
check($service->get('receptionist')['name'] === 'Test Receptionist', 'seed_does_not_reset');
check($service->get('receptionist')['draft']['conversation']['instructions']==='Synthetic test agent','seed_preserves_custom_prompt');
check($service->get('receptionist')['draft']['conversation']['language']==='fr','seed_preserves_explicit_language');
$published = $service->publish('receptionist', $saved['revision'], 'test-admin');
$enabled = $published;
check($published['enabled'] && $published['draft_version']===$published['workflow_version'],'publication_activates');
check($enabled['routable'], 'ready_destination');
check($service->previewImpact()===[],'unreferenced_agents_do_not_appear_in_preview_impact');
$native->inUse=true;
check($service->previewImpact()===[['agent_id'=>'receptionist','name'=>'Test Receptionist','fallback_destination_id'=>'hangup']],
    'preview_impact_lists_currently_routable_native_references_and_fallback');
$native->inUse=false;
$writes=0;
denied(fn()=>$service->saveVisualPlan(['receptionist'=>$enabled['revision']-1], function() { throw new RuntimeException('stale_canvas_wrote_routes'); }), 'revision_conflict');
check($writes===0,'stale_visualplan_does_not_write_routes');
$service->saveVisualPlan(['receptionist'=>$enabled['revision']],function() use ($service,$enabled,&$writes) {
    $other=new PDO('mysql:host=127.0.0.1;port='.getenv('M0_TEST_PORT'),'root','');
    check((int)$other->query("SELECT GET_LOCK('voice_agent_configuration',0)")->fetchColumn()===0,'canvas_holds_configuration_lock');
    $service->setFallbacks(['receptionist'=>['expected_revision'=>$enabled['revision'],'destination_id'=>$enabled['published']['fallback_destination_id']]],'test-admin');
    $writes++;
});
check($writes===1,'current_visualplan_saves_under_lock');
check($enabled['published']['contract_version']===8,'typed_publication');
check(array_map(fn($row)=>json_decode($row['manifest_json'],true),$db->query('SELECT manifest_json FROM asterisk.voice_agent_runtime_tools WHERE tool_id<>\'c0.search\' AND NOT (tool_id=\'pbx.transfer\' AND tool_version=3) ORDER BY tool_id')->fetchAll(PDO::FETCH_ASSOC))===array_values((function($tools) { usort($tools,fn($a,$b)=>strcmp($a['id'],$b['id']));return $tools; })(json_decode(file_get_contents(__DIR__.'/../../var/www/html/freepbx/rest/lib/agents/contracts/tools-v5.json'),true))),'immutable_catalog_contract');
check(!$service->get($external['agent_id'])['draft']['tool_bindings'][1]['config']['extensions_enabled'], 'independent_grants');
$reloads = $native->reloads;
$draft['conversation']['instructions'] = 'Updated synthetic instructions';
$saved = $service->save('receptionist', ['name'=>'Test Receptionist','draft'=>$draft], $enabled['revision'], 'test-admin');
$published = $service->publish('receptionist', $saved['revision'], 'test-admin');
check($native->reloads === $reloads, 'prompt_does_not_reload');
$toolDraft=$published['draft'];$toolDraft['tool_bindings'][0]['config']['max_results']=2;
$toolSaved=$service->save('receptionist',['name'=>$published['name'],'draft'=>$toolDraft],$published['revision'],'test-admin');
$toolPublished=$service->publish('receptionist',$toolSaved['revision'],'test-admin');
check($native->reloads===$reloads,'tool_settings_do_not_reload');
// Use the latest revision for subsequent concurrency checks.
$published=$toolPublished;
check($published['workflow_version'] === 3, 'immutable_versions');
denied(fn() => $service->remove('receptionist', $published['revision'], 'test-admin'), 'builtin_protected');
denied(fn() => $service->removeTrunk($trunk['binding_id'], $trunk['revision'], 'test-admin'), 'trunk_in_use');
$draft['tool_bindings'][1]['config']['extension_allowlist'] = ['extension:999'];
// Missing grants may be saved for review, but publication fails closed.
$missing=$service->save(null,['name'=>'Missing extension','draft'=>$draft],0,'test-admin');
denied(fn() => $service->publish($missing['agent_id'],$missing['revision'],'test-admin'), 'destination_unavailable');
check($db->query("SELECT COUNT(*) FROM asterisk.voice_agent_audit WHERE agent_id='receptionist'")->fetchColumn() >= 6, 'audited_changes');
$native->applyOk=false;
// A fallback change requires native synchronization; publication alone activates.
$service->setFallbacks(['receptionist'=>['expected_revision'=>$published['revision'],'destination_id'=>'extension:203']],'test-admin');
$failed=$service->get('receptionist');
check($failed['sync_status']==='error' && !$failed['routable'],'failed_reload_not_routable');
$native->applyOk=true;
check($service->synchronize('test-admin')['sync_status']==='synced','sync_retry');
$retried=$service->get('receptionist');
check($retried['routable'],'retry_routable');
check($retried['enabled'],'published_stays_active');
check($db->query("SELECT COUNT(*) FROM asterisk.voice_agent_audit WHERE action='native_sync_failed'")->fetchColumn()===1,'retry_audited');
$agent=$service->get('receptionist');
$originalInstructions=$agent['published']['conversation']['instructions'];
$unpublished=$agent['draft'];$unpublished['conversation']['instructions']='Do not publish this draft from VisualPlan';
$agent=$service->save('receptionist',['name'=>$agent['name'],'draft'=>$unpublished],$agent['revision'],'test-admin');
$service->setFallbacks(['receptionist'=>['expected_revision'=>$agent['revision'],'destination_id'=>'native:ivr-7,s,1']],'test-admin');
$agent=$service->get('receptionist');
check($agent['published']['fallback_destination_id']==='native:ivr-7,s,1','native_fallback_published');
check($agent['published']['conversation']['instructions']===$originalInstructions,'fallback_does_not_publish_draft');
check($agent['draft']['conversation']['instructions']===$unpublished['conversation']['instructions'],'draft_preserved');
$native->exists=false;
check(!$service->get('receptionist')['routable'],'native_drift_not_routable');
check($service->trunks()[0]['sync_status']==='synced','native_drift_does_not_report_reload_failure');
check($service->synchronize('test-admin')['sync_status']==='synced','missing_native_recovered');
check($agent['published']['contract_version']===8,'fallback_preserves_v8');
check($service->get('receptionist')['enabled'],'publication_owns_activation');
echo "Agent configuration services passed\n";

// The shared PBX reload may still be queued after native configuration is saved.
$native->ready=false;
$queued=$service->saveTrunk(null,['name'=>'Queued provider','provider'=>'openai','openai_project_id'=>'proj_queued','api_key'=>'synthetic-api','webhook_secret'=>'whsec_'.base64_encode('synthetic-webhook')],0,'test-admin');
check($queued['sync_status']==='synced','queued_reload_not_failed');
check($service->synchronize('test-admin')['sync_status']==='synced','queued_reload_retry_not_failed');
check(!$service->get('receptionist')['routable'],'queued_reload_not_routable_until_ready');
$queuedDraft=$service->get('receptionist');
denied(fn()=>$service->publish('receptionist',$queuedDraft['revision'],'test-admin'),'trunk_not_ready');
$native->ready=true;
check($service->get('receptionist')['routable'],'ready_after_queued_reload');
$service->removeTrunk($queued['binding_id'],$queued['revision'],'test-admin');

// A native trunk remains editable/removable when reload throws after creation.
$native->applyThrows=true;
$recoverable=$service->saveTrunk(null,['name'=>'Recoverable provider','provider'=>'openai','openai_project_id'=>'proj_recoverable','api_key'=>'synthetic-api','webhook_secret'=>'whsec_'.base64_encode('synthetic-webhook')],0,'test-admin');
check($recoverable['freepbx_trunk_id']===9001 && $recoverable['sync_status']==='error','failed_reload_retains_native_trunk_id');
$native->applyThrows=false;
$recoverable=$service->saveTrunk($recoverable['binding_id'],['name'=>'Recovered provider','provider'=>'openai','openai_project_id'=>'proj_recoverable'],$recoverable['revision'],'test-admin');
check($recoverable['sync_status']==='synced','failed_native_trunk_can_be_saved_again');
$service->removeTrunk($recoverable['binding_id'],$recoverable['revision'],'test-admin');

// A C0 key is write-only, scoped to this draft and pinned separately in each publication.
check(!in_array('c0.search',array_column(Service::emptyDraft()['tool_bindings'],'tool_id'),true),'c0_off_by_default');
$search=$agent['draft'];
$search['fallback_destination_id']='hangup';
$search['contract_version']=10;
$search['role']='public';
$search['chat_model']=null;
$search['consultation']=['mode'=>'direct','phone'=>false,'chat'=>false,'assistant_id'=>null];
$config=['url'=>'https://c0.example.com','space_id'=>'7867f0ed-321a-47ae-8b6a-9c2cfea64132'];
$search['tool_bindings'][]=['tool_id'=>'c0.search','tool_version'=>1,'config'=>$config,'enabled'=>true];
$key='c0k_'.str_repeat('X',43);
$saveC0=fn($draft,$secret='',$previous=null)=>$service->save($previous['agent_id']??null,
    ['name'=>'C0 fixture','draft'=>$draft,'c0_api_key'=>$secret],$previous['revision']??0,'test-admin');
denied(fn()=>$saveC0($search),'credentials_required');
denied(fn()=>$saveC0($search,"$key\r\n"),'invalid_secret');
foreach (['http://c0.example.com','https://127.0.0.1','https://u@c0.example.com','https://c0.example.com/mcp','https://c0.example.com?key=x'] as $url) {
    $invalid=$search;
    $invalid['tool_bindings'][4]['config']['url']=$url;
    denied(fn()=>$saveC0($invalid,$key),'invalid_configuration');
}
$invalid=$search;
$invalid['tool_bindings'][4]['config']['key_encrypted']='replayed';
denied(fn()=>$saveC0($invalid,$key),'invalid_configuration');
$invalid=$search;
$invalid['tool_bindings'][4]['config']['space_id']='';
denied(fn()=>$saveC0($invalid,$key),'invalid_configuration');
$saved=$saveC0($search,$key);
check(!$saved['published'] && $saved['draft']['tool_bindings'][4]['config']===$config,'c0_draft_write_only');
$id=$saved['agent_id'];
$credentialRevision=$saved['c0_key_revision'];
check(preg_match('/^[a-f0-9]{64}$/D',$credentialRevision)===1,'c0_opaque_key_revision');
$publishedC0=$service->publish($id,$saved['revision'],'test-admin');
check($publishedC0['published']['tool_bindings'][4]['config']===$config,'c0_published_write_only');
check($publishedC0['c0_key_revision']===$credentialRevision,'c0_publish_keeps_key_revision');
$changed=$saved['draft'];
$changed['tool_bindings'][4]['config']['url']='https://other.example.com';
denied(fn()=>$saveC0($changed,'',$publishedC0),'credentials_required');
$readKey=function($version) use ($db,$id,$key) {
    $q=$db->prepare('SELECT definition_json FROM asterisk.voice_agent_versions WHERE agent_id=? AND workflow_version=?');
    $q->execute([$id,$version]);
    $json=$q->fetchColumn();
    check(!str_contains($json,$key),'c0_key_encrypted');
    $cipher=json_decode($json,true)['tool_bindings'][4]['config']['key_encrypted'];
    return json_decode((new \NethVoice\Agents\SecretStore())->decryptSecret($cipher),true)['api_key'];
};
$next='c0k_'.str_repeat('Y',43);
$scoped=$publishedC0['draft'];
$scoped['tool_bindings'][4]['instructions']='Only search Nethesis technical documentation.';
$edited=$saveC0($scoped,'',$publishedC0);
check($edited['draft']===$scoped && !isset($edited['published']['tool_bindings'][4]['instructions']),'c0_scope_draft_only');
check($edited['c0_key_revision']===$credentialRevision,'c0_policy_keeps_key_revision');
$rotated=$saveC0($edited['draft'],$next,$edited);
check($rotated['c0_key_revision']!==$credentialRevision,'c0_same_target_rotation_changes_key_revision');
check($rotated['draft_version']!==$rotated['workflow_version'] && $readKey(1)===$key,'rotation_requires_publish');
$service->setFallbacks([$id=>['expected_revision'=>$rotated['revision'],'destination_id'=>'extension:203']],'test-admin');
$rotated=$service->get($id);
check($readKey(2)===$key,'fallback_keeps_published_secret');
$rotated=$saveC0($rotated['draft'],'',$rotated);
$rotated=$service->publish($id,$rotated['revision'],'test-admin');
check($readKey(3)===$next && $readKey(1)===$key,'c0_secret_pinned');
check($rotated['published']['tool_bindings'][4]['instructions']===$scoped['tool_bindings'][4]['instructions'],'c0_scope_published');
check(!str_contains(json_encode($service->profiles()),'key_encrypted') && !str_contains(json_encode($rotated),$next),'c0_no_readback');
$service->remove($id,$rotated['revision'],'test-admin');
echo "C0 validation, secret isolation, rotation, fallback and publication passed\n";
