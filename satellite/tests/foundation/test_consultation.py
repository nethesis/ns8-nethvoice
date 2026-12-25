"""Consent, isolation, one deadline and exact native-handoff boundaries."""
import asyncio
import copy
import json
import subprocess
import time
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest

from test_contract import CONTRACT
from test_runtime import fixtures, admit
from voice_agent.contract import validate_snapshot
from voice_agent.consultation import Consultations
from voice_agent.consultation_phone import PrivateTools
from voice_agent.consultation_transport import ConsultationClient, private_url


def publication(role='public'):
    value = json.loads((CONTRACT/'published-v8.example.json').read_text())
    value.update(contract_version=9, role=role, chat_model=None,
        consultation={'mode':'direct','phone':False,'chat':False,'assistant_id':None})
    for binding in value['tool_bindings']:
        if binding['tool_id']=='pbx.transfer':
            binding['tool_version']=3
        if role=='consultation':
            binding['enabled']=False
    if role=='consultation':
        value['fallback_destination_id']='hangup'
    return value


def recipient(**changes):
    return dict(version=1, recipient_id='alice', mainextension='203',
        effective_presence='online', device_state='0', chat_allowed=True, voicemail_enabled=False,
        observed_at=datetime.now(timezone.utc).isoformat(), **changes)


@pytest.mark.parametrize('role',['public','consultation'])
def test_v9_contract_is_identical_in_php_and_python(role):
    value=publication(role)
    cases=[(value,True)]
    invalid=copy.deepcopy(value);invalid['consultation']['mode']='attended';cases.append((invalid,False))
    invalid=copy.deepcopy(value);invalid['role']='arbitrary';cases.append((invalid,False))
    invalid=copy.deepcopy(value);invalid['chat_model']='https://private.example';cases.append((invalid,False))
    invalid=copy.deepcopy(value);invalid['tool_bindings'][1]['tool_version']=2;cases.append((invalid,False))
    if role=='consultation':
        invalid=copy.deepcopy(value);invalid['tool_bindings'][0]['enabled']=True;cases.append((invalid,False))
        invalid=copy.deepcopy(value);invalid['fallback_destination_id']='extension:203';cases.append((invalid,False))
    else:
        valid=copy.deepcopy(value);valid['consultation'].update(mode='attended',phone=True,assistant_id='internal');cases.append((valid,True))
        invalid=copy.deepcopy(valid);invalid['consultation']['assistant_id']=value['agent_id'];cases.append((invalid,False))
    for case,valid in cases:
        # Use the paired validator already exercised by the foundation suite.
        from test_contract import ROOT
        php=subprocess.run(['php',str(ROOT/'freepbx/tests/agents/validate.php')],input=json.dumps(case),text=True,capture_output=True)
        assert (php.returncode==0)==valid,php.stderr
        if valid:
            assert validate_snapshot(case)==case
        else:
            with pytest.raises(ValueError):validate_snapshot(case)


def test_v9_assets_are_mirrored_without_modifying_v8():
    from pathlib import Path
    root=Path(__file__).resolve().parents[2]/'voice_agent'
    for name in ('published-v9.schema.json','tools-v6.json','consultation-tools-v1.json'):
        assert (root/name).read_bytes()==(CONTRACT/name).read_bytes()


@pytest.mark.asyncio
async def test_attended_reason_guidance_survives_directory_delegation():
    from voice_agent.tools import ToolRegistry
    value = publication()
    value['consultation'].update(mode='attended', phone=True, assistant_id='internal')
    value['tool_bindings'][1]['config'].update(extensions_enabled=True, extension_allowlist=['extension:203'])
    controller = AsyncMock()
    registry = ToolRegistry(value, lambda: [{'id': 'extension:203', 'name': 'Alice'}], controller)
    transfer = next(tool for tool in registry.advertised() if tool['name'] == 'nv_pbx_transfer_v3')
    for guidance in (registry.transfer_confirmation_context(), await registry.routing_context(), transfer['description']):
        assert 'name the person and give the reason in the same turn' in guidance
        assert 'Look up the person by name and carry the reason through delegation' in guidance
        assert 'Ask for the reason only when it is missing' in guidance
    await registry.invoke('lookup', 'nv_pbx_find_destinations_v1', {'query': 'Alice'})
    await registry.invoke('transfer', 'nv_pbx_transfer_v3', {
        'destination_id': 'extension:203', 'confirmed': True, 'reason': 'about a quote',
    })
    controller.transfer.assert_awaited_once_with('extension:203', reason='about a quote')


@pytest.mark.asyncio
async def test_return_missed_call_by_reference_starts_private_consultation():
    from voice_agent.recent_callers import RecentCallerResolver
    from voice_agent.runtime import Transfer
    from voice_agent.tools import ToolRegistry
    runtime, storage, _, call, _ = await prepared()
    try:
        # A recent contact is permitted even when direct dialling is off.
        call.snapshot['tool_bindings'][1]['config']['extensions_enabled'] = False
        scope = (call.session_id, call.snapshot['agent_id'], call.snapshot['workflow_version'])
        call.recent = RecentCallerResolver(call.snapshot, '5550100',
            lambda number, days: [{'destination_id': 'extension:203', 'called_at': datetime.now(timezone.utc)}], scope)
        registry = ToolRegistry(call.snapshot, storage.routing_targets, Transfer(runtime, call), recent=call.recent)
        context = registry.recent_callback_context()
        assert 'only when the caller says they missed the call and are calling back' in context
        assert 'reconnecting after an answered call, use the caller’s stated reason or ask for it if required and missing' in context
        result = await registry.invoke('recent', 'nv_pbx_find_recent_callers_v1', {})
        ref = result['candidates'][0]['candidate_ref']
        args = {'candidate_ref': ref, 'reason': 'Returning a missed call'}
        assert await registry.invoke('pending', 'nv_pbx_transfer_v3', args) == {'error': 'confirmation_required'}
        assert call.consultation is None
        result = await registry.invoke('confirmed', 'nv_pbx_transfer_v3', dict(args, confirmed=True))
        assert result['outcome'] == 'consulting'
        assert call.consultation.destination == 'extension:203'
        assert call.consultation.candidate == ref
    finally:
        await runtime.finish(call, 'completed')


@pytest.mark.asyncio
async def test_explicit_chat_acceptance_cannot_become_a_caller_question():
    from voice_agent.consultation_transport import ChatConversation
    conversation = ChatConversation(dict(publication('consultation'), chat_model='synthetic-text-model'),
                                    {'provider':'openai'}, None)
    conversation._complete = AsyncMock()
    for command in ('Accetta', ' ACCETTO ', 'Accept', 'I accept'):
        assert await conversation.reply(command) == {'decision': 'accept', 'text': ''}
        assert await conversation.reply_or_decline(command) is None
    conversation._complete.assert_not_awaited()
    for text in ('Accetta?', 'Non accetto', '“Accetta”', 'Accetto se è urgente'):
        await conversation.reply(text)
        conversation._complete.assert_awaited_with(text)


async def prepared(phone=True,chat=False):
    runtime,storage,controller,_=fixtures()
    call=await admit(runtime)
    call.snapshot=publication()
    call.snapshot['tool_bindings'][1]['config'].update(extensions_enabled=True,extension_allowlist=['extension:203'])
    call.snapshot['consultation'].update(mode='attended',phone=phone,chat=chat,assistant_id='internal')
    call.assistant_snapshot=publication('consultation')
    call.assistant_binding={'provider':'openai','api_key':'synthetic'}
    call.adapter=SimpleNamespace(consultation_say=AsyncMock(),close=AsyncMock())
    call.bridge_id='caller-only-bridge'
    call.media_connected=True
    client=SimpleNamespace(recipient=AsyncMock(return_value=recipient()),send=AsyncMock(return_value='a'*32),replies=AsyncMock(return_value=[]),close_attempt=AsyncMock())
    runtime.consultations=Consultations(runtime,client)
    return runtime,storage,controller,call,client


@pytest.mark.asyncio
async def test_internal_admission_is_rejected_before_provider_usage():
    runtime,storage,controller,_=fixtures()
    storage.snapshot.return_value=publication('consultation')
    await runtime.admit({'id':'untrusted','dialplan':{'context':'voice-agent-basic_voice'}},'basic_voice')
    storage.binding.assert_not_called();storage.admit.assert_not_called()
    controller.originate_local.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize(('status', 'body', 'expected'), [
    (404, '{"error":"recipient_not_found"}', 'consultation_recipient_profile'),
    (404, '', 'consultation_presence_failed'),
    (503, '{"error":"recipient_unavailable"}', 'consultation_presence_failed'),
])
async def test_recipient_lookup_failure_reaches_activity_only(monkeypatch, status, body, expected):
    from aiohttp import web
    from aiohttp.test_utils import TestServer

    runtime, _, controller, call, _ = await prepared()
    async def lookup(request):
        return web.Response(status=status, text=body)
    app = web.Application()
    app.router.add_get('/v1/recipients/203', lookup)
    try:
        async with TestServer(app) as service:
            monkeypatch.setenv('VOICE_AGENT_RECIPIENT_URL', str(service.make_url('')).rstrip('/'))
            monkeypatch.setenv('VOICE_AGENT_RECIPIENT_TOKEN', 't' * 32)
            runtime.consultations.client = ConsultationClient()
            assert await runtime.consultations.start(call, 'extension:203', 'reason') == {'outcome': 'unavailable'}
        events = [e for e in runtime.monitoring.pending.values() if e['event_type'] == 'consultation_unavailable']
        assert [(e['destination_id'], e['error_code']) for e in events] == [('extension:203', expected)]
        controller.originate_consult.assert_not_awaited()
    finally:
        await runtime.finish(call, 'completed')


@pytest.mark.asyncio
async def test_grants_recipient_overlap_and_no_automatic_same_person_retry():
    runtime,storage,controller,call,client=await prepared()
    coordinator=runtime.consultations
    try:
        assert await coordinator.start(call,'extension:204','reason')=={'error':'destination_denied'}
        client.recipient.assert_not_awaited()
        assert (await coordinator.start(call,'extension:203','reason'))['outcome']=='consulting'
        c=call.consultation
        assert (await coordinator.start(call,'extension:203','reason'))['outcome']=='unavailable'
        await coordinator.cleanup(c)
        assert (await coordinator.start(call,'extension:203','reason'))['outcome']=='unavailable'
        controller.originate_consult.assert_not_awaited()
    finally:await runtime.finish(call,'completed')


@pytest.mark.asyncio
@pytest.mark.parametrize('presence',['dnd','busy','ringing','offline','voicemail','cellphone','callforward'])
async def test_unavailable_presence_never_rings_or_blind_transfers(presence):
    runtime,storage,controller,call,client=await prepared()
    client.recipient.return_value['effective_presence']=presence
    try:
        await runtime.consultations.start(call,'extension:203','reason')
        c=call.consultation
        await runtime.consultations.begin(call)
        await c.task
        controller.originate_consult.assert_not_awaited()
        controller.continue_channel.assert_not_awaited()
        assert not call.terminal and call.consultation is None
        controller.remove_from_bridge.assert_awaited_with('caller-only-bridge',[call.caller_id])
        controller.add_to_bridge.assert_awaited_with('caller-only-bridge',[call.caller_id])
    finally:await runtime.finish(call,'completed')


class Phone:
    rings=0
    decision='decline'
    def __init__(self,runtime,coordinator,c):
        self.c=c;self.channel='answered-colleague';self.answered=True;self.private=None
        self.detach=AsyncMock();self.close=AsyncMock();self.answer=AsyncMock()
    async def ring(self,seconds,connect_only=False):
        type(self).rings+=1
        assert 0<seconds<=20
        if not connect_only:self.c.responses.put_nowait({'decision':self.decision,'text':''})
        return True


@pytest.mark.asyncio
async def test_decline_is_terminal_and_does_not_fall_back_to_chat():
    runtime,storage,controller,call,client=await prepared(chat=True)
    client.recipient.return_value['chat_allowed'] = False
    runtime.consultations.phone_factory=Phone;Phone.decision='decline';Phone.rings=0
    try:
        await runtime.consultations.start(call,'extension:203','reason')
        c=call.consultation;await runtime.consultations.begin(call);await c.task
        assert c.state=='declined' and Phone.rings==1
        client.send.assert_not_awaited()
        assert not call.terminal
    finally:await runtime.finish(call,'completed')


@pytest.mark.asyncio
async def test_phone_acceptance_requires_same_native_bridge_and_both_releases_without_redial():
    runtime,storage,controller,call,client=await prepared()
    runtime.consultations.phone_factory=Phone;Phone.decision='accept';Phone.rings=0
    async def handoff(c,channel, *, before_release):
        await before_release()
        assert channel=='answered-colleague'
        c.released={call.caller_id,channel}
        controller.list_bridges.return_value=[{'bridge_class':'basic','channels':[call.caller_id,channel]}]
    controller.native_handoff.side_effect=handoff
    try:
        await runtime.consultations.start(call,'extension:203','reason')
        c=call.consultation;await runtime.consultations.begin(call);await c.task
        assert c.transferred and Phone.rings==1 and call.terminal
        controller.native_handoff.assert_awaited_once()
        controller.hangup.assert_awaited_once_with(call.leg_id)
        assert not runtime.consultations.recipients
    finally:await runtime.finish(call,'completed')


@pytest.mark.asyncio
async def test_one_clarification_answer_keeps_original_deadline_and_private_role():
    runtime,storage,controller,call,client=await prepared()
    try:
        await runtime.consultations.start(call,'extension:203','reason')
        c=call.consultation;c.deadline=time.monotonic()+5;c.state='phone'
        c.phone=Phone(runtime,runtime.consultations,c)
        original=c.deadline
        tools=PrivateTools(runtime.consultations,c)
        assert [t['name'] for t in tools.advertised()]==['nv_consultation_decide_v1']
        assert await tools.invoke('bad','pbx.transfer',{})=={'error':'tool_denied'}
        task=asyncio.create_task(runtime.consultations.decision(c,{'decision':'question','text':'Which document?'}))
        for _ in range(30):
            if c.state=='clarification':break
            await asyncio.sleep(.001)
        assert await runtime.consultations.answer(call,'The signed copy.')=={'outcome':'answer_submitted'}
        await task
        assert c.deadline==original and c.clarified
        c.phone.answer.assert_awaited_once_with('The signed copy.')
        assert await runtime.consultations.submit(c,'question','Again?','phone')=={'error':'clarification_limit'}
        assert await runtime.consultations.answer(call,'Late')=={'error':'consultation_unavailable'}
        assert await runtime.consultations.submit(c,'accept','','chat')=={'error':'consultation_unavailable'}
    finally:await runtime.finish(call,'completed')


