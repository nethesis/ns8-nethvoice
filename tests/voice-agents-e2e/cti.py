"""Log in to the public NethVoice CTI and chat as the run-owned colleague."""
import base64
import json
import re
import secrets
import time
from urllib.error import HTTPError, URLError
from urllib.request import HTTPRedirectHandler, Request, build_opener
from xml.etree import ElementTree as ET


class CTIError(RuntimeError):
    pass


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, request, fp, code, msg, headers, newurl):
        raise CTIError("CTI unexpectedly redirected its authenticated API")


FRAME = "urn:ietf:params:xml:ns:xmpp-framing"
SASL = "urn:ietf:params:xml:ns:xmpp-sasl"
BIND = "urn:ietf:params:xml:ns:xmpp-bind"
CLIENT = "jabber:client"
FEATURES = "{http://etherx.jabber.org/streams}features"
ASSISTANT = "voice-agent-assistant"
EVENT = "{http://jabber.org/protocol/pubsub#event}"
MUC_USER = "{http://jabber.org/protocol/muc#user}"
MAM = "urn:xmpp:mam:2"


class Colleague:
    def __init__(self, config):
        self.host = config["host"]
        self.domain = config.get("xmpp_domain", "chat.internal")
        if not re.fullmatch(r"[a-zA-Z0-9.-]+(?::[0-9]+)?", self.host):
            raise ValueError("invalid CTI host")
        if not re.fullmatch(r"[a-zA-Z0-9.-]+", self.domain):
            raise ValueError("invalid XMPP domain")
        self.username, self.extension = config["username"], str(config["extension"])
        self.password = config["password"]
        self.http = build_opener(NoRedirect())
        self.token = None
        self.ws = None
        self.original_presence = None
        self.changed_presence = False
        self.room = None
        self.closed_rooms = set()

    def _api(self, path, body=None, *, gateway=False):
        headers = {"Content-Type": "application/json"}
        if self.token:
            headers["Authorization"] = "Bearer " + self.token
        prefix = "chat-gw" if gateway else "api"
        req = Request(f"https://{self.host}/{prefix}/{path}",
                      None if body is None else json.dumps(body).encode(), headers)
        try:
            with self.http.open(req, timeout=8) as response:
                raw = response.read(512 * 1024)
                return json.loads(raw) if raw.strip() else {}
        except HTTPError as exc:
            raise CTIError(f"CTI {path} returned HTTP {exc.code} for the fixture account") from None
        except URLError:
            raise CTIError(f"CTI {path} unavailable") from None

    def login(self):
        response = self._api("login", dict(username=self.username, password=self.password))
        self.token = response.get("token")
        if not self.token:
            raise CTIError("CTI login did not return the fixture user's token")
        me = self._api("user/me")
        endpoints = me.get("endpoints", {}).get("mainextension", [])
        if me.get("username") != self.username or [str(e.get("id")) for e in endpoints] != [self.extension]:
            self.token = None
            raise CTIError("CTI fixture main extension or logged-in identity mismatch")
        self.original_presence = me.get("presence")

    def presence(self, value, *, effective=False):
        if value not in ("dnd", "online") or not self.token:
            raise CTIError("invalid fixture presence operation")
        # Arm restoration before the request because a lost response may follow a commit.
        self.changed_presence = True
        self._api("user/presence", {"status": value})
        deadline = time.monotonic() + 8
        while time.monotonic() < deadline:
            me = self._api("user/me")
            if me.get("presence") == value and (not effective or me.get("mainPresence") == value):
                return
            time.sleep(0.35)
        raise CTIError(f"colleague {'effective ' if effective else ''}presence did not become {value}")

    def _send(self, tag, attrs=None, children=(), text=None):
        element = ET.Element(tag, attrs or {})
        element.extend(children)
        element.text = text
        self.ws.send(ET.tostring(element, encoding="unicode"))

    def _read(self, timeout):
        try:
            return ET.fromstring(self.ws.recv(timeout=timeout))
        except TimeoutError:
            raise CTIError("timed out awaiting fixture chat frame") from None

    def _open_stream(self):
        self._send("open", {"xmlns": FRAME, "to": self.domain, "version": "1.0"})
        if self._read(8).tag != "{%s}open" % FRAME or self._read(8).tag != FEATURES:
            raise CTIError("XMPP stream features unavailable")

    def connect(self):
        if not self.token or self.ws is not None:
            raise CTIError("log in once before connecting fixture chat")
        from websockets.sync.client import connect
        try:
            self.ws = connect("wss://" + self.host + "/xmpp-websocket", subprotocols=["xmpp"],
                              open_timeout=8, close_timeout=3, max_size=262144)
            self._open_stream()
            payload = base64.b64encode(("\0" + self.username + "\0" + self.token).encode()).decode()
            self._send("auth", {"xmlns": SASL, "mechanism": "PLAIN"}, text=payload)
            if self._read(8).tag != "{%s}success" % SASL:
                raise CTIError("XMPP denied the fixture account; verify CTI chat permission")
            self._open_stream()
            bind_id = secrets.token_hex(8)
            bind = ET.Element("bind", {"xmlns": BIND})
            ET.SubElement(bind, "resource").text = "agent-e2e-" + bind_id
            self._send("iq", {"xmlns": CLIENT, "type": "set", "id": bind_id}, [bind])
            iq = self._read(8)
            jid = iq.findtext("{%s}bind/{%s}jid" % (BIND, BIND), "")
            if (iq.tag != "{%s}iq" % CLIENT or iq.get("type") != "result" or
                    iq.get("id") != bind_id or jid.partition("/")[0] != self.username + "@" + self.domain):
                raise CTIError("XMPP failed to bind the fixture colleague")
            self._send("presence", {"xmlns": CLIENT})
        except BaseException:
            if self.ws is not None:
                self.ws.close()
                self.ws = None
            raise

    def _events(self, timeout):
        """Only live MucSub events and direct invitations from a consultation room."""
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            stanza = self._read(max(0.01, deadline - time.monotonic()))
            room = stanza.get("from", "")
            if (stanza.tag != "{%s}message" % CLIENT or stanza.get("type") == "error"
                    or not re.fullmatch(r"consultation-[a-f0-9]{32}@conference\." + re.escape(self.domain), room)
                    or room in self.closed_rooms or stanza.find(".//{urn:xmpp:delay}delay") is not None):
                continue
            invite = stanza.find("{jabber:x:conference}x")
            if invite is not None and invite.get("jid") == room:
                yield room, "invite", ""
            for items in stanza.findall(f"{EVENT}event/{EVENT}items"):
                if items.get("node") == "urn:xmpp:mucsub:nodes:messages":
                    for msg in items.findall(f"{EVENT}item/{{{CLIENT}}}message"):
                        body = msg.findtext("{%s}body" % CLIENT, "").strip()
                        if (msg.get("type") == "groupchat" and msg.get("from") == room + "/" + ASSISTANT
                                and body):
                            yield room, "message", body
                elif items.get("node") == "urn:xmpp:mucsub:nodes:config":
                    for presence in items.findall(f"{EVENT}item/{{{CLIENT}}}presence"):
                        if (presence.get("type") == "unavailable" and presence.get("from") == room
                                and presence.find(f"{MUC_USER}x/{MUC_USER}destroy") is not None):
                            yield room, "removed", ""

    def receive(self, timeout=30, *, reconfirm=None, online=False, busy=False):
        """Require both the invitation and automatic delivery, in either order."""
        if reconfirm != self.room:
            raise CTIError("unexpected consultation room")
        invited, opened = set(), set()
        for room, event, body in self._events(timeout):
            if reconfirm is not None and room != reconfirm:
                continue
            if event == "removed":
                self.closed_rooms.add(room)
                if room == self.room:
                    self.room = None
                    raise CTIError("consultation closed before reconfirmation")
                continue
            if event == "message" and re.search(r"#[a-fA-F0-9]{8}\b", body):
                raise CTIError("assistant included a technical reply code")
            if reconfirm is not None:
                pattern = r"ora sei disponibile|now available" if online else r"\b(?:DND|non disturbare)\b"
                if busy:
                    pattern = r"termina la chiamata|finish that call"
                    if re.search(r"\b(?:DND|non disturbare)\b", body, re.I):
                        raise CTIError("busy colleague received DND instructions")
                if event == "message" and re.search(pattern, body, re.I):
                    return room
                continue
            if event == "invite":
                invited.add(room)
            elif event == "message":
                opened.add(room)
            if room in invited and room in opened:
                self.room = room
                return room
        raise CTIError("missing fresh consultation room or DND follow-up")

    def reply(self, room, decision, *, late=False):
        observed = room in self.closed_rooms if late else room == self.room
        if not room or not observed or not decision.strip() or "\n" in decision:
            raise CTIError("consultation reply requires an observed room and a single decision")
        body = ET.Element("body")
        body.text = decision
        self._send("message", {"xmlns": CLIENT, "type": "groupchat", "id": secrets.token_hex(12),
                               "to": room}, [body])

    def mobile_reply(self, room, decision):
        if not room or room != self.room:
            raise CTIError("mobile reply requires the live consultation")
        groups = self._api("groups", gateway=True)["groups"]
        if not any(g["room"] == room and g["address"] == room for g in groups):
            raise CTIError("consultation absent from mobile contacts")
        auth = {"username": self.username, "password": self.token}
        messages = self._api("api/client/fetch_messages", auth, gateway=True)["received_smss"]
        opening = next((m.get("sms_id") for m in messages
                        if m.get("stream_id") == room and m.get("sender") == room), None)
        if not opening:
            raise CTIError("mobile fetch missing consultation thread")
        result = self._api("api/client/send_message", dict(auth, sms_to=room, sms_body=decision), gateway=True)
        if not result.get("sms_id"):
            raise CTIError("missing mobile send receipt")
        return opening, result["sms_id"]

    def mobile_removed(self, room, receipts):
        if room not in self.closed_rooms:
            raise CTIError("expected a closed consultation")
        if any(g["room"] == room for g in self._api("groups", gateway=True)["groups"]):
            raise CTIError("removed consultation remained in mobile contacts")
        auth = {"username": self.username, "password": self.token}
        messages = self._api("api/client/fetch_messages", auth, gateway=True)
        if any(m.get("stream_id") == room for m in messages["received_smss"] + messages["sent_smss"]):
            raise CTIError("removed consultation still visible in mobile fetch")
        delta = self._api("api/client/fetch_messages", dict(auth, last_known_sms_id=receipts[0]), gateway=True)
        for item in delta["received_smss"]:
            if (item.get("stream_id") == room
                    and item.get("content_type") == "application/x-acro-delete-message+json"
                    and set(receipts) <= {d.get("sms_id") for d in json.loads(item["sms_text"])}):
                return
        raise CTIError("mobile client missing deletion of consultation messages")

    def _archive_empty(self, room):
        # Ask only for the fixture's own copy, filtered by exact room JID.
        qid = secrets.token_hex(8)
        query = ET.Element("query", {"xmlns": MAM, "queryid": qid})
        form = ET.SubElement(query, "x", {"xmlns": "jabber:x:data", "type": "submit"})
        ET.SubElement(ET.SubElement(form, "field", var="FORM_TYPE", type="hidden"), "value").text = MAM
        ET.SubElement(ET.SubElement(form, "field", var="with"), "value").text = room
        ET.SubElement(ET.SubElement(query, "set", {"xmlns": "http://jabber.org/protocol/rsm"}), "max").text = "1"
        self._send("iq", {"xmlns": CLIENT, "type": "set", "id": qid}, [query])
        empty = True
        deadline = time.monotonic() + 4
        while time.monotonic() < deadline:
            stanza = self._read(max(0.01, deadline - time.monotonic()))
            result = stanza.find("{%s}result" % MAM)
            if result is not None and result.get("queryid") == qid:
                empty = False
            if stanza.tag == "{%s}iq" % CLIENT and stanza.get("id") == qid:
                if stanza.get("type") == "result" and stanza.find("{%s}fin" % MAM) is not None:
                    return empty
                break
        raise CTIError("could not check colleague archive after removal")

    def removed(self, room, timeout=15):
        if not room or room != self.room:
            raise CTIError("cannot await removal of an unknown consultation")
        for sender, event, _ in self._events(timeout):
            if sender == room and event == "removed":
                self.room = None
                self.closed_rooms.add(room)
                # The room destruction event can precede subscriber archive cleanup.
                deadline = time.monotonic() + 5
                while not self._archive_empty(room):
                    if time.monotonic() >= deadline:
                        raise CTIError("removed consultation remained in colleague archive")
                    time.sleep(.25)
                return
        raise CTIError("no consultation room removal received")

    def close(self):
        try:
            if self.ws is not None:
                self.ws.close()
                self.ws = None
        finally:
            if self.changed_presence:
                self.presence(self.original_presence if self.original_presence in ("dnd", "online") else "online")
                self.changed_presence = False
            self.token = None
