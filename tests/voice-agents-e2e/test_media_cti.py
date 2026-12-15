import io
import struct
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch
import wave
from xml.etree import ElementTree as ET

from cti import CLIENT, Colleague, CTIError
from media import MediaError, MediaPhone, pcm_window, speech_edges, wav_bytes


class MediaTests(unittest.TestCase):
    def test_split_live_wav_before_header_finalized(self):
        samples = struct.pack("<160h", *([800] * 160))
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder, "received.wav")
            encoded = bytearray(wav_bytes(8000, samples + bytes(640)))
            # Active PJSUA capture headers may advertise zero/incomplete lengths.
            encoded[40:44] = bytes(4)
            path.write_bytes(encoded)
            rate, data = pcm_window(path, 0)
            self.assertEqual(speech_edges(rate, data), (0, len(samples)))
            _, tail = pcm_window(path, len(samples))
            self.assertEqual(tail, bytes(640))
            with wave.open(io.BytesIO(wav_bytes(rate, tail))) as segment:
                self.assertEqual(segment.getnframes(), 320)
            with self.assertRaises(MediaError):
                wav_bytes(rate, b"")

    def test_anonymity_uses_incoming_call_summary_only(self):
        class Endpoint:
            def __init__(self, config, workdir, label):
                self.config = config

            def feed(self, line):
                pass

        with tempfile.TemporaryDirectory() as workdir, patch.dict(
                "sys.modules", {"sip_endpoint": Mock(Endpoint=Endpoint)}):
            phone = MediaPhone({}, workdir, "colleague")
            self.addCleanup(phone.capture_dir.cleanup)
            for identity, expected in (('"Anonymous" <sip:anonymous@anonymous.invalid>', True),
                                       ('"Olivia" <sip:anonymous@anonymous.invalid>', False)):
                for line in ("Incoming call for account 0!", "Media count: 1 audio & 0 video & 0 text",
                             "From: " + identity, "To: <sip:8000000@pbx.invalid>"):
                    phone.ep.feed(line)
                self.assertIs(phone.ep.anonymous_invite, expected)
            for line in ("Incoming call for account 0!", "TX 400 bytes Response msg",
                         "From: <sip:anonymous@anonymous.invalid>"):
                phone.ep.feed(line)
            self.assertIsNone(phone.ep.anonymous_invite)