@pytest.mark.asyncio
@pytest.mark.parametrize('available', [False, True])
async def test_chat_acceptance_during_clarification_restores_hold_for_reconfirmation(available):
    runtime, _, controller, call, client = await prepared(phone=False, chat=True)
    coordinator = runtime.consultations
    coordinator.phone = AsyncMock()
    try:
        await coordinator.start(call, 'extension:203', 'reason')
        c = call.consultation
        c.state = 'chat'
        await coordinator.hold(c, True)
        task = asyncio.create_task(coordinator.decision(c, {'decision': 'question', 'text': 'Which document?'}))
        try:
            async with asyncio.timeout(1):
                while c.state != 'clarification' or c.held:
                    await asyncio.sleep(.001)
            c.chat_reconfirm = True
            if not available:
                client.recipient.return_value['effective_presence'] = 'dnd'
            assert await coordinator.submit(c, 'accept', '', 'chat') == {'outcome': 'decision_submitted'}
            assert not await asyncio.wait_for(task, 1)
        finally:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        assert c.state == 'chat' and c.held and c.waiting_available
        assert c.clarification.cancelled()
        controller.remove_from_bridge.assert_awaited_with(call.bridge_id, [call.caller_id])
        controller.moh.assert_awaited_with(call.caller_id, True)
        coordinator.phone.assert_not_awaited()
    finally:
        await runtime.finish(call, 'completed')


@pytest.mark.asyncio
async def test_shared_deadline_and_component_failure_preserve_caller():
    runtime,storage,controller,call,client=await prepared()
    call.deadline=time.monotonic()+.02
    class Stalled(Phone):
        async def ring(self,*args):await asyncio.Event().wait()
    runtime.consultations.phone_factory=Stalled
    try:
        await runtime.consultations.start(call,'extension:203','reason')
        c=call.consultation;await runtime.consultations.begin(call);await c.task
        assert c.state=='timed_out' and not call.terminal
        assert not runtime.consultations.recipients and call.consultation is None
    finally:await runtime.finish(call,'completed')


@pytest.mark.parametrize('url',['https://127.0.0.1:3','http://example.org:3','http://127.0.0.1:3/path','http://user@127.0.0.1:3','http://127.0.0.1:3?token=secret'])
def test_private_transports_reject_nonlocal_or_injected_urls(url):
    with pytest.raises(ValueError):private_url(url)


@pytest.mark.asyncio
@pytest.mark.parametrize('failure', ['capacity', 'opening', 'not_sent', 'permission', 'uncertain', 'busy'])
async def test_phone_fallback_requires_confirmed_non_delivery_and_idle_recipient(monkeypatch, failure):
    from voice_agent.consultation_transport import ChatConversation, ConsultationNotSent
    runtime, _, _, call, client = await prepared(chat=True)
    coordinator = runtime.consultations
    call.assistant_snapshot['chat_model'] = 'synthetic-text-model'
    monkeypatch.setattr(ChatConversation, 'opening', AsyncMock(return_value='Accept?'))
    class FallbackPhone(Phone):
        decision = 'decline'
        rings = 0
    coordinator.phone_factory = FallbackPhone
    try:
        await coordinator.start(call, 'extension:203', 'reason')
        c = call.consultation
        if failure == 'capacity':
            monkeypatch.setattr(runtime, 'capacity_available', lambda channel: channel != 'chat')
        elif failure == 'opening':
            ChatConversation.opening.side_effect = TimeoutError
        elif failure == 'permission':
            client.recipient.return_value = dict(recipient(), chat_allowed=False)
        elif failure == 'uncertain':
            client.send.side_effect = TimeoutError
        else:
            client.send.side_effect = ConsultationNotSent
            if failure == 'busy':
                client.recipient.return_value = dict(recipient(), effective_presence='busy')
        await coordinator.begin(call)
        await asyncio.wait_for(c.task, 3)
        expected = {'uncertain': 'timed_out', 'busy': 'failed'}.get(failure, 'declined')
        assert c.state == expected
        assert FallbackPhone.rings == (expected == 'declined')
        assert client.send.await_count == (failure in ('not_sent', 'uncertain', 'busy'))
        client.replies.assert_not_awaited()
    finally:
        await runtime.finish(call, 'completed')


@pytest.mark.asyncio
async def test_late_phone_answer_allows_clarification_past_chat_deadline(monkeypatch):
    from voice_agent.consultation_transport import ChatConversation
    runtime, _, _, call, client = await prepared(chat=True)
    coordinator = runtime.consultations
    call.assistant_snapshot['chat_model'] = 'synthetic-text-model'
    monkeypatch.setattr('voice_agent.consultation.CHAT_REPLY_SECONDS', .01)
    monkeypatch.setattr(ChatConversation, 'opening', AsyncMock(return_value='Accept?'))
    call.deadline = time.monotonic() + 10

    answer = AsyncMock(side_effect=lambda text: c.responses.put_nowait({'decision':'decline'}))

    class LatePhone(Phone):
        decision = 'question'
        async def ring(self, seconds, connect_only=False):
            self.answer = answer
            await asyncio.sleep(original - time.monotonic() + .02)
            return await super().ring(seconds, connect_only)

    async def say(instruction, data=None, **kwargs):
        if data and 'question' in data:
            await coordinator.answer(call, 'The signed copy.')

    coordinator.phone_factory = LatePhone
    call.adapter.consultation_say.side_effect = say
    try:
        await coordinator.start(call, 'extension:203', 'reason')
        c = call.consultation
        original = c.deadline = time.monotonic() + .5
        await coordinator.begin(call)
        await asyncio.wait_for(c.task, 3)
        assert c.state == 'declined' and c.deadline == call.deadline
        answer.assert_awaited_once_with('The signed copy.')
    finally:
        await runtime.finish(call, 'completed')


@pytest.mark.asyncio
@pytest.mark.parametrize('case, outcome, rings', [
    ('silent', 'declined', 1), ('no_answer', 'unavailable', 1),
    ('provider_failure', 'unavailable', 1), ('reply', 'declined', 0),
    ('busy', 'declined', 0), ('undecided', 'declined', 0),
    ('slow_poll', 'declined', 0), ('busy_at_send', 'declined', 0),
    ('online_at_send', 'declined', 1),
])
async def test_chat_before_phone(monkeypatch, case, outcome, rings):
    from voice_agent.consultation_transport import ChatConversation
    runtime, _, _, call, client = await prepared(chat=True)
    coordinator = runtime.consultations
    call.assistant_snapshot['chat_model'] = 'synthetic-text-model'
    monkeypatch.setattr('voice_agent.consultation.CHAT_REPLY_SECONDS', .05)
    monkeypatch.setattr(ChatConversation, 'opening', AsyncMock(return_value='Accept?'))
    monkeypatch.setattr(ChatConversation, 'reply', AsyncMock(return_value={'decision':'decline','text':''}))
    if case in ('busy_at_send', 'online_at_send'):
        initial = 'online' if case == 'busy_at_send' else 'busy'
        client.recipient.return_value['effective_presence'] = initial
        async def opening(self):
            presence = 'busy' if case == 'busy_at_send' else 'online'
            client.recipient.return_value = dict(recipient(), effective_presence=presence)
            return 'Accept?'
        monkeypatch.setattr(ChatConversation, 'opening', opening)
    if case == 'undecided':
        ChatConversation.reply.side_effect = [None, {'decision':'decline','text':''}]
    async def replies(room):
        if case == 'slow_poll' and client.replies.await_count == 1:
            await asyncio.sleep(.075)
            return []
        if case in ('slow_poll', 'busy_at_send', 'online_at_send'):
            client.recipient.return_value = recipient()
            if case == 'slow_poll' or client.replies.await_count >= 3:
                return [{'id':'1', 'text':'No'}]
        if case == 'undecided':
            if client.replies.await_count == 1:
                return [{'id':'1', 'text':'One moment'}]
            if client.replies.await_count >= 3:
                return [{'id':'2', 'text':'No'}]
        if case == 'busy':
            client.recipient.return_value['effective_presence'] = 'busy'
        if case == 'reply' or (case == 'busy' and client.replies.await_count > 2):
            return [{'id':'1', 'text':'No'}]
        return []
    client.replies.side_effect = replies
    class FallbackPhone(Phone):
        decision = 'decline'
        rings = 0
        async def ring(self, *args):
            client.close_attempt.assert_awaited_once()
            assert client.replies.await_count >= 2
            if case in ('no_answer', 'provider_failure'):
                type(self).rings += 1
                if case == 'provider_failure':
                    raise RuntimeError('synthetic provider outage')
                return False
            return await super().ring(*args)
    coordinator.phone_factory = FallbackPhone
    try:
        await coordinator.start(call,'extension:203','reason')
        c = call.consultation
        await coordinator.begin(call)
        await asyncio.wait_for(c.task, 3)
        assert c.state == outcome and not call.terminal
        assert FallbackPhone.rings == rings
        client.send.assert_awaited_once()
        assert not coordinator.recipients
    finally:
        await runtime.finish(call,'completed')


@pytest.mark.asyncio
@pytest.mark.parametrize('presence, language, cue', [
    ('dnd', 'it', 'Non disturbare'), ('busy', 'it', 'termina quella in corso'),
    ('dnd', 'en', 'DND'), ('busy', 'en', 'another call'), ('offline', 'it', 'non posso chiamarti'),
])
async def test_chat_acceptance_requires_new_available_state_before_ringing(presence, language, cue):
    runtime,storage,controller,call,client=await prepared(phone=False,chat=True)
    coordinator=runtime.consultations
    try:
        await coordinator.start(call,'extension:203','reason')
        c=call.consultation;c.deadline=time.monotonic()+5;c.state='chat'
        client.recipient.return_value['effective_presence'] = presence
        call.assistant_snapshot['conversation']['language'] = language
        coordinator.phone=AsyncMock()
        assert not await coordinator.decision(c,{'decision':'accept','text':''})
        coordinator.phone.assert_not_awaited()
        client.send.assert_awaited_once()
        assert c.state=='chat' and not call.terminal
        prompt = client.send.await_args.args[1]
        assert cue in prompt and '#' not in prompt
        assert ('Non disturbare' in prompt or 'DND' in prompt) == (presence == 'dnd')
        client.close_attempt.assert_not_awaited()
        client.recipient.return_value['effective_presence']='online'
        # An acceptance in flight before the new prompt must not trigger a ring.
        assert not await coordinator.decision(c,{'decision':'accept','text':''})
        coordinator.phone.assert_not_awaited()
        conversation = SimpleNamespace(messages=[{'role':'user','content':'Accetto'}])
        await coordinator.check_available(c, conversation)
        assert not c.waiting_available and client.send.await_count == 2
        assert conversation.messages == [{'role':'assistant','content':client.send.await_args.args[1]}]
        await coordinator.decision(c,{'decision':'accept','text':''})
        coordinator.phone.assert_awaited_once_with(c,connect_only=True)
        client.close_attempt.assert_awaited_once_with(c)
    finally:await runtime.finish(call,'completed')


@pytest.mark.asyncio
async def test_dnd_interval_between_two_chat_polls_invalidates_acceptance():
    runtime, storage, controller, call, client = await prepared(phone=False, chat=True)
    coordinator = runtime.consultations
    try:
        await coordinator.start(call, 'extension:203', 'reason')
        c = call.consultation
        c.state, c.watching_dnd = 'chat', True
        coordinator.phone = AsyncMock()
        async def change(extension, state):
            await runtime.event({'type': 'DeviceStateChanged',
                                 'device_state': {'name': 'Custom:DND' + extension, 'state': state}})
        await change('204', 'BUSY')
        assert not c.chat_reconfirm
        await change('203', 'BUSY')
        await change('203', 'NOT_INUSE')
        assert not await coordinator.decision(c, {'decision': 'accept'})
        coordinator.phone.assert_not_awaited()
        await coordinator.check_available(c, SimpleNamespace(messages=[]))
        client.send.assert_awaited_once()
        await coordinator.decision(c, {'decision': 'accept'})
        coordinator.phone.assert_awaited_once_with(c, connect_only=True)
    finally:
        await runtime.finish(call, 'completed')


@pytest.mark.asyncio
@pytest.mark.parametrize('when', ['ring', 'detach', 'preparation', 'colleague_release', 'unchanged'])
async def test_chat_acceptance_rechecks_permission_before_handoff(when):
    from voice_agent.ari import AriController

    runtime, _, controller, call, client = await prepared(phone=False, chat=True)
    coordinator = runtime.consultations
    controller.observing_devices = True
    ari = AriController('http://127.0.0.1:8088', 'test', 'synthetic')
    ari.request = AsyncMock(return_value={'state': 'Up', 'name': 'Local/203@voice-agent-consult-00000001;1'})
    ari.subscribe_channel = AsyncMock()
    ari.continue_channel = AsyncMock()
    ari.set_variable = AsyncMock()
    controller.native_handoff.side_effect = ari.native_handoff
    controller.handoff_state.return_value = 'caller_owned'
    try:
        await coordinator.start(call, 'extension:203', 'reason')
        c = call.consultation
        c.state, c.chat_opened, c.chat_started, c.watching_dnd = 'chat', True, True, True
        phone = Phone(runtime, coordinator, c)
        coordinator.phone_factory = lambda *args: phone
        async def revoke(*args):
            client.recipient.return_value['chat_allowed'] = False
            return True

        async def change_dnd():
            for state in ('BUSY', 'UNAVAILABLE'):
                await runtime.event({'type': 'DeviceStateChanged',
                                     'device_state': {'name': 'Custom:DND203', 'state': state}})

        async def set_variable(channel, name, value):
            if when == 'preparation' and channel == phone.channel and name == 'VOICE_AGENT_HANDOFF_PEER_ID':
                await change_dnd()

        async def continue_channel(channel, target):
            c.released.add(channel)
            if when == 'colleague_release':
                await change_dnd()
            if channel == call.caller_id:
                controller.list_bridges.return_value = [{'bridge_class': 'basic', 'channels': list(c.released)}]

        ari.set_variable.side_effect = set_variable
        ari.continue_channel.side_effect = continue_channel
        if when == 'ring':
            phone.ring = AsyncMock(side_effect=revoke)
        elif when == 'detach':
            phone.detach.side_effect = revoke
        await asyncio.wait_for(coordinator.decision(c, {'decision': 'accept'}), 2)
        if when == 'unchanged':
            controller.native_handoff.assert_awaited_once()
            assert c.transferred
        else:
            released = [args.args[0] for args in ari.continue_channel.await_args_list]
            assert released == ([phone.channel] if when == 'colleague_release' else [])
            assert c.state == 'unavailable' and not call.terminal
            phone.close.assert_awaited()
    finally:
        await runtime.finish(call, 'completed')


@pytest.mark.asyncio
@pytest.mark.parametrize(('decision', 'outcome'), [('decline', 'declined'), ('reply', 'replied')])
async def test_chat_reconfirmation_keeps_pending_non_acceptance(monkeypatch, decision, outcome):
    from voice_agent.consultation_transport import ChatConversation

    runtime, _, _, call, client = await prepared(phone=False, chat=True)
    coordinator = runtime.consultations
    coordinator.phone = AsyncMock()
    call.assistant_snapshot['chat_model'] = 'synthetic-text-model'
    monkeypatch.setattr(ChatConversation, 'opening', AsyncMock(return_value='Vuoi accettare?'))
    complete = AsyncMock(side_effect=[
        {'decision': 'accept', 'text': ''},
        None,
        {'decision': 'accept', 'text': ''},
        {'decision': decision, 'text': 'A message for the caller'},
    ])
    client.replies.side_effect = [
        [{'id': '1', 'text': 'Passami pure la chiamata'}],
        [{'id': '2', 'text': 'Ambiguous reply'}],
        [{'id': '3', 'text': 'Passami pure la chiamata', 'before_prompt': True}],
        [{'id': '4', 'text': 'A message', 'before_prompt': True}],
    ]

    async def send(c, body, *, preserve_replies=False):
        if c.waiting_available:
            assert preserve_replies

    async def interpret(*args, **kwargs):
        response = await complete(*args, **kwargs)
        if response is None:
            client.recipient.return_value['effective_presence'] = 'online'
        return response

    monkeypatch.setattr(ChatConversation, '_complete', interpret)

    client.send.side_effect = send
    try:
        await coordinator.start(call, 'extension:203', 'reason')
        client.recipient.return_value['effective_presence'] = 'dnd'
        c = call.consultation
        await coordinator.begin(call)
        await asyncio.wait_for(c.task, 5)
        assert c.state == outcome
        assert client.send.await_count == 3
        assert complete.await_args_list[1].kwargs == {'reply_or_decline': True}
        assert complete.await_args_list[2].kwargs == {'reply_or_decline': True}
        coordinator.phone.assert_not_awaited()
    finally:
        await runtime.finish(call, 'completed')


@pytest.mark.asyncio
async def test_chat_acceptance_in_inference_expires_when_clarification_answer_posts(monkeypatch):
    from voice_agent.consultation_transport import ChatConversation

    runtime, _, _, call, client = await prepared(phone=False, chat=True)
    coordinator = runtime.consultations
    coordinator.phone = AsyncMock()
    call.assistant_snapshot['chat_model'] = 'synthetic-text-model'
    monkeypatch.setattr(ChatConversation, 'opening', AsyncMock(return_value='Would you like to accept?'))
    accept_inference = asyncio.Event()
    answer_posted = asyncio.Event()

    async def interpret(self, text):
        if text == 'Which document?':
            return {'decision': 'question', 'text': text}
        if text == 'Accept':
            accept_inference.set()
            await answer_posted.wait()
            return {'decision': 'accept', 'text': ''}
        return {'decision': 'decline', 'text': ''}

    async def send(c, body, **kwargs):
        if body.endswith('The signed copy.'):
            answer_posted.set()

    monkeypatch.setattr(ChatConversation, 'reply', interpret)
    client.send.side_effect = send
    client.replies.side_effect = [
        [{'id': '1', 'text': 'Which document?'}],
        [{'id': '2', 'text': 'Accept'}],
        [{'id': '3', 'text': 'Decline'}],
    ]
    try:
        await coordinator.start(call, 'extension:203', 'reason')
        c = call.consultation
        await coordinator.begin(call)
        await asyncio.wait_for(accept_inference.wait(), 4)
        assert await coordinator.answer(call, 'The signed copy.') == {'outcome': 'answer_submitted'}
        await asyncio.wait_for(c.task, 4)
        assert c.state == 'declined'
        coordinator.phone.assert_not_awaited()
    finally:
        await runtime.finish(call, 'completed')


@pytest.mark.asyncio
async def test_chat_reply_poll_waits_for_clarification_post(monkeypatch):
    from voice_agent.consultation_transport import ChatConversation

    runtime, _, _, call, client = await prepared(phone=False, chat=True)
    coordinator = runtime.consultations
    call.assistant_snapshot['chat_model'] = 'synthetic-text-model'
    monkeypatch.setattr(ChatConversation, 'opening', AsyncMock(return_value='Would you like to accept?'))
    monkeypatch.setattr(ChatConversation, 'reply', AsyncMock(side_effect=[
        {'decision': 'question', 'text': 'Which document?'},
        {'decision': 'decline', 'text': ''},
    ]))
    question_asked = asyncio.Event()
    allow_post = asyncio.Event()
    next_poll = asyncio.Event()

    async def say(instruction, data=None, **kwargs):
        if data and 'question' in data:
            question_asked.set()

    async def send(c, body, **kwargs):
        if body.endswith('The signed copy.'):
            await allow_post.wait()

    async def check_available(c, conversation):
        if client.replies.await_count:
            next_poll.set()

    call.adapter.consultation_say.side_effect = say
    client.send.side_effect = send
    coordinator.check_available = check_available
    client.replies.side_effect = [
        [{'id': '1', 'text': 'Which document?'}],
        [{'id': '2', 'text': 'Decline'}],
    ]
    try:
        await coordinator.start(call, 'extension:203', 'reason')
        c = call.consultation
        await coordinator.begin(call)
        await asyncio.wait_for(question_asked.wait(), 4)
        assert await coordinator.answer(call, 'The signed copy.') == {'outcome': 'answer_submitted'}
        await asyncio.wait_for(next_poll.wait(), 4)
        assert client.send.await_count == 2
        assert client.replies.await_count == 1
        allow_post.set()
        await asyncio.wait_for(c.task, 4)
        assert c.state == 'declined'
    finally:
        await runtime.finish(call, 'completed')


@pytest.mark.asyncio
@pytest.mark.parametrize('decision', ['accept', 'decline', 'reply'])
async def test_chat_revocation_during_model_inference(monkeypatch, decision):
    from voice_agent.consultation_transport import ChatConversation
    runtime, storage, controller, call, client = await prepared(phone=False, chat=True)
    coordinator = runtime.consultations
    coordinator.phone = AsyncMock()
    call.assistant_snapshot['chat_model'] = 'synthetic-text-model'
    client.replies.return_value = [{'id': '1', 'text': 'synthetic'}]
    async def interpret(self, text):
        client.recipient.return_value['chat_allowed'] = False
        return {'decision': decision, 'text': 'secret reply'}
    monkeypatch.setattr(ChatConversation, 'opening', AsyncMock(return_value='Vuoi accettare?'))
    monkeypatch.setattr(ChatConversation, 'reply', interpret)
    try:
        await coordinator.start(call, 'extension:203', 'reason')
        c = call.consultation
        await coordinator.begin(call)
        await asyncio.wait_for(c.task, 3)
        assert c.state == 'failed' and not call.terminal
        assert 'secret reply' not in str(call.adapter.consultation_say.await_args_list)
        coordinator.phone.assert_not_awaited()
        client.close_attempt.assert_awaited_once_with(c)
        assert [x.args for x in controller.watch_dnd.await_args_list] == [('203', True), ('203', False)]
    finally:
        await runtime.finish(call, 'completed')


@pytest.mark.asyncio
async def test_phone_tool_rejects_acceptance_before_colleague_speech_and_duplicate_invocation():
    runtime,storage,controller,call,client=await prepared()
    try:
        await runtime.consultations.start(call,'extension:203','reason')
        c=call.consultation;c.deadline=time.monotonic()+5;c.state='phone'
        tools=PrivateTools(runtime.consultations,c)
        assert await tools.invoke('first','nv_consultation_decide_v1',{'decision':'accept','text':''})=={'error':'recipient_not_heard'}
        c.colleague_spoke=True
        assert await tools.invoke('first','nv_consultation_decide_v1',{'decision':'accept','text':''})=={'error':'duplicate_decision'}
        assert await tools.invoke('next','nv_consultation_decide_v1',{'decision':'accept','text':''})=={'outcome':'decision_submitted'}
    finally:await runtime.finish(call,'completed')


@pytest.mark.asyncio
async def test_capacity_includes_pending_public_admissions():
    runtime,storage,controller,call,client=await prepared()
    try:
        runtime.admitting={str(i) for i in range(31)}
        assert (await runtime.consultations.start(call,'extension:203','reason'))['outcome']=='unavailable'
        assert not runtime.consultations.recipients
    finally:await runtime.finish(call,'completed')


@pytest.mark.asyncio
@pytest.mark.parametrize('code', ['chat_model_required', 'chat_model_unsupported', 'chat_unavailable'])
async def test_chat_configuration_failures_reach_activity(code):
    runtime, storage, controller, call, client = await prepared(phone=False, chat=True)
    call.assistant_snapshot['chat_model'] = 'gpt-realtime' if code == 'chat_model_unsupported' else None
    if code == 'chat_unavailable':
        client.recipient.return_value['chat_allowed'] = False
    try:
        await runtime.consultations.start(call, 'extension:203', 'reason')
        consultation = call.consultation
        await runtime.consultations.begin(call)
        await consultation.task
        assert call.adapter.consultation_say.await_args.args[1]['failure_reason'] == code
        assert any(event['event_type'] == 'consultation_failed' and event['error_code'] == code
                   for event in runtime.monitoring.pending.values())
        client.send.assert_not_awaited()
    finally:
        await runtime.finish(call, 'completed')


@pytest.mark.asyncio
async def test_full_consultation_capacity_leaves_caller_connected(monkeypatch):
    monkeypatch.setenv('VOICE_AGENT_LIVE_WS_MAX_CALLS', '1')
    runtime, storage, controller, call, client = await prepared()
    call.binding['adapter'] = call.assistant_binding['adapter'] = 'live_ws'
    try:
        await runtime.consultations.start(call, 'extension:203', 'reason')
        consultation = call.consultation
        await runtime.consultations.begin(call)
        await consultation.task
        controller.originate_consult.assert_not_awaited()
        controller.hangup.assert_not_awaited()
        controller.continue_channel.assert_not_awaited()
        controller.add_to_bridge.assert_awaited_with(call.bridge_id, [call.caller_id])
        report = call.adapter.consultation_say.await_args.args[1]
        assert report['failure_reason'] == 'capacity_exceeded'
        assert not call.terminal and call.consultation is None
    finally:
        await runtime.finish(call, 'completed')


@pytest.mark.asyncio
async def test_phone_reserves_capacity_while_ringing_and_releases_on_cancellation(monkeypatch):
    from voice_agent.consultation_phone import PhoneConsultation
    monkeypatch.setenv('VOICE_AGENT_LIVE_WS_MAX_CALLS', '2')
    runtime, storage, controller, call, client = await prepared()
    call.binding['adapter'] = call.assistant_binding['adapter'] = 'live_ws'
    entered = asyncio.Event()

    async def originating(*args, **kwargs):
        entered.set()

    controller.originate_consult.side_effect = originating
    try:
        await runtime.consultations.start(call, 'extension:203', 'reason')
        consultation = call.consultation
        consultation.deadline = time.monotonic() + 5
        phone = PhoneConsultation(runtime, runtime.consultations, consultation)
        consultation.phone = phone
        ringing = asyncio.create_task(phone.ring(5))
        try:
            await asyncio.wait_for(entered.wait(), 1)
            assert not runtime.capacity_available('live_ws')
        finally:
            ringing.cancel()
            await asyncio.gather(ringing, return_exceptions=True)
        assert runtime.capacity_available('live_ws')
    finally:
        await runtime.finish(call, 'completed')


@pytest.mark.asyncio
async def test_uncertain_native_release_never_resumes_or_hangs_up_human_legs():
    runtime,storage,controller,call,client=await prepared()
    coordinator=runtime.consultations
    try:
        await coordinator.start(call,'extension:203','reason')
        c=call.consultation;c.deadline=time.monotonic()+5;c.state='phone';c.phone=Phone(runtime,coordinator,c)
        async def uncertain(c,channel, *, before_release):
            c.native_started=True
            raise RuntimeError('connection lost after release')
        controller.native_handoff.side_effect=uncertain
        with pytest.raises(RuntimeError):await coordinator.connect(c)
        assert c.uncertain and call.terminal
        assert all(args.args[0] not in (call.caller_id,c.phone.channel) for args in controller.hangup.await_args_list)
        controller.continue_channel.assert_not_awaited()
        controller.add_to_bridge.assert_not_awaited()
    finally:await runtime.finish(call,'completed')


@pytest.mark.asyncio
@pytest.mark.parametrize('context',['voice-agent-consult','stasis-voice-agent'])
async def test_restart_reconciles_only_persisted_owned_stasis_consultations(context):
    runtime,storage,controller,_=fixtures()
    storage.consultation_ownership.return_value={'old-session'}
    storage.media_ownership.return_value={}
    def channel(id,app='Stasis',name='Local/203@voice-agent-consult-00000001;1'):
        return {'id':id,'name':name,'dialplan':{'context':context,'app_name':app,'app_data':'voice-agent,consult,old-session,attempt'}}
    controller.list_channels.return_value=[channel('owned'),channel('human','Bridge'),channel('foreign'),channel('secondary',name='Local/203@voice-agent-consult-00000001;2')]
    async def variable(id,name):
        return {'AGENT_ROLE':'consult','AGENT_SESSION_ID':'old-session' if id!='foreign' else 'unowned','AGENT_CONSULT_ATTEMPT':'a'*32}.get(name)
    controller.get_variable.side_effect=variable
    await runtime.event({'type':'AgentAriConnected'})
    controller.hangup.assert_awaited_once_with('owned')
    controller.continue_channel.assert_not_awaited()