class ConsultationRoomTests(unittest.TestCase):
    room = "consultation-" + "a" * 32 + "@conference.chat.internal"
    other = "consultation-" + "b" * 32 + "@conference.chat.internal"

    def setUp(self):
        self.user = Colleague(dict(username="coll", host="pbx.test", password="synthetic", extension=123))
        self.user.ws = Mock()
        self.invite = (f'<message xmlns="jabber:client" from="{self.room}">'
                       f'<x xmlns="jabber:x:conference" jid="{self.room}"/></message>')
        self.opening = self.event("messages",
            f'<message xmlns="jabber:client" from="{self.room}/voice-agent-assistant" type="groupchat">'
            '<body>Una chiamata in attesa</body></message>')
        self.removal = self.event("config",
            f'<presence xmlns="jabber:client" from="{self.room}" type="unavailable">'
            '<x xmlns="http://jabber.org/protocol/muc#user"><destroy/></x></presence>')

    def event(self, node, content):
        return (f'<message xmlns="jabber:client" from="{self.room}">'
                '<event xmlns="http://jabber.org/protocol/pubsub#event">'
                f'<items node="urn:xmpp:mucsub:nodes:{node}"><item>{content}</item></items></event></message>')

    def test_plain_reply_requires_live_room_invite_and_automatic_delivery(self):
        self.user.ws.recv.side_effect = [
            '<message xmlns="jabber:client" from="voice-agent-assistant@chat.internal/res" type="chat">'
            '<body>#ABC12345 Attendi</body></message>',
            self.invite,
            self.opening.replace("voice-agent-assistant", "another"),
            self.opening.replace(self.room, self.other, 1),
            self.opening.replace(self.room, self.other),
            self.opening.replace("</body>", '</body><delay xmlns="urn:xmpp:delay"/>'),
            self.opening,
        ]
        self.assertEqual(self.user.receive(), self.room)
        self.assertEqual(self.user.ws.recv.call_count, 7)
        with self.assertRaises(CTIError):
            self.user.reply(self.other, "Accetto")
        self.user.reply(self.room, "Accetto & collegami")
        frame = ET.fromstring(self.user.ws.send.call_args.args[0])
        self.assertEqual(frame.attrib["to"], self.room)
        self.assertEqual(frame.attrib["type"], "groupchat")
        self.assertEqual(frame.findtext("{%s}body" % CLIENT), "Accetto & collegami")

    def test_mobile_removal_requires_the_exact_thread_and_archived_id(self):
        self.user.room = self.room
        self.user._api = Mock(side_effect=[
            {"groups": [{"room": self.room, "address": self.room}]},
            {"received_smss": [{"stream_id": self.room, "sender": self.room, "sms_id": "42"}]},
            {"sms_id": "43"},
        ])
        receipts = self.user.mobile_reply(self.room, "Rifiuto")
        self.assertEqual(receipts, ("42", "43"))
        self.assertEqual(self.user._api.call_args.args[1]["sms_to"], self.room)
        self.user.closed_rooms.add(self.room)
        both = '[{"sms_id":"42"},{"sms_id":"43"}]'
        for room, payload in [(self.other, both), (self.room, '[{"sms_id":"42"}]'), (self.room, both)]:
            self.user._api.side_effect = [
                {"groups": []}, {"received_smss": [], "sent_smss": []},
                {"received_smss": [{"stream_id": room, "sms_text": payload,
                                    "content_type": "application/x-acro-delete-message+json"}]},
            ]
            if room == self.room and payload == both:
                self.user.mobile_removed(room, receipts)
            else:
                with self.assertRaisesRegex(CTIError, "missing deletion"):
                    self.user.mobile_removed(self.room, receipts)
            self.assertEqual(self.user._api.call_args.args[1]["last_known_sms_id"], "42")

    def test_rejects_legacy_reply_code(self):
        self.user.ws.recv.side_effect = [self.invite, self.opening.replace("<body>", "<body>#ABC12345 ")]
        with self.assertRaisesRegex(CTIError, "technical reply code"):
            self.user.receive()

    def test_reconfirmation_requires_fresh_dnd_request_for_original_room(self):
        request = self.opening.replace("Una chiamata in attesa", "Disattiva Non disturbare e accetta di nuovo")
        self.user.ws.recv.side_effect = [
            self.opening, self.invite, self.opening,
            request.replace(self.room, self.other),
            request.replace("</body>", '</body><delay xmlns="urn:xmpp:delay"/>'),
            request,
        ]
        self.assertEqual(self.user.receive(), self.room)
        self.assertEqual(self.user.receive(reconfirm=self.room), self.room)
        self.assertEqual(self.user.ws.recv.call_count, 6)

    def test_same_room_destruction_and_empty_personal_archive_required(self):
        finish = '<iq xmlns="jabber:client" type="result" id="query"><fin xmlns="urn:xmpp:mam:2"/></iq>'
        self.user.ws.recv.side_effect = [
            self.invite, self.opening,
            self.removal.replace(self.room, self.other),
            self.removal.replace("<destroy/>", ""),
            self.removal,
            '<message xmlns="jabber:client"><result xmlns="urn:xmpp:mam:2" queryid="query"/></message>',
            finish, finish,
            self.invite, self.opening,
            self.invite.replace(self.room, self.other), self.opening.replace(self.room, self.other),
        ]
        self.assertEqual(self.user.receive(), self.room)
        with patch("cti.secrets.token_hex", return_value="query"), patch("cti.time.sleep"):
            self.user.removed(self.room)
        self.assertEqual(self.user.ws.recv.call_count, 8)
        self.assertEqual(self.user.ws.send.call_count, 2)
        query = ET.fromstring(self.user.ws.send.call_args.args[0])
        self.assertEqual(query.findtext(".//{jabber:x:data}field[@var='with']/{jabber:x:data}value"), self.room)
        with self.assertRaises(CTIError):
            self.user.reply(self.room, "Accetto")
        self.assertEqual(self.user.receive(), self.other)

    def test_destruction_during_dnd_does_not_allow_a_late_acceptance(self):
        self.user.ws.recv.side_effect = [self.invite, self.opening, self.removal]
        self.user.receive()
        with self.assertRaisesRegex(CTIError, "closed"):
            self.user.receive(reconfirm=self.room)
        with self.assertRaises(CTIError):
            self.user.reply(self.room, "Accetto")


class PresenceTests(unittest.TestCase):
    def test_identity_mismatch_prevents_presence_changes(self):
        c = Colleague(dict(username="coll", host="pbx.test", password="synthetic", extension=123))
        c._api = Mock(side_effect=[{"token":"jwt"},{"username":"coll","endpoints":{"mainextension":[{"id":"456"}]}}])
        with self.assertRaises(CTIError):
            c.login()
        with self.assertRaises(CTIError):
            c.presence("dnd")
        self.assertEqual(c._api.call_count, 2)

    def test_online_reconfirmation_requires_effective_online_presence(self):
        c = Colleague(dict(username="coll", host="pbx.test", password="synthetic", extension=123))
        c.token = "jwt"
        c._api = Mock(side_effect=[{}, {"presence": "online", "mainPresence": "offline"},
                                  {"presence": "online", "mainPresence": "online"}])
        c.presence("online", effective=True)
        self.assertEqual(c._api.call_count, 3)

    def test_restore_uses_configured_presence_while_phone_is_busy(self):
        c = Colleague(dict(username="coll", host="pbx.test", password="synthetic", extension=123))
        me = {"username": "coll", "endpoints": {"mainextension": [{"id": "123"}]},
              "presence": "online", "mainPresence": "busy"}
        c._api = Mock(side_effect=[{"token": "jwt"}, me, {}, dict(me, presence="dnd"), {}, me])
        c.login()
        c.presence("dnd")
        c.close()
        self.assertEqual(c._api.call_args_list[-2].args, ("user/presence", {"status": "online"}))
        self.assertIsNone(c.token)