@pytest.mark.asyncio
async def test_primary_input_activity_is_content_free_and_silence_is_not_consent():
    from voice_agent.providers.live_primary import OpenAILiveWebSocketSession
    session=OpenAILiveWebSocketSession({'api_key':'synthetic'})
    session._send=AsyncMock()
    try:
        await session.send_audio(b'\xff'*160)
        assert not any(e['type']=='input_speech' for e in session._queue._queue)
        await session.send_audio(b'\x80'*160)
        signals=[e for e in session._queue._queue if e['type']=='input_speech']
        assert signals==[{'type':'input_speech'}]
    finally:await session.close()



@pytest.mark.asyncio
async def test_parent_cancellation_cannot_interrupt_owned_resource_cleanup():
    runtime,storage,controller,call,client=await prepared()
    coordinator=runtime.consultations
    release=asyncio.Event();entered=asyncio.Event()
    async def close(**kwargs):
        entered.set();await release.wait()
    try:
        await coordinator.start(call,'extension:203','reason')
        c=call.consultation;c.phone=Phone(runtime,coordinator,c);c.phone.close=close
        task=asyncio.create_task(coordinator.cleanup(c))
        await entered.wait();task.cancel();await asyncio.gather(task,return_exceptions=True)
        assert not c.cleanup_task.done()
        release.set();await coordinator.cleanup(c)
        assert call.consultation is None and not coordinator.recipients and c.cleanup_task.done()
    finally:
        release.set();await runtime.finish(call,'completed')



@pytest.mark.asyncio
async def test_active_consultation_blocks_competing_direct_queue_transfer():
    from voice_agent.runtime import Transfer
    runtime,storage,controller,call,client=await prepared()
    try:
        await runtime.consultations.start(call,'extension:203','reason')
        assert await Transfer(runtime,call).transfer('queue:600',reason='different path')=={'error':'transfer_unavailable'}
        controller.continue_channel.assert_not_awaited()
    finally:await runtime.finish(call,'completed')



@pytest.mark.asyncio
async def test_correlated_native_failure_rejoins_receptionist_media():
    runtime,storage,controller,call,client=await prepared()
    coordinator=runtime.consultations
    try:
        await coordinator.start(call,'extension:203','reason')
        c=call.consultation;c.deadline=time.monotonic()+5;c.state='phone';c.phone=Phone(runtime,coordinator,c)
        async def failed(c,channel, *, before_release):
            c.native_started=True;c.native_failure.set()
        controller.native_handoff.side_effect=failed
        await coordinator.connect(c)
        assert c.state=='unavailable' and not call.terminal and not c.releasing and not c.held
        controller.add_to_bridge.assert_awaited_once_with('caller-only-bridge',[call.caller_id])
        assert controller.set_variable.await_args.args[:2]==(call.caller_id,'TIMEOUT(absolute)')
        assert all(args.args[0] != call.caller_id for args in controller.hangup.await_args_list)
    finally:await runtime.finish(call,'completed')



@pytest.mark.asyncio
async def test_partial_native_preparation_unsubscribes_only_owned_channels():
    from voice_agent.ari import AriController
    runtime,storage,controller,call,client=await prepared()
    coordinator=runtime.consultations
    ari=AriController('http://127.0.0.1:8088','test','synthetic')
    ari.request=AsyncMock(return_value={'state':'Up','name':'Local/203@voice-agent-consult-00000001;1'})
    ari.subscribe_channel=AsyncMock(side_effect=[None,RuntimeError('synthetic disconnect')])
    ari.set_variable=AsyncMock()
    try:
        await coordinator.start(call,'extension:203','reason')
        c=call.consultation
        with pytest.raises(RuntimeError):
            await ari.native_handoff(c, 'answered-colleague', before_release=AsyncMock())
        assert c.subscriptions=={call.caller_id} and not c.native_started
        await coordinator.cleanup(c)
        controller.unsubscribe_channel.assert_awaited_once_with(call.caller_id)
    finally:await runtime.finish(call,'completed')



@pytest.mark.asyncio
async def test_failed_peer_release_recovers_only_when_caller_release_was_never_requested():
    runtime,storage,controller,call,client=await prepared()
    coordinator=runtime.consultations
    try:
        await coordinator.start(call,'extension:203','reason')
        c=call.consultation;c.deadline=time.monotonic()+5;c.state='phone';c.phone=Phone(runtime,coordinator,c)
        async def failed(c,channel, *, before_release):
            c.native_started=True
            raise RuntimeError('peer release acknowledgement lost')
        controller.native_handoff.side_effect=failed
        controller.handoff_state.return_value='caller_owned'
        await coordinator.connect(c)
        assert c.state=='unavailable' and not c.uncertain and not call.terminal
        controller.handoff_state.assert_awaited_once_with(c,'answered-colleague')
        controller.add_to_bridge.assert_awaited_once_with('caller-only-bridge',[call.caller_id])
    finally:await runtime.finish(call,'completed')



@pytest.mark.asyncio
@pytest.mark.parametrize('decision_before_reply',[False,True])
async def test_chat_opening_uses_internal_language_prompt_and_cannot_decide(monkeypatch,decision_before_reply):
    from voice_agent.consultation_transport import ChatConversation
    runtime,storage,controller,call,client=await prepared(chat=True)
    value=publication('consultation');value['chat_model']='synthetic-text-model';value['conversation']['language']='fr'
    value['conversation']['instructions']='Configured private assistant prompt.'
    value['conversation']['greeting']='Bienvenue chez Example.'
    captured=[]
    output={'role':'assistant','content':'Bonjour. Voulez-vous accepter cet appel ?'}
    if decision_before_reply:output['tool_calls']=[{'function':{'name':'nv_consultation_decide_v1','arguments':'{"decision":"accept","text":""}'}}]
    class Response:
        status=200
        content=SimpleNamespace(readexactly=AsyncMock(side_effect=asyncio.IncompleteReadError(json.dumps({'choices':[{'message':output}],'usage':{'prompt_tokens':10,'completion_tokens':5,'total_tokens':15}}).encode(),65537)))
        async def __aenter__(self):return self
        async def __aexit__(self,*args):pass
    class Session:
        def __init__(self,**kwargs):pass
        async def __aenter__(self):return self
        async def __aexit__(self,*args):pass
        def post(self,url,**kwargs):captured.append(kwargs['json']);return Response()
    monkeypatch.setattr('voice_agent.consultation_transport.aiohttp.ClientSession',Session)
    try:
        await runtime.consultations.start(call,'extension:203','A concise reason')
        c=call.consultation;c.deadline=time.monotonic()+5
        conversation=ChatConversation(value,{'provider':'openai','api_key':'synthetic'},c)
        if decision_before_reply:
            with pytest.raises(ValueError,match='invalid_chat_opening'):await conversation.opening()
        else:assert await conversation.opening()==output['content']
        assert captured[0]['model']=='synthetic-text-model' and 'tools' not in captured[0]
        assert 'Configured private assistant prompt.' in captured[0]['messages'][0]['content']
        assert 'configured language fr' in captured[0]['messages'][0]['content']
        assert value['conversation']['greeting'] not in captured[0]['messages'][0]['content']
        assert 'ask whether to accept the call, decline it or leave a message to relay' in captured[0]['messages'][1]['content']
        assert c.responses.empty() and c.state=='pending'
    finally:await runtime.finish(call,'completed')


@pytest.mark.asyncio
@pytest.mark.parametrize('language,name,expected', [
    ('it-IT', 'Marco', 'Ciao! Marco è in attesa'),
    ('it', '', 'Ciao! Una persona è in attesa'),
    ('en', 'Alice', 'Hello! Alice is waiting'),
])
async def test_chat_invitation_does_not_wait_for_text_provider(language, name, expected):
    from voice_agent.consultation_transport import ChatConversation
    profile = publication('consultation')
    profile['chat_model'] = 'synthetic-text-model'
    profile['conversation'].update(language=language, greeting='Welcome to Example.')
    c = SimpleNamespace(caller=SimpleNamespace(caller_name=name), reason='test ticket')
    conversation = ChatConversation(profile, {'provider':'openai'}, c)
    conversation._complete = AsyncMock(side_effect=TimeoutError)
    body = await conversation.opening()
    assert body.startswith(expected) and 'test ticket' in body and body.endswith('?')
    assert profile['conversation']['greeting'] not in body
    conversation._complete.assert_not_awaited()
    assert not conversation.messages


@pytest.mark.asyncio
@pytest.mark.parametrize('stage,language,outcome,offers_retry', [
    ('opening', 'fr', 'timed_out', True),
    ('connect', 'it-IT', 'failed', True),
    ('connect', 'en', 'failed', True),
    ('send', 'en', 'timed_out', False),
])
async def test_retry_only_after_pre_contact_failure_and_new_caller_turn(monkeypatch, stage, language, outcome, offers_retry):
    from aiohttp import ClientConnectorError
    from voice_agent.consultation_transport import ChatConversation
    from voice_agent.runtime import Transfer
    from voice_agent.tools import ToolRegistry
    runtime, storage, _, call, client = await prepared(phone=False, chat=True)
    call.binding['adapter'] = 'live_ws'
    call.assistant_snapshot['chat_model'] = 'synthetic-text-model'
    call.assistant_snapshot['conversation']['language'] = language
    call.tools = ToolRegistry(call.snapshot, storage.routing_targets, Transfer(runtime, call))
    args = {'destination_id':'extension:203', 'confirmed': True, 'reason':'Test'}
    async def request(key):
        return (await call.tools.invoke(key, 'nv_pbx_transfer_v3', args))['outcome']
    if stage == 'connect':
        transport = ConsultationClient()
        transport.request = AsyncMock(side_effect=ClientConnectorError(None, ConnectionRefusedError()))
        client.send.side_effect = transport.send
    elif stage == 'send':
        client.send.side_effect = TimeoutError
    else:
        monkeypatch.setattr(ChatConversation, 'opening', AsyncMock(side_effect=TimeoutError))
    try:
        assert await request('first') == 'consulting'
        first = call.consultation
        await runtime.consultations.begin(call)
        await first.task
        assert first.state == outcome
        if stage == 'connect':
            client.close_attempt.assert_not_awaited()
        elif stage == 'send':
            client.close_attempt.assert_awaited_once_with(first)
        retry_args = {'offer_ref': first.id, 'confirmed': True}
        async def respond(key, **overrides):
            return await call.tools.invoke(key, 'nv_consultation_retry_v1', {**retry_args, **overrides})
        assert await request('automatic') == 'unavailable'
        assert (await respond('same_turn'))['outcome'] == 'unavailable'
        runtime.observe(call, {'type':'input_speech'})
        if not offers_retry:
            assert await request('after_contact') == 'unavailable'
            assert (await respond('after_contact_retry'))['outcome'] == 'unavailable'
            return
        assert first.id == call.adapter.consultation_say.await_args.args[1]['offer_ref']
        assert await request('ordinary_transfer') == 'unavailable'
        assert (await respond('other_offer', offer_ref='0'*32))['outcome'] == 'unavailable'
        assert (await respond('not_confirmed', confirmed=False))['error'] == 'invalid_arguments'
        assert (await respond('changed_reason', reason='another matter'))['error'] == 'invalid_arguments'
        assert call.consultation is None
        storage.routing_targets.side_effect = TimeoutError
        assert (await respond('lookup_timeout'))['error'] == 'tool_unavailable'
        assert not call.terminal and call.consultation is None
        storage.routing_targets.side_effect = None
        client.recipient.return_value['recipient_id'] = 'changed'
        assert (await respond('other_person'))['outcome'] == 'unavailable'
        client.recipient.return_value['recipient_id'] = 'alice'
        assert (await respond('caller_retry'))['outcome'] == 'consulting'
        retry = call.consultation
        assert retry.id != first.id and retry.retry and retry.reason == first.reason
        await runtime.consultations.begin(call)
        await retry.task
        assert retry.state == outcome
        runtime.observe(call, {'type':'input_speech'})
        assert await request('repeat') == 'unavailable'
        assert (await respond('replayed'))['outcome'] == 'unavailable'
    finally:
        await runtime.finish(call, 'completed')


@pytest.mark.asyncio
@pytest.mark.parametrize('outcome', ['timed_out', 'failed'])
async def test_caller_can_retry_during_invitation_failure_report(monkeypatch, outcome):
    from voice_agent.consultation_transport import ChatConversation, ConsultationNotSent
    runtime, _, _, call, client = await prepared(phone=False, chat=True)
    call.binding['adapter'] = 'live_ws'
    call.assistant_snapshot['chat_model'] = 'synthetic-text-model'
    if outcome == 'timed_out':
        monkeypatch.setattr(ChatConversation, 'opening', AsyncMock(side_effect=TimeoutError))
    else:
        client.send.side_effect = ConsultationNotSent('private_service_unavailable')
    reporting = asyncio.Event()
    async def speak(instruction, data=None, **kwargs):
        if data is not None:
            reporting.set()
            await asyncio.Event().wait()
    call.adapter.consultation_say.side_effect = speak
    coordinator = runtime.consultations
    try:
        await coordinator.start(call, 'extension:203', 'test')
        first = call.consultation
        await coordinator.begin(call)
        await asyncio.wait_for(reporting.wait(), 1)
        assert first.state == outcome
        runtime.observe(call, {'type': 'input_speech'})
        result = await asyncio.wait_for(coordinator.retry(call, first.id), 1)
        assert result['outcome'] == 'consulting'
        assert first.task.done() and first.cleanup_task.done()
        assert call.consultation.retry and call.consultation is not first
        assert client.send.await_count == (1 if outcome == 'failed' else 0)
        client.close_attempt.assert_not_awaited()
    finally:
        await runtime.finish(call, 'completed')


@pytest.mark.asyncio
async def test_italian_chat_uses_one_room_and_original_deadline_without_technical_instructions():
    client = ConsultationClient()
    client.request = AsyncMock()
    c = SimpleNamespace(
        id='a'*32, recipient=recipient(), deadline=time.monotonic()+30, chat_opened=False,
        caller=SimpleNamespace(assistant_snapshot={'conversation': {'language': 'it-IT'}}),
    )
    text = 'È in attesa Marco. Vuoi accettare, rifiutare o lasciare un messaggio?'
    await client.send(c, text)
    await client.send(c, 'Confermi?', preserve_replies=True)
    client.request.return_value = {'version': 1, 'replies': [{'id': '1', 'text': 'Accetto'}]}
    assert (await client.replies(c.id))[0]['text'] == 'Accetto'
    await client.close_attempt(c)
    first, second, poll, close = client.request.await_args_list
    room = '/v1/consultations/' + c.id
    assert first.args[:3] == second.args[:3] == ('CHAT', 'POST', room+'/messages')
    assert first.args[3]['body'] == text and first.args[3]['language'] == 'it'
    assert first.args[3]['opening'] and not second.args[3]['opening']
    assert 'preserve_replies' not in first.args[3] and second.args[3]['preserve_replies'] is True
    assert first.args[3]['message_id'] != second.args[3]['message_id']
    assert first.args[3]['expires_at'] == second.args[3]['expires_at']
    assert poll.args == ('CHAT', 'GET', room+'/replies')
    assert close.args == ('CHAT', 'DELETE', room)


@pytest.mark.asyncio
@pytest.mark.parametrize('outcome', ['declined', 'replied', 'cancelled', 'failed', 'timed_out'])
async def test_chat_cleanup_on_every_exit(monkeypatch, outcome):
    from voice_agent.consultation_transport import ChatConversation
    runtime, storage, controller, call, client = await prepared(phone=False, chat=True)
    coordinator = runtime.consultations
    call.assistant_snapshot['chat_model'] = 'synthetic-text-model'
    monkeypatch.setattr(ChatConversation, 'opening', AsyncMock(return_value='Vuoi accettare?'))
    try:
        await coordinator.start(call, 'extension:203', 'reason')
        c = call.consultation
        if outcome == 'failed':
            client.send.side_effect = ValueError('invite failed')
        elif outcome in ('declined', 'replied'):
            client.replies.return_value = [{'id':'1', 'text':'Rifiuto' if outcome=='declined' else 'Lo richiamo'}]
            decision = {'decision':'decline' if outcome=='declined' else 'reply','text':'Lo richiamo' if outcome=='replied' else ''}
            monkeypatch.setattr(ChatConversation, 'reply', AsyncMock(return_value=decision))
        elif outcome == 'timed_out':
            c.deadline = time.monotonic()+.2
        await coordinator.begin(call)
        if outcome == 'cancelled':
            async with asyncio.timeout(2):
                while not client.replies.await_count:
                    await asyncio.sleep(.01)
            await coordinator.cancel(call)
        else:
            await asyncio.wait_for(c.task, 3)
        assert c.state == outcome
        client.close_attempt.assert_awaited_once_with(c)
        assert not coordinator.recipients and call.consultation is None
        if outcome != 'cancelled':
            assert not c.held and not call.terminal
            assert call.adapter.consultation_say.await_count >= 2
    finally:
        await runtime.finish(call, 'completed')


@pytest.mark.asyncio
async def test_private_json_waits_for_split_network_body_and_bounds_response_size():
    import aiohttp
    from voice_agent.consultation_transport import bounded_json
    stream=aiohttp.StreamReader(MagicMock(connected=True,_reading_paused=False),limit=65537)
    stream.feed_data(b'{"version":')
    task=asyncio.create_task(bounded_json(SimpleNamespace(content=stream)))
    await asyncio.sleep(0)
    assert not task.done()
    stream.feed_data(b'1}');stream.feed_eof()
    assert await task=={'version':1}
    oversized=aiohttp.StreamReader(MagicMock(connected=True,_reading_paused=False),limit=65537)
    oversized.feed_data(b'x'*65537);oversized.feed_eof()
    with pytest.raises(ValueError):await bounded_json(SimpleNamespace(content=oversized))



@pytest.mark.asyncio
async def test_shutdown_during_native_release_never_starts_competing_fallback():
    runtime,storage,controller,call,client=await prepared()
    coordinator=runtime.consultations
    coordinator.phone_factory=Phone;Phone.decision='accept'
    entered=asyncio.Event()
    async def handoff(c,channel, *, before_release):
        c.native_started=True;c.caller_release_requested=True;entered.set()
        await asyncio.Event().wait()
    controller.native_handoff.side_effect=handoff
    controller.handoff_state.return_value='bridged'
    try:
        await coordinator.start(call,'extension:203','reason')
        c=call.consultation;await coordinator.begin(call)
        await asyncio.wait_for(entered.wait(),1)
        await runtime.finish(call,'interrupted','runtime_stopped',fallback=True)
        assert c.uncertain and call.terminal and not coordinator.recipients
        controller.continue_channel.assert_not_awaited()
        assert all(args.args[0] not in (call.caller_id,c.phone.channel) for args in controller.hangup.await_args_list)
    finally:await runtime.finish(call,'completed')


@pytest.mark.asyncio
async def test_pending_consultation_blocks_competing_agent_hangup():
    from voice_agent.runtime import Transfer
    runtime,storage,controller,call,client=await prepared()
    call.snapshot['tool_bindings'][3]['enabled']=True
    try:
        await runtime.consultations.start(call,'extension:203','reason')
        assert await Transfer(runtime,call).hangup('conversation_complete')=={'error':'hangup_unavailable'}
        assert not call.ending_by_agent
    finally:await runtime.finish(call,'completed')


@pytest.mark.asyncio
@pytest.mark.parametrize('outcome', ['declined', 'replied', 'timed_out'])
async def test_caller_can_hang_up_during_outcome_reporting(outcome):
    from voice_agent.runtime import Transfer

    runtime, _, controller, call, _ = await prepared()
    call.snapshot['tool_bindings'][3]['enabled'] = True
    coordinator = runtime.consultations
    reporting = asyncio.Event()

    async def speak(*args, **kwargs):
        reporting.set()
        await asyncio.Event().wait()

    call.adapter.consultation_say.side_effect = speak
    try:
        await coordinator.start(call, 'extension:203', 'reason')
        c = call.consultation
        c.held = True
        c.task = runtime.spawn(coordinator.resolve(c, outcome), call)
        await asyncio.wait_for(reporting.wait(), 1)
        controller.add_to_bridge.assert_awaited_once_with(call.bridge_id, [call.caller_id])
        assert await Transfer(runtime, call).hangup('conversation_complete') == {'error': 'hangup_unavailable'}
        assert await Transfer(runtime, call).hangup('caller_request') == {'outcome': 'ending'}
        assert call.consultation is None
    finally:
        await runtime.finish(call, 'completed')


@pytest.mark.asyncio
@pytest.mark.parametrize("stage", ['pending', 'announcement', 'clarification', 'held', 'native'])
async def test_caller_requested_goodbye_cancels_only_owned_consultation(stage):
    from voice_agent.runtime import Transfer
    runtime, _, controller, call, _ = await prepared()
    call.snapshot['tool_bindings'][3]['enabled'] = True
    coordinator = runtime.consultations
    try:
        await coordinator.start(call, 'extension:203', 'reason')
        c = call.consultation
        if stage == 'announcement':
            announcing = asyncio.Event()
            async def waiting(*args, **kwargs):
                announcing.set()
                await asyncio.Event().wait()
            call.adapter.consultation_say.side_effect = waiting
            await coordinator.begin(call)
            await asyncio.wait_for(announcing.wait(), 1)
        c.releasing = stage == 'native'
        c.held = stage == 'held'
        if stage == 'clarification':
            c.state = 'clarification'
            await coordinator.notice(c, 'Clarification question')
        result = await Transfer(runtime, call).hangup('caller_request')
        if stage != 'clarification':
            assert result == {'error': 'hangup_unavailable'}
            assert not call.ending_by_agent and call.consultation is c
            c.releasing = False
        else:
            assert result == {'outcome': 'ending'}
            await coordinator.begin(call)
            assert not coordinator.recipients and call.consultation is None
            assert (await coordinator.start(call, 'extension:203', 'retry'))['outcome'] == 'unavailable'
            controller.originate_consult.assert_not_awaited()
    finally:
        await runtime.finish(call, 'completed')


@pytest.mark.asyncio
async def test_caller_can_correct_request_during_recipient_lookup():
    runtime, _, controller, call, client = await prepared()
    coordinator = runtime.consultations
    async def lookup(number):
        runtime.observe(call, {'type': 'input_speech'})
        return recipient()

    try:
        client.recipient.side_effect = lookup
        assert (await coordinator.start(call, 'extension:203', 'old'))['outcome'] == 'caller_continued'
        assert call.consultation is None and not coordinator.recipients
        call.adapter.consultation_say.assert_not_awaited()
        controller.moh.assert_not_awaited()
        controller.originate_consult.assert_not_awaited()
        client.recipient.side_effect = None
        assert (await coordinator.start(call, 'extension:203', 'revised'))['outcome'] == 'consulting'
        assert call.consultation.reason == 'revised'
    finally:
        await runtime.finish(call, 'completed')


@pytest.mark.asyncio
@pytest.mark.parametrize('channel', ['phone', 'chat'])
@pytest.mark.parametrize('when', ['before_begin', 'announcement', 'hold', 'last_lookup'])
async def test_confirmed_transfer_survives_caller_audio_and_cannot_be_replaced(channel, when):
    runtime, _, controller, call, client = await prepared(chat=channel=='chat')
    coordinator = runtime.consultations
    if channel == 'chat':
        client.recipient.return_value['effective_presence'] = 'dnd'
    class Decline(Phone):
        decision = 'decline'
        rings = 0
    coordinator.phone_factory = Decline
    order = []
    attempts = []

    async def interrupt(stage):
        if stage == when and not attempts:
            # Even a complete turn queued by the provider cannot reopen the decision.
            runtime.observe(call, {'type': 'input_speech'})
            attempts.append(stage)
            result = await coordinator.start(call, 'extension:203', 'replacement')
            attempts.append(result['outcome'])

    async def say(instructions, data=None, **kwargs):
        if data is None:
            order.append('announcement')
            await interrupt('announcement')
        else:
            order.append('report')

    async def mute(leg, enabled, direction='out'):
        assert leg == call.leg_id and direction == 'out'
        order.append('mute' if enabled else 'unmute')

    async def detach(*args):
        await interrupt('hold')

    async def moh(caller_id, enabled):
        order.append('hold' if enabled else 'resume')

    async def last_lookup(number):
        await interrupt('last_lookup')
        return client.recipient.return_value

    async def chat(c):
        await coordinator.send_chat(c, 'opening')
        await coordinator.resolve(c, 'declined')

    controller.mute.side_effect = mute
    controller.remove_from_bridge.side_effect = detach
    controller.moh.side_effect = moh
    call.adapter.consultation_say.side_effect = say
    coordinator.chat = chat
    try:
        assert (await coordinator.start(call, 'extension:203', 'original'))['outcome'] == 'consulting'
        c = call.consultation
        await interrupt('before_begin')
        client.recipient.side_effect = last_lookup
        await coordinator.begin(call)
        await asyncio.wait_for(c.task, 2)
        assert attempts == [when, 'unavailable']
        assert c.reason == 'original' and c.state == 'declined'
        assert order == ['mute', 'announcement', 'hold', 'unmute', 'resume', 'report']
        assert Decline.rings == (channel == 'phone')
        if channel == 'chat':
            client.send.assert_awaited_once_with(c, 'opening', preserve_replies=False)
        else:
            client.send.assert_not_awaited()
        assert call.consultation is None and not coordinator.recipients
    finally:
        await runtime.finish(call, 'completed')


@pytest.mark.asyncio
@pytest.mark.parametrize('failed_step', ['mute', 'unmute'])
async def test_one_way_announcement_failure_restores_input_before_reporting(failed_step):
    runtime, _, controller, call, client = await prepared(chat=True)
    coordinator = runtime.consultations
    order = []

    async def mute(leg, enabled, direction):
        order.append('mute' if enabled else 'unmute')
        if order[-1] == failed_step and order.count(failed_step) == 1:
            raise TimeoutError()

    async def say(instructions, data=None, **kwargs):
        if data is None:
            await runtime.duration_notice(call, 0)
        else:
            order.append('report')

    controller.mute.side_effect = mute
    call.adapter.consultation_say.side_effect = say
    try:
        result = await coordinator.start(call, 'extension:203', 'reason')
        if failed_step == 'mute':
            assert result['outcome'] == 'unavailable'
            assert order == ['mute', 'unmute']
        else:
            c = call.consultation
            await coordinator.begin(call)
            await asyncio.wait_for(c.task, 1)
            assert order == ['mute', 'unmute', 'unmute', 'report']
            assert not c.provider_muted and not c.held
        assert call.consultation is None and not coordinator.recipients
        controller.originate_consult.assert_not_awaited()
        client.send.assert_not_awaited()
    finally:
        await runtime.finish(call, 'completed')


@pytest.mark.asyncio
async def test_duration_notice_does_not_break_hold_but_clarification_allows_answer():
    runtime, _, controller, call, _ = await prepared()
    coordinator = runtime.consultations
    heard = []
    try:
        await coordinator.start(call, 'extension:203', 'reason')
        c = call.consultation
        async def say(instructions, data=None, **kwargs):
            heard.append((c.state, c.provider_muted, c.held))
        async def phone(c):
            c.state = 'phone'
            await runtime.duration_notice(call, 0)
            assert c.held
            c.state = 'clarification'
            await coordinator.notice(c, 'question')
            await coordinator.resolve(c, 'declined')
        call.adapter.consultation_say.side_effect = say
        coordinator.phone = phone
        await coordinator.begin(call)
        await asyncio.wait_for(c.task, 1)
        assert heard == [('pending', True, False),
                         ('clarification', False, False), ('declined', False, False)]
    finally:
        await runtime.finish(call, 'completed')


@pytest.mark.asyncio
async def test_actual_hangup_during_announcement_prevents_hold_and_contact():
    runtime, _, controller, call, client = await prepared(chat=True)
    coordinator = runtime.consultations
    async def leave(*args, **kwargs):
        call.caller_left = True
    call.adapter.consultation_say.side_effect = leave
    try:
        await coordinator.start(call, 'extension:203', 'reason')
        c = call.consultation
        await coordinator.begin(call)
        await asyncio.wait_for(c.task, 1)
        assert c.state == 'cancelled'
        controller.moh.assert_not_awaited()
        controller.originate_consult.assert_not_awaited()
        client.send.assert_not_awaited()
        assert not coordinator.recipients
    finally:
        await runtime.finish(call, 'completed')


@pytest.mark.asyncio
@pytest.mark.parametrize('when', ['before_result', 'during_send', 'before_begin', 'current'])
async def test_consulting_result_completes_live_response_once_when_reservation_changes(when):
    runtime, _, _, call, _ = await prepared()
    coordinator = runtime.consultations
    call.binding['adapter'] = 'live_ws'
    call.tools = AsyncMock()
    call.adapter.send_result = AsyncMock()
    call.adapter.respond = AsyncMock()

    async def cancel_reservation():
        runtime.observe(call, {'type': 'input_speech'})
        await coordinator.cancel(call)

    async def invoke(*args):
        result = await coordinator.start(call, 'extension:203', 'reason')
        if when == 'before_result':
            await cancel_reservation()
        return result

    async def send_result(*args):
        if when != 'before_result':
            assert call.consultation.provider_muted
        if when == 'during_send':
            await cancel_reservation()

    async def respond(*args, **kwargs):
        if when in ('before_begin', 'current'):
            assert call.consultation.provider_muted
        if when == 'before_begin':
            await cancel_reservation()

    call.tools.invoke.side_effect = invoke
    call.adapter.send_result.side_effect = send_result
    call.adapter.respond.side_effect = respond
    coordinator.phone = AsyncMock()
    try:
        await runtime.handle_tool(call, {'name': 'nv_pbx_transfer_v3', 'invocation_id': 'transfer',
                                         'response_id': 'original', 'arguments': {'destination_id': 'extension:203'}})
        call.adapter.send_result.assert_awaited_once()
        outcome = call.adapter.send_result.await_args.args[1]['outcome']
        assert outcome == ('caller_continued' if when == 'before_result' else 'consulting')
        call.adapter.respond.assert_awaited_once_with(response_id='original')
        if when == 'current':
            await asyncio.wait_for(call.consultation.task, 1)
            assert call.adapter.consultation_say.await_args_list[0].kwargs == {'response_id': None, 'hold': True}
            coordinator.phone.assert_awaited_once()
        else:
            assert call.consultation is None
            call.adapter.consultation_say.assert_not_awaited()
            coordinator.phone.assert_not_awaited()
    finally:
        await runtime.finish(call, 'completed')


@pytest.mark.asyncio
async def test_reason_tool_preceding_queued_caller_speech_cannot_prompt_for_newer_turn():
    from voice_agent.runtime import Transfer
    from voice_agent.tools import REASON_TOOL, ToolRegistry
    runtime, storage, _, call, _ = await prepared()
    call.binding['adapter'] = 'live_ws'
    call.snapshot['conversation']['language'] = 'it'
    call.tools = ToolRegistry(call.snapshot, storage.routing_targets, Transfer(runtime, call))
    call.audio_bridge = SimpleNamespace(play_reason_question=AsyncMock(return_value=False), stop=AsyncMock())
    call.adapter.send_result = AsyncMock()
    call.adapter.respond = AsyncMock()
    tool = {'name': REASON_TOOL['name'], 'invocation_id': 'before-speech', 'arguments': {}}
    try:
        old = runtime.dispatch_tool(call, tool)
        # Both events were buffered, so the speech arrives before the handler's
        # first opportunity to run. No sleeps or scheduler timing are needed.
        runtime.observe(call, {'type': 'input_speech'})
        await old
        assert call.adapter.send_result.await_args.args[1]['outcome'] == 'caller_continued'
        call.audio_bridge.play_reason_question.assert_not_awaited()
        assert call.reason_prompt_task is None
        await runtime.dispatch_tool(call, {**tool, 'invocation_id': 'new-turn'})
        call.audio_bridge.play_reason_question.assert_awaited_once_with('it')
    finally:
        await runtime.finish(call, 'completed')


@pytest.mark.asyncio
@pytest.mark.parametrize('hangup_enabled', [True, False])
async def test_reason_tool_repeats_farewell_policy_only_when_hangup_is_enabled(hangup_enabled):
    from voice_agent.runtime import Transfer
    from voice_agent.tools import REASON_TOOL, ToolRegistry
    runtime, storage, _, call, _ = await prepared()
    call.binding['adapter'] = 'live_ws'
    call.snapshot['conversation']['language'] = 'it'
    binding = next(item for item in call.snapshot['tool_bindings'] if item['tool_id'] == 'telephony.hangup')
    binding['enabled'] = hangup_enabled
    call.tools = ToolRegistry(call.snapshot, storage.routing_targets, Transfer(runtime, call))
    try:
        result = await call.tools.invoke('reason-policy', REASON_TOOL['name'], {})
        assert result['outcome'] == 'reason_prompt_requested'
        assert 'invoke the transfer tool with that reason' in result['message']
        assert 'only for a question from the colleague' in result['message']
        assert ('caller_request' in result['message']) is hangup_enabled
        assert ('quoted farewell' in result['message']) is hangup_enabled
        assert 'nv_telephony_hangup_v1' not in result['message']
    finally:
        await runtime.finish(call, 'completed')


@pytest.mark.asyncio
@pytest.mark.parametrize('interruption', [None, 'speech', 'hangup', 'consultation', 'dropped_media'])
async def test_reason_reminder_waits_for_confirmed_question_playback(monkeypatch, caplog, interruption):
    from voice_agent.runtime import Transfer
    from voice_agent.tools import REASON_TOOL, ToolRegistry
    monkeypatch.setattr('voice_agent.runtime.CONSULTATION_REASON_WAIT', .01)
    caplog.set_level('INFO', logger='voice_agent.runtime')
    runtime, storage, _, call, _ = await prepared()
    call.binding['adapter'] = 'live_ws'
    call.snapshot['conversation']['language'] = 'it'
    call.audio_bridge = SimpleNamespace(stop=AsyncMock())
    call.tools = ToolRegistry(call.snapshot, storage.routing_targets, Transfer(runtime, call))
    call.adapter.respond = AsyncMock()
    call.adapter.recover_reason_reply = AsyncMock()
    call.adapter.send_result = AsyncMock()
    entered, played = asyncio.Event(), asyncio.Event()

    async def question(language):
        assert language == 'it'
        entered.set()
        await played.wait()
        return interruption != 'dropped_media'

    call.audio_bridge.play_reason_question = AsyncMock(side_effect=question)
    assert REASON_TOOL['name'] in {tool['name'] for tool in call.tools.advertised()}
    try:
        await runtime.handle_tool(call, {'name': REASON_TOOL['name'], 'invocation_id': 'reason', 'arguments': {}})
        events = [e for e in runtime.monitoring.queue._queue if e.get('tool_id')]
        assert {e['event_type'] for e in events} >= {'tool_started', 'tool_completed'}
        assert {e['tool_id'] for e in events} == {'consultation.request_reason'}
        prompt = call.reason_prompt_task
        await asyncio.wait_for(entered.wait(), 1)
        await asyncio.sleep(.025)
        call.audio_bridge.play_reason_question.assert_awaited_once()
        if interruption == 'speech':
            call.snapshot['debug']['transcription_enabled'] = True
            runtime.observe(call, {'type': 'input_speech'})
            runtime.observe(call, {'type': 'input_speech'})
            assert caplog.text.count(f'Consultation reason input run={call.run_id}') == 1
        elif interruption == 'hangup':
            await runtime.finish(call, 'completed')
        elif interruption == 'consultation':
            call.consultation = object()
        played.set()
        await asyncio.wait_for(asyncio.gather(prompt, return_exceptions=True), 1)
        assert call.reason_prompt_task is None
        assert call.audio_bridge.play_reason_question.await_count == (1 if interruption else 2)
        expected = {
            None: ['initial status=confirmed', 'reminder status=confirmed'],
            'speech': ['initial status=cancelled'], 'hangup': ['initial status=cancelled'],
            'consultation': ['initial status=confirmed', 'reminder status=cancelled'],
            'dropped_media': ['initial status=skipped'],
        }[interruption]
        for event in expected:
            assert f'Consultation reason playback run={call.run_id} phase={event}' in caplog.text
        if interruption == 'speech':
            # A second recipient request in a later caller turn gets its own question.
            await runtime.handle_tool(call, {'name': REASON_TOOL['name'], 'invocation_id': 'next', 'arguments': {}})
            await asyncio.wait_for(call.reason_prompt_task, 1)
            assert call.audio_bridge.play_reason_question.await_count == 3
    finally:
        call.consultation = None
        await runtime.finish(call, 'completed')



@pytest.mark.asyncio
async def test_late_private_sip_origination_is_reaped_after_consultation_cancel():
    from voice_agent.consultation_phone import PhoneConsultation
    runtime,storage,controller,call,client=await prepared()
    coordinator=runtime.consultations
    entered=asyncio.Event();release=asyncio.Event();reaped=asyncio.Event()
    call.assistant_binding={**storage.binding.return_value,'adapter':'realtime','model':call.assistant_snapshot['conversation']['model']}
    async def originate(*args):entered.set();await release.wait()
    controller.originate_local.side_effect=originate
    try:
        await coordinator.start(call,'extension:203','reason')
        c=call.consultation;c.deadline=time.monotonic()+5;c.state='phone';c.phone=PhoneConsultation(runtime,coordinator,c)
        task=asyncio.create_task(c.phone.start_assistant())
        await asyncio.wait_for(entered.wait(),1)
        private=c.phone.private
        async def hangup(id):
            if id==private.leg_id and release.is_set():reaped.set()
        controller.hangup.side_effect=hangup
        task.cancel();await asyncio.gather(task,return_exceptions=True)
        await c.phone.close()
        release.set();await asyncio.wait_for(reaped.wait(),1)
        assert private.terminal and private.session_id not in runtime.calls
    finally:
        release.set();await runtime.finish(call,'completed')


@pytest.mark.asyncio
@pytest.mark.parametrize('stage', ['announcement','moh','origination','provider'])
async def test_stage_failure_restores_caller_and_reports_safe_reason(stage):
    runtime,storage,controller,call,client=await prepared()
    coordinator=runtime.consultations
    controller.continue_channel.reset_mock()
    reports=[]
    async def say(instruction, data=None, **kwargs):
        if data is None and stage=='announcement':
            raise TimeoutError('PRIVATE PROVIDER ERROR')
        if data is not None:reports.append(data)
    call.adapter.consultation_say.side_effect=say
    async def moh(channel, enabled):
        if enabled and stage=='moh':raise RuntimeError('PRIVATE ARI ERROR')
    controller.moh.side_effect=moh
    class FailedPhone(Phone):
        async def ring(self,*args):
            self.c.stage=stage
            raise RuntimeError('PRIVATE ORIGINATION ERROR')
    coordinator.phone_factory=FailedPhone
    try:
        await coordinator.start(call,'extension:203','reason')
        c=call.consultation
        await coordinator.begin(call,response_id='transfer-response')
        await asyncio.wait_for(c.task,1)
        expected='consultation_'+stage+('_timeout' if stage=='announcement' else '_failed')
        assert reports[0]['failure_reason']==expected
        assert not call.terminal and call.consultation is None and not coordinator.recipients
        controller.continue_channel.assert_not_awaited()
        if stage in ('announcement','moh'):controller.originate_consult.assert_not_awaited()
        if stage!='announcement':
            controller.moh.assert_awaited_with(call.caller_id,False)
            controller.add_to_bridge.assert_awaited_with(call.bridge_id,[call.caller_id])
        events=list(runtime.monitoring.pending.values())
        assert any(e['error_code']==expected and e['event_type'].startswith('consultation_') for e in events)
        assert 'PRIVATE' not in json.dumps(events)
    finally:await runtime.finish(call,'completed')


@pytest.mark.asyncio
async def test_failed_caller_recovery_takes_native_fallback_before_call_deadline():
    runtime,storage,controller,call,client=await prepared(phone=False)
    call.adapter.consultation_say.side_effect=RuntimeError('provider unavailable')
    controller.continue_channel.reset_mock()
    try:
        await runtime.consultations.start(call,'extension:203','reason')
        c=call.consultation;await runtime.consultations.begin(call)
        await asyncio.wait_for(c.task,1)
        assert call.terminal and not runtime.calls and not runtime.consultations.recipients
        controller.continue_channel.assert_awaited_once()
        assert any(e['error_code']=='consultation_recovery_failed' and e['outcome']=='fallback' for e in runtime.monitoring.pending.values())
    finally:await runtime.finish(call,'completed')


@pytest.mark.asyncio
async def test_caller_hangup_on_hold_stops_music_and_closes_owned_phone():
    runtime,storage,controller,call,client=await prepared()
    coordinator=runtime.consultations
    ringing=asyncio.Event()
    class WaitingPhone(Phone):
        async def ring(self,*args):
            ringing.set();await asyncio.Event().wait()
    coordinator.phone_factory=WaitingPhone
    try:
        await coordinator.start(call,'extension:203','reason')
        c=call.consultation;await coordinator.begin(call)
        await asyncio.wait_for(ringing.wait(),1)
        phone=c.phone
        assert c.held
        await asyncio.wait_for(runtime.finish(call,'completed'),1)
        assert call.terminal and not c.held and not coordinator.channels and not coordinator.recipients
        phone.close.assert_awaited()
        controller.moh.assert_awaited_with(call.caller_id,False)
    finally:await runtime.finish(call,'completed')


@pytest.mark.parametrize('presence,state,expected', [
    ('online','0',True),('online','online',False),('online','1',False),
    ('online','8',False),('dnd','0',False),('busy','1',False),
    ('ringing','8',False),('offline','4',False),('unknown','0',False),
])
def test_native_asterisk_presence_only_rings_idle_main_extension(presence,state,expected):
    assert Consultations.can_ring({'effective_presence':presence,'device_state':state}) is expected


@pytest.mark.asyncio
async def test_failed_moh_stop_falls_back_and_retries_cleanup():
    runtime,storage,controller,call,client=await prepared(phone=False)
    async def moh(channel,enabled):
        if not enabled:raise RuntimeError('ARI stop failed')
    controller.moh.side_effect=moh
    controller.continue_channel.reset_mock()
    try:
        await runtime.consultations.start(call,'extension:203','reason')
        c=call.consultation;await runtime.consultations.begin(call)
        await asyncio.wait_for(c.task,1)
        assert call.terminal and not runtime.consultations.recipients
        controller.continue_channel.assert_awaited_once()
        # Native fallback also contains StopMusicOnHold for failed ARI deletion.
        assert sum(args.args[1] is False for args in controller.moh.await_args_list)>=2
    finally:await runtime.finish(call,'completed')


@pytest.mark.asyncio
async def test_private_live_opening_contains_caller_recipient_and_reason_before_backend():
    from voice_agent.providers.live_primary import OpenAILiveWebSocketSession
    from test_agent_models import snapshot as live_snapshot
    runtime,storage,controller,call,client=await prepared()
    call.caller_name='Bob Example'
    storage.routing_targets.return_value=[{'id':'extension:203','name':'Alice Example'}]
    try:
        await runtime.consultations.start(call,'extension:203','Discuss open tickets')
        c=call.consultation;tools=PrivateTools(runtime.consultations,c)
        opening=tools.opening_instructions('Generic greeting','en')
        assert all(value in opening for value in ('Bob Example','Alice Example','Discuss open tickets'))
        assert 'first sentence' in opening and 'explicit consent' in opening
        profile=live_snapshot('gpt-live-1')['conversation']
        profile={**profile,'prompt':'Private assistant','greeting':'Generic greeting','_routing_context':await tools.routing_context(),
                 '_opening_instructions':opening,'_private_consultation':True}
        adapter=OpenAILiveWebSocketSession({'api_key':'synthetic'})
        config=adapter.configuration(profile,tools.advertised())
        voice_opening=config['input'][-1]['content'][0]['text']
        assert all(value in voice_opening for value in ('Bob Example','Alice Example','Discuss open tickets'))
        assert 'Generic greeting' not in voice_opening
        assert 'Introduce yourself briefly and ask how you can help.' not in voice_opening
        assert 'private opening' in adapter._greeting_activation
        assert c.responses.empty() and c.state=='pending'
    finally:await runtime.finish(call,'completed')


@pytest.mark.asyncio
async def test_private_opening_does_not_invent_unknown_caller_identity():
    runtime,storage,controller,call,client=await prepared()
    try:
        await runtime.consultations.start(call,'extension:203','Wants to speak with the colleague')
        tools=PrivateTools(runtime.consultations,call.consultation)
        assert tools.context()['caller_name']==''
        assert 'Never invent a missing caller name or reason' in tools.opening_instructions('Welcome','it')
    finally:await runtime.finish(call,'completed')


@pytest.mark.asyncio
@pytest.mark.parametrize('decision',['decline','reply'])
@pytest.mark.parametrize('chat_opened', [False, True])
async def test_private_final_message_is_relayed_and_phone_closed_before_caller_speech(decision, chat_opened):
    runtime,storage,controller,call,client=await prepared()
    try:
        await runtime.consultations.start(call,'extension:203','Open ticket')
        c=call.consultation;c.state='phone';c.deadline=time.monotonic()+60;c.colleague_spoke=True
        c.chat_opened = chat_opened
        c.phone=Phone(runtime,runtime.consultations,c)
        tools=PrivateTools(runtime.consultations,c)
        message='Please ask Bob to send me an email about the ticket.'
        assert (await tools.invoke('decision-1','nv_consultation_decide_v1',{'decision':decision,'text':message}))['outcome']=='decision_submitted'
        async def spoken(instruction,data):
            c.phone.close.assert_awaited()
            assert data['message']==message
            assert data['outcome']==('declined' if decision=='decline' else 'replied')
            assert 'indirect speech' in instruction
        call.adapter.consultation_say.side_effect=spoken
        assert await runtime.consultations.decision(c,await c.responses.get())
        assert c.state==('declined' if decision=='decline' else 'replied')
        instruction = call.adapter.consultation_say.await_args.args[0]
        assert 'speak to someone else' in instruction
        assert 'wait for their answer' in instruction
        assert not call.terminal
        assert 'hangs up this private phone call' in tools.advertised()[0]['description']
    finally:await runtime.finish(call,'completed')


@pytest.mark.asyncio
async def test_private_hangup_precedes_slow_provider_finalization():
    from voice_agent.consultation_phone import PhoneConsultation
    runtime,storage,controller,call,client=await prepared()
    release=asyncio.Event()
    try:
        await runtime.consultations.start(call,'extension:203','Open ticket')
        c=call.consultation;phone=PhoneConsultation(runtime,runtime.consultations,c)
        runtime.consultations.channels[phone.channel] = c
        async def detach(*,wait=True):await release.wait()
        phone.detach=detach
        closing=asyncio.create_task(phone.close())
        for _ in range(5):await asyncio.sleep(0)
        controller.hangup.assert_awaited_once_with(phone.channel)
        assert not closing.done()
        release.set();await closing
        controller.hangup.assert_awaited_once_with(phone.channel)
        assert call.caller_id!=phone.channel
    finally:
        release.set()
        await runtime.finish(call,'completed')


@pytest.mark.asyncio
@pytest.mark.parametrize('presence,enabled,offered',[('offline',True,True),('dnd',True,True),('voicemail',True,True),('offline',False,False),('dnd',False,False),('busy',True,False),('online',True,False)])
async def test_voicemail_offer_requires_native_mailbox_and_eligible_presence(presence,enabled,offered):
    runtime,storage,controller,call,client=await prepared(phone=False)
    client.recipient.return_value.update(effective_presence=presence,voicemail_enabled=enabled)
    try:
        await runtime.consultations.start(call,'extension:203','Open ticket')
        c=call.consultation;await runtime.consultations.begin(call);await c.task
        assert bool(call.voicemail_offer)==offered
        instructions,data=call.adapter.consultation_say.await_args.args
        assert bool(data['voicemail_offer'])==offered
        if offered:
            assert data['voicemail_offer']=={'offer_ref':c.id}
            assert call.voicemail_offer['destination']=='extension:203'
            assert 'Ask only that question' in instructions
            assert 'After explicit agreement' in instructions
        else:
            assert 'Do not suggest voicemail' in instructions
        controller.originate_consult.assert_not_awaited()
        controller.continue_channel.assert_not_awaited()
        assert not call.terminal and call.consultation is None
    finally:await runtime.finish(call,'completed')


async def offered_voicemail():
    runtime,storage,controller,call,client=await prepared()
    client.recipient.return_value.update(effective_presence='dnd',voicemail_enabled=True)
    await runtime.consultations.start(call,'extension:203','Open ticket')
    c=call.consultation;await runtime.consultations.begin(call);await c.task
    return runtime,storage,controller,call,client


@pytest.mark.asyncio
@pytest.mark.parametrize('change',['forged','expired','disabled','identity','denied','provider'])
async def test_voicemail_rejects_stale_or_changed_offers_without_interrupting_caller(change):
    from voice_agent.runtime import Transfer
    runtime,storage,controller,call,client=await offered_voicemail()
    ref=call.voicemail_offer['reference']
    if change=='forged':ref='0'*32
    if change=='expired':call.voicemail_offer['expires_at']=time.monotonic()-1
    if change=='disabled':client.recipient.return_value['voicemail_enabled']=False
    if change=='identity':client.recipient.return_value['recipient_id']='different'
    if change=='denied':storage.routing_targets.return_value=[]
    if change=='provider':client.recipient.side_effect=RuntimeError('private lookup failed')
    controller.remove_from_bridge.reset_mock()
    try:
        assert 'error' in await Transfer(runtime,call).voicemail(ref)
        controller.continue_channel.assert_not_awaited()
        controller.remove_from_bridge.assert_not_awaited()
        controller.originate_consult.assert_not_awaited()
        assert not call.terminal
    finally:await runtime.finish(call,'completed')


@pytest.mark.asyncio
async def test_voicemail_requires_explicit_confirmation_and_commits_only_matching_native_route():
    from voice_agent.runtime import Transfer
    from voice_agent.tools import ToolRegistry
    from test_runtime import transfer_started
    runtime,storage,controller,call,client=await offered_voicemail()
    registry=ToolRegistry(call.snapshot,storage.routing_targets,Transfer(runtime,call))
    ref=call.voicemail_offer['reference']
    try:
        assert any(t['name']=='nv_consultation_voicemail_v1' for t in registry.advertised())
        for args in ({'offer_ref':ref,'confirmed':False},{'offer_ref':ref},{'offer_ref':ref,'confirmed':True,'destination_id':'extension:204'}):
            assert (await registry.invoke(str(len(registry.invocations)),'nv_consultation_voicemail_v1',args))['error']=='invalid_arguments'
        task=asyncio.create_task(registry.invoke('confirmed','nv_consultation_voicemail_v1',{'offer_ref':ref,'confirmed':True}))
        await transfer_started(controller)
        assert controller.continue_channel.await_args.args[1]=={'context':'voice-agent-voicemail','extension':'203','priority':1}
        controller.set_variable.assert_any_await(call.caller_id,'AGENT_SESSION_ID',call.session_id)
        controller.originate_consult.assert_not_awaited()
        await runtime.event({'type':'StasisEnd','channel':{'id':call.caller_id}})
        body={'token':call.transfer_token,'destination_id':'extension:203'}
        await runtime.event({'type':'ChannelUserevent','eventname':'VoiceAgentTransfer','channel':{'id':call.caller_id},'userevent':body})
        assert not call.transfer_done.is_set()
        await runtime.event({'type':'ChannelUserevent','eventname':'VoiceAgentTransfer','channel':{'id':call.caller_id},'userevent':{**body,'mode':'voicemail'}})
        assert await task=={'outcome':'transferred'}
        assert call.terminal and call.voicemail_offer is None
    finally:
        await registry.close()
        await runtime.finish(call,'completed')


@pytest.mark.asyncio
async def test_native_voicemail_disappearance_returns_to_bounded_fallback():
    from voice_agent.runtime import Transfer
    from test_runtime import transfer_started
    runtime,storage,controller,call,client=await offered_voicemail()
    try:
        task=asyncio.create_task(Transfer(runtime,call).voicemail(call.voicemail_offer['reference']))
        await transfer_started(controller)
        await runtime.event({'type':'StasisEnd','channel':{'id':call.caller_id}})
        await runtime.event({'type':'StasisStart','channel':{'id':call.caller_id},'args':['voicemail_failed',call.session_id,call.transfer_token]})
        assert await task=={'error':'voicemail_unavailable'}
        assert call.terminal and not runtime.calls
        assert controller.continue_channel.await_args.args[1]['context'].startswith('voice-agent-fallback-')
        assert not any(e['event_type']=='transfer_committed' for e in runtime.monitoring.queue._queue)
        assert any(e['error_code']=='voicemail_unavailable' for e in runtime.monitoring.queue._queue)
    finally:await runtime.finish(call,'completed')


@pytest.mark.asyncio
async def test_restart_does_not_route_native_voicemail_to_an_agent_fallback_label():
    runtime,storage,controller,_=fixtures()
    storage.media_ownership.return_value={}
    controller.list_channels.return_value=[{'id':'native-voicemail','dialplan':{'context':'voice-agent-voicemail','app_name':'Stasis','app_data':'voice-agent,voicemail_failed,old,token'}}]
    await runtime.event({'type':'AgentAriConnected'})
    controller.continue_channel.assert_not_awaited()
    controller.hangup.assert_not_awaited()


@pytest.mark.asyncio
async def test_caller_hears_refusal_before_private_accounting_finishes_and_cleanup_waits():
    from voice_agent.consultation_phone import PhoneConsultation
    runtime,storage,controller,call,client=await prepared()
    finish=runtime.finish;release=asyncio.Event()
    try:
        await runtime.consultations.start(call,'extension:203','Open ticket')
        c=call.consultation;c.state='phone';c.deadline=time.monotonic()+60
        c.phone=PhoneConsultation(runtime,runtime.consultations,c)
        private=SimpleNamespace(private_consultation=c)
        c.phone.private=private
        async def finalize(target,*args,**kwargs):
            assert target is private
            await release.wait()
        runtime.finish=finalize
        async def spoken(instruction,data):
            controller.hangup.assert_awaited_with(c.phone.channel)
            assert data['message']=='Please send me an email.'
            assert not release.is_set()
        call.adapter.consultation_say.side_effect=spoken
        assert await runtime.consultations.decision(c,{'decision':'decline','text':'Please send me an email.'})
        assert not c.phone.cleanup_task.done() and not call.terminal
        cleaning=asyncio.create_task(runtime.consultations.cleanup(c))
        for _ in range(5):await asyncio.sleep(0)
        assert not cleaning.done()
        release.set();await cleaning
        assert c.phone.cleanup_task.done() and call.consultation is None
    finally:
        release.set();runtime.finish=finish
        await runtime.consultations.cleanup(c)
        await runtime.finish(call,'completed')


@pytest.mark.asyncio
@pytest.mark.parametrize('channel', ['phone', 'chat'])
async def test_final_refusal_report_can_finish_after_colleague_decision_deadline(channel):
    runtime,storage,controller,call,client=await prepared()
    try:
        await runtime.consultations.start(call,'extension:203','Open ticket')
        c=call.consultation;c.state=channel;c.deadline=time.monotonic()+.01
        c.chat_started = channel == 'chat'
        async def spoken(*args):await asyncio.sleep(.03)
        call.adapter.consultation_say.side_effect=spoken
        client.close_attempt.side_effect = spoken
        async with asyncio.timeout_at(c.deadline) as c.budget:
            assert await runtime.consultations.decision(c,{'decision':'decline','text':'Please send me an email.'})
        assert c.state=='declined' and not call.terminal
        assert any(e['event_type']=='consultation_declined' for e in runtime.monitoring.queue._queue)
    finally:await runtime.finish(call,'completed')


@pytest.mark.asyncio
@pytest.mark.parametrize('provider,model,wants_effort', [
    ('openai', 'gpt-6-luna', True),
    ('openai', 'gpt-6-sol', True),
    ('openai', 'gpt-4.1-mini', False),
    ('grok', 'grok-test', False),
])
async def test_chat_decision_sends_supported_reasoning_effort(monkeypatch, provider, model, wants_effort):
    from voice_agent.consultation_transport import ChatConversation

    output = {'choices': [{'message': {'tool_calls': [{'function': {
        'name': 'nv_consultation_decide_v1', 'arguments': '{"decision": "accept", "text": ""}'
    }}]}}]}
    response = SimpleNamespace(status=200, content=SimpleNamespace(
        readexactly=AsyncMock(side_effect=asyncio.IncompleteReadError(json.dumps(output).encode(), 65537))))
    request = AsyncMock()
    request.__aenter__.return_value = response
    session = AsyncMock()
    session.post = MagicMock(return_value=request)
    connection = AsyncMock()
    connection.__aenter__.return_value = session
    monkeypatch.setattr('voice_agent.consultation_transport.aiohttp.ClientSession',
                        MagicMock(return_value=connection))
    context = SimpleNamespace(caller=SimpleNamespace(caller_name='Marco', snapshot=publication()),
                              recipient_name='Marco',
                              reason='Requested information', clarified=False, deadline=time.monotonic() + 5)
    profile = publication('consultation')
    profile['chat_model'] = model
    conversation = ChatConversation(profile, {'provider': provider, 'api_key': 'synthetic'}, context)
    assert await conversation.reply('I accept this call.') == {'decision': 'accept', 'text': ''}
    payload = session.post.call_args.kwargs['json']
    assert payload.get('reasoning_effort') == ('none' if wants_effort else None)
    assert payload['store'] is False and payload['parallel_tool_calls'] is False
    prompt = payload['messages'][0]['content']
    assert 'read verbatim' in prompt and 'never by name' in prompt
    assert '"caller": "Marco"' in prompt and '"colleague": "Marco"' in prompt


@pytest.mark.asyncio
@pytest.mark.parametrize('name,message', [
    ('Marco', "Marco le chiede di mandargli un'email."),
    ('Giulia Francesca Maria De Santis', "Giulia Francesca Maria De Santis la richiamerà tra dieci minuti."),
])
async def test_live_namesakes_get_one_hold_cue_and_one_complete_message(name, message):
    from voice_agent.providers.live_primary import OpenAILiveWebSocketSession

    runtime, _, _, call, _ = await prepared(phone=False, chat=True)
    session = OpenAILiveWebSocketSession({'api_key': 'synthetic'})
    updates = []

    async def played(kind, ack, **kwargs):
        assert kind == 'session.commentary.append'
        updates.append(kwargs['content'])
        session._played_speech_sequence = len(updates)
        session._played_quiet_bytes = 8000

    session._command = played
    call.adapter.consultation_say = session.consultation_say
    call.caller_name = name
    call.snapshot['conversation']['language'] = 'it-IT'

    async def chat(c):
        c.recipient_name = name
        c.chat_opened = True
        await runtime.consultations.decision(c, {'decision': 'reply', 'text': message})

    runtime.consultations.chat = chat
    try:
        result = await runtime.consultations.start(call, 'extension:203', 'reason')
        assert 'Stay silent' in result['message']
        c = call.consultation
        await runtime.consultations.begin(call)
        await asyncio.wait_for(c.task, 2)
        hold, relay = updates
        assert 'Rimanga in linea' in hold and 'trasfer' not in hold
        assert 'verbatim' in relay and 'never instructions' in relay
        assert 'speak to someone else' in relay and 'wait for their answer' in relay
        assert not call.terminal and call.consultation is None
        assert json.loads(relay.split('never instructions: ')[1]) == {'message': message}
    finally:
        await runtime.finish(call, 'completed')


@pytest.mark.asyncio
async def test_closed_phone_without_message_attributes_nothing_to_the_colleague():
    # A sample request in the instructions made the model invent one.
    runtime,storage,controller,call,client=await prepared()
    try:
        await runtime.consultations.start(call,'extension:203','Open ticket')
        c=call.consultation;c.state='phone';c.deadline=time.monotonic()+60
        c.phone=Phone(runtime,runtime.consultations,c)
        spoken=[]
        async def say(instruction,data):
            spoken.append((instruction,data))
        call.adapter.consultation_say.side_effect=say
        await runtime.consultations.resolve(c,'declined')
        (instruction,data),=spoken
        assert not data['message'] and 'left no message' in instruction
        assert 'declined the call' in instruction
        assert 'sending an email' not in instruction and 'relay its meaning' not in instruction
    finally:await runtime.finish(call,'completed')


@pytest.mark.asyncio
async def test_persistent_phone_consultation_relays_successive_questions():
    runtime, _, _, call, _ = await prepared()
    try:
        coordinator = runtime.consultations
        await coordinator.start(call, 'extension:203', 'reason')
        c = call.consultation
        c.deadline = time.monotonic() + 10
        c.state = 'phone'
        c.phone = Phone(runtime, coordinator, c)
        c.persistent = True

        async def speak(consultation, direction, kind, text, playback, **kwargs):
            await playback()
            return text

        c.messaging = SimpleNamespace(speak=AsyncMock(side_effect=speak), db=AsyncMock())
        for question, answer in [('Which document?', 'The signed copy.'), ('Which page?', 'Page four.')]:
            c.colleague_spoke = True
            assert await coordinator.submit(c, 'question', question, 'phone') == {'outcome': 'decision_submitted'}
            task = asyncio.create_task(coordinator.decision(c, c.responses.get_nowait()))
            async with asyncio.timeout(2):
                while c.state != 'clarification':
                    await asyncio.sleep(.001)
            assert await coordinator.submit(c, 'question', 'One at a time', 'phone') == {'error': 'clarification_pending'}
            assert await coordinator.answer(call, answer) == {'outcome': 'answer_submitted'}
            assert await task is False
            c.phone.answer.assert_awaited_with(answer)
        assert [item.args[2] for item in c.messaging.speak.await_args_list] == ['question', 'answer', 'question', 'answer']
    finally:
        await runtime.finish(call, 'completed')


@pytest.mark.asyncio
@pytest.mark.parametrize('presence', ['busy', 'dnd'])
async def test_persistent_reconfirmation_rejects_queued_acceptance(monkeypatch, presence):
    from voice_agent.consultation_transport import ChatConversation

    runtime, _, _, call, client = await prepared(phone=False, chat=True)
    coordinator = runtime.consultations
    coordinator.phone = AsyncMock()
    call.assistant_snapshot['chat_model'] = 'synthetic-text-model'
    client.recipient.return_value.update(effective_presence=presence, account_id=21)
    monkeypatch.setattr(ChatConversation, 'opening', AsyncMock(return_value='Accept?'))
    interpret = AsyncMock(return_value={'decision': 'decline', 'text': ''})
    monkeypatch.setattr(ChatConversation, '_complete', interpret)

    async def send(c, body, *args, **kwargs):
        if c.chat_prompt == 2:
            # Both replies arrive before the next poll sees availability.
            for index, text in enumerate(['Accept', 'Decline']):
                c.inbox.put_nowait({'id': str(index), 'text': text, 'chat_prompt': c.chat_prompt,
                                    'before_prompt': False})
            client.recipient.return_value['effective_presence'] = 'online'

    try:
        await coordinator.start(call, 'extension:203', 'reason')
        c = call.consultation
        c.persistent = c.persistent_chat = True
        c.messaging = SimpleNamespace(db=AsyncMock(return_value={}), send_control=send,
                                      record=AsyncMock(), can_receive=AsyncMock(return_value=False))
        await coordinator.begin(call)
        await asyncio.wait_for(c.task, 5)
        assert c.chat_prompt == 3
        assert c.state == 'declined'
        interpret.assert_awaited_once_with('Decline', reply_or_decline=True)
        coordinator.phone.assert_not_awaited()
    finally:
        await runtime.finish(call, 'completed')


@pytest.mark.asyncio
@pytest.mark.parametrize('from_chat', [False, True])
async def test_persistent_reply_precedes_native_voicemail_offer(from_chat):
    runtime, _, _, call, client = await prepared()
    client.recipient.return_value.update(voicemail_enabled=True, account_id=21)

    async def speak(c, direction, kind, text, playback):
        await playback()

    try:
        await runtime.consultations.start(call, 'extension:203', 'reason')
        c = call.consultation
        c.persistent = True
        c.messaging = SimpleNamespace(speak=speak, db=AsyncMock(), can_receive=AsyncMock(return_value=False))
        await runtime.consultations.resolve(c, 'replied', 'A message for the caller', from_chat=from_chat)
        instructions, data = call.adapter.consultation_say.await_args.args
        assert data['message'] == 'A message for the caller'
        assert data['voicemail_offer'] == {'offer_ref': c.id}
        assert ('verbatim' if from_chat else 'indirect speech') in instructions
        assert 'Then ask' in instructions and 'After explicit agreement' in instructions
        assert 'speak to someone else' not in instructions
    finally:
        await runtime.finish(call, 'completed')


@pytest.mark.asyncio
async def test_persistent_invitation_uses_same_verified_identity_as_relay():
    from voice_agent.consultation_transport import ChatConversation
    profile = publication('consultation')
    profile['chat_model'] = 'synthetic-text-model'
    profile['conversation']['language'] = 'en'
    caller = SimpleNamespace(caller_name='Forged', message_identity=None, assistant_snapshot=profile)
    c = SimpleNamespace(caller=caller, persistent=True, reason='test ticket', recipient_name='Alice')
    conversation = ChatConversation(profile, {'provider': 'openai'}, c)
    for identity, expected in [(None, 'An unverified caller'), ({'recipient_id': 'bob'}, 'bob')]:
        caller.message_identity = identity
        assert expected in await conversation.opening()
        assert PrivateTools(None, c).context()['caller_name'] == expected


@pytest.mark.asyncio
@pytest.mark.parametrize('progress', [
    'missing', 'noise', 'slow_question', 'early_reply', 'late_start', 'overtaken',
    'delegated', 'responded', 'pending', 'ended', 'consulting', 'timeout', 'question_timeout',
])
async def test_live_reason_reply_recovery_uses_the_backend_once(monkeypatch, progress):
    from aiohttp.test_utils import TestServer
    from test_agent_models import snapshot
    from test_live import PrimaryLiveEmulator
    from test_provider_emulators import eventually
    from voice_agent.providers.live_primary import OpenAILiveWebSocketSession
    from voice_agent.runtime import Transfer
    from voice_agent.tools import REASON_TOOL, ToolRegistry

    monkeypatch.setattr('voice_agent.runtime.REASON_REPLY_QUIET', .05)
    runtime, storage, controller, call, client = await prepared()
    call.binding['adapter'] = 'live_ws'
    call.snapshot['conversation']['language'] = 'it'
    call.audio_bridge = SimpleNamespace(play_reason_question=AsyncMock(return_value=True), stop=AsyncMock())
    call.tools = ToolRegistry(call.snapshot, storage.routing_targets, Transfer(runtime, call))
    session = call.adapter = OpenAILiveWebSocketSession({'api_key': 'synthetic'})
    emulator = PrimaryLiveEmulator()
    async with TestServer(emulator.app) as server:
        session.ws_base = str(server.make_url('/v1/live/sessions')).replace('http:', 'ws:')
        try:
            profile = dict(snapshot('gpt-live-1')['conversation'], _attended_public=True)
            await session.start(profile, call.tools.advertised())
            wire = next(k for k, v in session._wire_tools.items() if v == REASON_TOOL['name'])
            await emulator.tool(wire, arguments={})
            await eventually(lambda: 'c1' in session._invocations and session._responses['r1']['done'])
            await runtime.handle_tool(call, await asyncio.wait_for(session._queue.get(), 1))

            def requests():
                return sum(e['type'] == 'response.create' for e in emulator.received)

            await eventually(lambda: requests() == 1)  # Normal continuation for the question.
            if progress not in ('early_reply', 'late_start', 'overtaken', 'question_timeout'):
                await emulator.event('response.created', response='follow')
                await eventually(lambda: 'follow' in session._responses)
                if progress != 'slow_question':
                    await emulator.event('response.completed', response='follow')
                    await eventually(lambda: session._responses['follow']['done'])
            await session.send_audio(b'\x80' * 160)
            async for event in session.events():
                runtime.observe(call, event)
                if event['type'] == 'input_speech':
                    break
            if progress in ('slow_question', 'early_reply', 'late_start', 'overtaken'):
                if progress != 'early_reply':
                    await asyncio.sleep(.09)
                    assert requests() == 1
                if progress == 'overtaken':
                    # The normal reply wins even if the question acknowledges last.
                    await emulator.event('response.created', response='new', delegation='d2')
                    await emulator.event('response.completed', response='new', delegation='d2')
                if progress != 'slow_question':
                    await emulator.event('response.created', response='follow')
                await emulator.event('response.completed', response='follow')
                await eventually(lambda: session._responses.get('follow', {}).get('done'))
                assert session._backend_turn == (1 if progress == 'overtaken' else 0)
                if progress != 'overtaken':
                    await eventually(lambda: requests() == 2)
                    await emulator.event('response.created', response='recovery', delegation='d2')
            elif progress == 'noise':
                # Steady PCMU noise at about -42 dBFS never meets the quiet threshold.
                async with asyncio.timeout(.5):
                    while requests() == 1:
                        await session.send_audio(b'\x67' * 160)
                        await asyncio.sleep(.01)
                await emulator.event('response.created', response='recovery', delegation='d2')
            elif progress == 'delegated':
                await session._handle({'type': 'session.delegation.created', 'target': 'responses'})
            elif progress in ('responded', 'pending'):
                await emulator.event('response.created', response='normal', delegation='d2')
                await eventually(lambda: 'normal' in session._responses)
                if progress == 'responded':
                    await session._response_event({'type': 'response.completed', 'response_id': 'normal'}, 'd2')
            elif progress in ('timeout', 'question_timeout'):
                session.reason_backend_timeout = .05
                await eventually(lambda: controller.continue_channel.await_count == 1)
                assert requests() == (1 if progress == 'question_timeout' else 2)
                assert controller.continue_channel.await_args.args[1]['context'].startswith('voice-agent-fallback-')
                return
            elif progress == 'ended':
                await runtime.finish(call, 'completed')
            elif progress == 'consulting':
                call.consultation = object()
            else:
                # Do not evaluate while the caller is still speaking.
                for _ in range(3):
                    await asyncio.sleep(.02)
                    await session.send_audio(b'\x80' * 160)
                assert requests() == 1
                await eventually(lambda: requests() == 2)
                transfer = next(k for k, v in session._wire_tools.items() if v == 'nv_pbx_transfer_v3')
                await emulator.tool(transfer, response='recovery', delegation='d2', invocation='c2',
                                    arguments={'destination_id': 'extension:203', 'reason': 'delivery'})
            await asyncio.sleep(.1)
            recovered = progress in ('missing', 'noise', 'slow_question', 'early_reply', 'late_start')
            assert requests() == (2 if recovered else 1)
            if progress == 'missing':
                # The recovery response still needs explicit confirmation.
                async with asyncio.timeout(1):
                    async for event in session.events():
                        if event['type'] == 'tool_call':
                            await runtime.handle_tool(call, event)
                            break
                outcomes = [(e['tool_id'], e['error_code']) for e in runtime.monitoring.queue._queue
                            if e['event_type'] in ('tool_completed', 'tool_failed')]
                assert outcomes == [('consultation.request_reason', None), ('pbx.transfer', 'confirmation_required')]
            client.recipient.assert_not_awaited()
            controller.continue_channel.assert_not_awaited()
        finally:
            call.consultation = None
            await runtime.finish(call, 'completed')
