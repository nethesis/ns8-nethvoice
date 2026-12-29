// Package xmppc: short loopback XMPP sessions as a user, for what the Acrobits
// services need (archive, send, push, upload slots).
package xmppc

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/xml"
	"fmt"
	"net"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/nethesis/ns8-nethvoice/ejabberd/internal/address"
	"github.com/nethesis/ns8-nethvoice/ejabberd/internal/ns"
	"mellium.im/sasl"
	"mellium.im/xmlstream"
	"mellium.im/xmpp"
	"mellium.im/xmpp/jid"
	"mellium.im/xmpp/mux"
	"mellium.im/xmpp/stanza"
)

// Message is one archived chat message, flattened.
type Message struct {
	ID    string // archive id (stanza-id)
	MsgID string // the id the sender put on the message
	From  string // bare JID; for a group message, the room
	To    string // bare JID
	Room  string // group address when the message came through a group
	Nick  string // sender's username inside the group
	Body  string
	OOB   string   // the first attachment
	Files []string // every attachment, in order (one message may carry several)
	At    time.Time
	// What a retraction (XEP-0424) needs: the sender's origin-id, the room's id for a group message,
	// and, on a retraction itself, the message it takes back (an origin-id, or a room id in a group).
	OriginID string
	RoomSID  string
	Retract  string
	// A read marker (XEP-0333 displayed): the message it covers, with every earlier one.
	Displayed string
	// In a group: a reactions set (XEP-0444) to the message with that origin-id, empty takes them back.
	// A reply (XEP-0461) with the quote's span in the body (XEP-0428 fallback, in characters).
	ReactTo, ReplyID, ReplyTo string
	Reactions                 []string
	QuoteStart, QuoteEnd      int
}

// Session is one authenticated client session.
type Session struct {
	s    *xmpp.Session
	conn net.Conn
	me   jid.JID
	host string

	mu      sync.Mutex
	queries map[string][]Message // queryid -> collected results
	rooms   map[string]string    // queryid -> the room whose own archive it reads
}

// Dial opens a plaintext c2s connection to addr and authenticates user@host with
// the given password (the CTI JWT). ejabberd asks chat-extauth, which asks the middleware.
func Dial(ctx context.Context, addr, host, user, password string) (*Session, error) {
	// A resource per connection: two at once for the same user must not replace each other.
	origin, err := jid.Parse(fmt.Sprintf("%s@%s/gateway-%s", user, host, randomID()))
	if err != nil {
		return nil, fmt.Errorf("xmpp login %s: %w", user, err)
	}
	domain, err := jid.Parse(host)
	if err != nil {
		return nil, err
	}
	// The login must not hang on a stuck server: bound the whole negotiation.
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	conn, err := (&net.Dialer{Timeout: 5 * time.Second}).DialContext(ctx, "tcp", addr)
	if err != nil {
		return nil, err
	}
	if dl, ok := ctx.Deadline(); ok {
		_ = conn.SetDeadline(dl)
	}
	// The connection is loopback and plaintext by design: tell mellium it is
	// already secure, or SASL PLAIN is refused as "features advertised out of order".
	negotiator := xmpp.NewNegotiator(func(_ *xmpp.Session, _ *xmpp.StreamConfig) xmpp.StreamConfig {
		return xmpp.StreamConfig{Features: []xmpp.StreamFeature{xmpp.SASL("", password, sasl.Plain), xmpp.BindResource()}}
	})
	s, err := xmpp.NewSession(ctx, domain, origin, conn, xmpp.Secure, negotiator)
	if err != nil {
		conn.Close()
		return nil, fmt.Errorf("xmpp login %s: %w", user, err)
	}
	_ = conn.SetDeadline(time.Time{})
	ses := &Session{s: s, conn: conn, me: s.LocalAddr(), host: host, queries: map[string][]Message{}, rooms: map[string]string{}}
	m := mux.New(stanza.NSClient, mux.Message(stanza.NormalMessage, xml.Name{Space: ns.MAM, Local: "result"}, mux.MessageHandlerFunc(ses.onResult)))
	go func() { _ = s.Serve(m) }()
	return ses, nil
}

// Close ends the stream and drops the connection; nothing waits for the server's goodbye.
func (ses *Session) Close() error {
	_ = ses.s.Close()
	return ses.conn.Close()
}

// Me is the bare JID of the account.
func (ses *Session) Me() string { return ses.me.Bare().String() }

// Send delivers a chat message and returns its origin id.
func (ses *Session) Send(ctx context.Context, to, body string, oob ...string) (string, error) {
	return ses.send(ctx, to, body, oob, stanza.ChatMessage)
}

// SendGroup posts to a room this account is subscribed to (MucSub: no need to join).
func (ses *Session) SendGroup(ctx context.Context, room, body string, oob ...string) (string, error) {
	return ses.send(ctx, room, body, oob, stanza.GroupChatMessage)
}

func (ses *Session) send(ctx context.Context, to, body string, oob []string, typ stanza.MessageType) (string, error) {
	return ses.sendWith(ctx, to, body, oob, typ, "")
}

// SendGroupID binds private gateway idempotency to the XMPP origin/message ID.
func (ses *Session) SendGroupID(ctx context.Context, id, to, body string) error {
	_, err := ses.sendID(ctx, id, to, body, nil, stanza.GroupChatMessage, "")
	return err
}

// SendChatID posts a persistent direct message with a stable XEP-0359 origin ID.
func (ses *Session) SendChatID(ctx context.Context, id, to, body, reply string) error {
	extra := ""
	if reply != "" {
		extra = fmt.Sprintf(`<reply xmlns="%s" id="%s" to="%s"/>`, ns.Reply, attr(reply), attr(to))
	}
	_, err := ses.sendID(ctx, id, to, body, nil, stanza.ChatMessage, extra)
	return err
}

// sendWith: extra is markup made here, already escaped.
func (ses *Session) sendWith(ctx context.Context, to, body string, oob []string, typ stanza.MessageType, extra string) (string, error) {
	return ses.sendID(ctx, newID(), to, body, oob, typ, extra)
}

func (ses *Session) sendID(ctx context.Context, id, to, body string, oob []string, typ stanza.MessageType, extra string) (string, error) {
	var sb strings.Builder
	sb.WriteString("<body>")
	_ = xml.EscapeText(&sb, []byte(body))
	sb.WriteString("</body>")
	sb.WriteString(extra)
	fmt.Fprintf(&sb, `<origin-id xmlns="%s" id="%s"/><store xmlns="%s"/>`, ns.SID, attr(id), ns.Hints)
	for _, u := range oob {
		sb.WriteString(`<x xmlns="` + ns.OOB + `"><url>`)
		_ = xml.EscapeText(&sb, []byte(u))
		sb.WriteString(`</url></x>`)
	}
	dest, err := jid.Parse(to)
	if err != nil {
		return "", err
	}
	msg := stanza.Message{To: dest, Type: typ, ID: id}
	return id, ses.s.Send(ctx, msg.Wrap(xml.NewDecoder(strings.NewReader(sb.String()))))
}

// SendGroupReply posts body answering the message with origin-id id by author (XEP-0461); quote
// goes before it as "> quote" for clients that only read the text (XEP-0428 marks its span).
func (ses *Session) SendGroupReply(ctx context.Context, room, body, id, author, quote string, oob ...string) (string, error) {
	fallback := "> " + quote + "\n"
	extra := fmt.Sprintf(`<reply xmlns="%s" id="%s" to="%s"/><fallback xmlns="%s" for="%s"><body start="0" end="%d"/></fallback>`,
		ns.Reply, attr(id), attr(room+"/"+author), ns.Fallback, ns.Reply, utf8.RuneCountInString(fallback))
	return ses.sendWith(ctx, room, fallback+body, oob, stanza.GroupChatMessage, extra)
}

// ReactGroup sets my whole reactions set to a group message (XEP-0444); empty takes them back.
func (ses *Session) ReactGroup(ctx context.Context, room, target string, emojis []string) error {
	var sb strings.Builder
	fmt.Fprintf(&sb, `<reactions xmlns="%s" id="%s">`, ns.Reactions, attr(target))
	for _, e := range emojis {
		sb.WriteString("<reaction>" + text(e) + "</reaction>")
	}
	fmt.Fprintf(&sb, `</reactions><store xmlns="%s"/>`, ns.Hints)
	dest, err := jid.Parse(room)
	if err != nil {
		return err
	}
	msg := stanza.Message{To: dest, Type: stanza.GroupChatMessage, ID: newID()}
	return ses.s.Send(ctx, msg.Wrap(xml.NewDecoder(strings.NewReader(sb.String()))))
}

// Notice is a line in a room without a body, so without a push: who joined, who was added. Each
// client words it itself, the chat-island's way.
func (ses *Session) Notice(ctx context.Context, room, event string, users ...string) error {
	dest, err := jid.Parse(room)
	if err != nil {
		return err
	}
	payload := fmt.Sprintf(`<x xmlns="%s" event="%s" users="%s"/><store xmlns="%s"/>`, ns.Group, attr(event), attr(strings.Join(users, ",")), ns.Hints)
	msg := stanza.Message{To: dest, Type: stanza.GroupChatMessage, ID: newID()}
	return ses.s.Send(ctx, msg.Wrap(xml.NewDecoder(strings.NewReader(payload))))
}

// Retract takes back one of my messages for everyone (XEP-0424): ref is its origin-id, or the
// room's id in a group. No body, so no push; archived, so every client and the app see it.
func (ses *Session) Retract(ctx context.Context, to, ref string, group bool) error {
	dest, err := jid.Parse(to)
	if err != nil {
		return err
	}
	typ := stanza.ChatMessage
	if group {
		typ = stanza.GroupChatMessage
	}
	payload := fmt.Sprintf(`<retract xmlns="%s" id="%s"/><store xmlns="%s"/>`, ns.Retract, attr(ref), ns.Hints)
	msg := stanza.Message{To: dest, Type: typ, ID: newID()}
	return ses.s.Send(ctx, msg.Wrap(xml.NewDecoder(strings.NewReader(payload))))
}

// EnablePush registers node on the push service for this account (XEP-0357).
func (ses *Session) EnablePush(ctx context.Context, service, node string) error {
	payload := fmt.Sprintf(`<enable xmlns="%s" jid="%s" node="%s"/>`, ns.Push, attr(service), attr(node))
	r, err := ses.s.SendIQElement(ctx, xml.NewDecoder(strings.NewReader(payload)), stanza.IQ{Type: stanza.SetIQ})
	if err != nil {
		return err
	}
	defer r.Close()
	return checkResult(r)
}

// DisablePush removes node from the push service for this account.
func (ses *Session) DisablePush(ctx context.Context, service, node string) error {
	payload := fmt.Sprintf(`<disable xmlns="%s" jid="%s" node="%s"/>`, ns.Push, attr(service), attr(node))
	r, err := ses.s.SendIQElement(ctx, xml.NewDecoder(strings.NewReader(payload)), stanza.IQ{Type: stanza.SetIQ})
	if err != nil {
		return err
	}
	defer r.Close()
	return checkResult(r)
}

// History returns archived messages. With afterID set it pages forward from
// that archive id; otherwise it returns the newest `max` messages.
func (ses *Session) History(ctx context.Context, afterID string, max int) (msgs []Message, complete bool, err error) {
	return ses.query(ctx, "", "", afterID, "", max)
}

// RoomPage reads a room's own archive, every message since it was made (a member may): after
// afterID, or before beforeID (the newest without either), oldest first.
func (ses *Session) RoomPage(ctx context.Context, room, afterID, beforeID string, max int) (msgs []Message, complete bool, err error) {
	return ses.query(ctx, room, "", afterID, beforeID, max)
}

// Before returns the `max` archived messages with an operator or a group older than
// beforeID (the newest ones without it), oldest first.
func (ses *Session) Before(ctx context.Context, with, beforeID string, max int) (msgs []Message, complete bool, err error) {
	return ses.query(ctx, "", with, "", beforeID, max)
}

// Last returns the newest archived message exchanged with an operator or a group.
func (ses *Session) Last(ctx context.Context, with string) (Message, error) {
	msgs, _, err := ses.query(ctx, "", with, "", "", 1)
	if err != nil {
		return Message{}, err
	}
	if len(msgs) == 0 {
		return Message{}, fmt.Errorf("mam: nothing with %s", with)
	}
	return msgs[len(msgs)-1], nil
}

// query asks my archive, or with room set that room's.
func (ses *Session) query(ctx context.Context, room, with, afterID, beforeID string, max int) (msgs []Message, complete bool, err error) {
	qid := newID()
	iq := stanza.IQ{Type: stanza.SetIQ}
	if room != "" {
		if iq.To, err = jid.Parse(room); err != nil {
			return nil, false, err
		}
	}
	ses.mu.Lock()
	ses.queries[qid] = nil
	ses.rooms[qid] = room
	ses.mu.Unlock()
	defer func() { ses.mu.Lock(); delete(ses.queries, qid); delete(ses.rooms, qid); ses.mu.Unlock() }()

	var rsm string
	if afterID != "" {
		rsm = fmt.Sprintf(`<set xmlns="%s"><max>%d</max><after>%s</after></set>`, ns.RSM, max, text(afterID))
	} else {
		rsm = fmt.Sprintf(`<set xmlns="%s"><max>%d</max><before>%s</before></set>`, ns.RSM, max, text(beforeID))
	}
	filter := ""
	if with != "" {
		filter = fmt.Sprintf(`<x xmlns="%s" type="submit"><field var="FORM_TYPE" type="hidden"><value>%s</value></field><field var="with"><value>%s</value></field></x>`, ns.Data, ns.MAM, text(with))
	}
	payload := fmt.Sprintf(`<query xmlns="%s" queryid="%s">%s%s</query>`, ns.MAM, qid, filter, rsm)
	r, err := ses.s.SendIQElement(ctx, xml.NewDecoder(strings.NewReader(payload)), iq)
	if err != nil {
		return nil, false, err
	}
	defer r.Close()
	var res struct {
		Type string `xml:"type,attr"`
		Fin  struct {
			Complete string `xml:"complete,attr"`
		} `xml:"urn:xmpp:mam:2 fin"`
		Error *struct {
			Inner string `xml:",innerxml"`
		} `xml:"error"`
	}
	if err := xml.NewTokenDecoder(r).Decode(&res); err != nil {
		return nil, false, err
	}
	if res.Error != nil {
		return nil, false, fmt.Errorf("mam: %s", res.Error.Inner)
	}
	ses.mu.Lock()
	msgs = ses.queries[qid]
	ses.mu.Unlock()
	return msgs, res.Fin.Complete == "true", nil
}

// onResult collects <message><result queryid><forwarded><message/></forwarded></result></message>.
func (ses *Session) onResult(_ stanza.Message, t xmlstream.TokenReadEncoder) error {
	var m struct {
		Result struct {
			QueryID   string `xml:"queryid,attr"`
			ID        string `xml:"id,attr"`
			Forwarded struct {
				Delay struct {
					Stamp string `xml:"stamp,attr"`
				} `xml:"urn:xmpp:delay delay"`
				Message struct {
					ID   string `xml:"id,attr"`
					From string `xml:"from,attr"`
					To   string `xml:"to,attr"`
					Body string `xml:"body"`
					OOB  []struct {
						URL string `xml:"url"`
					} `xml:"jabber:x:oob x"`
					Origin    idAttr `xml:"urn:xmpp:sid:0 origin-id"`
					Retract   idAttr `xml:"urn:xmpp:message-retract:1 retract"`
					Displayed idAttr `xml:"urn:xmpp:chat-markers:0 displayed"`
					// Direct messages and a room's own archive use the unwrapped extensions.
					Reactions struct {
						ID       string   `xml:"id,attr"`
						Reaction []string `xml:"reaction"`
					} `xml:"urn:xmpp:reactions:0 reactions"`
					Reply struct {
						ID string `xml:"id,attr"`
						To string `xml:"to,attr"`
					} `xml:"urn:xmpp:reply:0 reply"`
					Fallback []struct {
						For  string `xml:"for,attr"`
						Body []struct {
							Start int  `xml:"start,attr"`
							End   *int `xml:"end,attr"`
						} `xml:"body"`
					} `xml:"urn:xmpp:fallback:0 fallback"`
					// A group message reaches a subscriber wrapped in a pubsub event.
					Event struct {
						Items struct {
							Node string `xml:"node,attr"`
							Item struct {
								Message struct {
									ID   string `xml:"id,attr"`
									From string `xml:"from,attr"`
									Body string `xml:"body"`
									OOB  []struct {
										URL string `xml:"url"`
									} `xml:"jabber:x:oob x"`
									Origin    idAttr   `xml:"urn:xmpp:sid:0 origin-id"`
									StanzaID  []idAttr `xml:"urn:xmpp:sid:0 stanza-id"`
									Retract   idAttr   `xml:"urn:xmpp:message-retract:1 retract"`
									Displayed idAttr   `xml:"urn:xmpp:chat-markers:0 displayed"`
									Reactions struct {
										ID       string   `xml:"id,attr"`
										Reaction []string `xml:"reaction"`
									} `xml:"urn:xmpp:reactions:0 reactions"`
									Reply struct {
										ID string `xml:"id,attr"`
										To string `xml:"to,attr"`
									} `xml:"urn:xmpp:reply:0 reply"`
									Fallback []struct {
										For  string `xml:"for,attr"`
										Body struct {
											Start int `xml:"start,attr"`
											End   int `xml:"end,attr"`
										} `xml:"body"`
									} `xml:"urn:xmpp:fallback:0 fallback"`
								} `xml:"message"`
							} `xml:"item"`
						} `xml:"items"`
					} `xml:"http://jabber.org/protocol/pubsub#event event"`
				} `xml:"message"`
			} `xml:"urn:xmpp:forward:0 forwarded"`
		} `xml:"urn:xmpp:mam:2 result"`
	}
	if err := xml.NewTokenDecoder(t).Decode(&m); err != nil {
		return err
	}
	at, _ := time.Parse(time.RFC3339Nano, m.Result.Forwarded.Delay.Stamp)
	fm := m.Result.Forwarded.Message
	urls := func(xs []struct {
		URL string `xml:"url"`
	}) (files []string) {
		for _, x := range xs {
			if x.URL != "" {
				files = append(files, x.URL)
			}
		}
		return files
	}
	msg := Message{ID: m.Result.ID, MsgID: fm.ID, From: address.Bare(fm.From), To: address.Bare(fm.To), Body: fm.Body, Files: urls(fm.OOB), At: at,
		OriginID: fm.Origin.ID, Retract: fm.Retract.ID, Displayed: fm.Displayed.ID}
	if fm.Event.Items.Node == ns.MucSubMessages {
		inner := fm.Event.Items.Item.Message
		msg.Room, msg.MsgID, msg.Body, msg.Files = address.Bare(fm.From), inner.ID, inner.Body, urls(inner.OOB)
		msg.OriginID, msg.Retract, msg.Displayed = inner.Origin.ID, inner.Retract.ID, inner.Displayed.ID
		msg.ReactTo, msg.Reactions = inner.Reactions.ID, inner.Reactions.Reaction
		msg.ReplyID, msg.ReplyTo = inner.Reply.ID, inner.Reply.To
		for _, f := range inner.Fallback {
			if f.For == ns.Reply {
				msg.QuoteStart, msg.QuoteEnd = f.Body.Start, f.Body.End
			}
		}
		for _, sid := range inner.StanzaID {
			if sid.By == msg.Room {
				msg.RoomSID = sid.ID
			}
		}
		if i := strings.IndexByte(inner.From, '/'); i >= 0 {
			msg.Nick = inner.From[i+1:]
		}
	}
	ses.mu.Lock()
	room := ses.rooms[m.Result.QueryID]
	ses.mu.Unlock()
	if msg.Room == "" || room != "" {
		msg.ReplyID, msg.ReplyTo = fm.Reply.ID, fm.Reply.To
		direct := msg.Room == "" && room == ""
		seenFallback := false
		for _, f := range fm.Fallback {
			if f.For != ns.Reply {
				continue
			}
			if direct && (seenFallback || len(f.Body) != 1 || f.Body[0].End == nil) {
				// Only a single quoted prefix can leave usable reply text.
				msg.QuoteStart, msg.QuoteEnd = 0, utf8.RuneCountInString(msg.Body)
				break
			}
			seenFallback = true
			msg.QuoteStart, msg.QuoteEnd = 0, 0
			for _, span := range f.Body {
				msg.QuoteStart = span.Start
				if span.End != nil {
					msg.QuoteEnd = *span.End
				}
			}
		}
	}
	if room != "" {
		// The room's own archive: its id is the room's id, the author the resource.
		msg.Room, msg.RoomSID = room, m.Result.ID
		if i := strings.IndexByte(fm.From, '/'); i >= 0 {
			msg.Nick = fm.From[i+1:]
		}
		msg.ReactTo, msg.Reactions = fm.Reactions.ID, fm.Reactions.Reaction
	}
	if len(msg.Files) > 0 {
		msg.OOB = msg.Files[0]
	}
	ses.mu.Lock()
	if list, tracked := ses.queries[m.Result.QueryID]; tracked {
		ses.queries[m.Result.QueryID] = append(list, msg)
	}
	ses.mu.Unlock()
	return nil
}

type idAttr struct {
	ID string `xml:"id,attr"`
	By string `xml:"by,attr"`
}

func checkResult(r xml.TokenReader) error {
	var res struct {
		Type  string `xml:"type,attr"`
		Error *struct {
			Inner string `xml:",innerxml"`
		} `xml:"error"`
	}
	if err := xml.NewTokenDecoder(r).Decode(&res); err != nil {
		return err
	}
	if res.Type == "error" {
		msg := ""
		if res.Error != nil {
			msg = res.Error.Inner
		}
		return fmt.Errorf("iq error: %s", msg)
	}
	return nil
}

// text and attr escape a value for an XML payload built as a string.
func text(v string) string {
	var sb strings.Builder
	_ = xml.EscapeText(&sb, []byte(v))
	return sb.String()
}

func attr(v string) string { return strings.ReplaceAll(text(v), `"`, "&quot;") }

func newID() string { return fmt.Sprintf("%x", time.Now().UnixNano()) }

// Groups lists the rooms this account is subscribed to (MucSub).
func (ses *Session) Groups(ctx context.Context) ([]string, error) {
	payload := fmt.Sprintf(`<subscriptions xmlns="%s"/>`, ns.MucSub)
	muc, err := jid.Parse(address.MUC(ses.host))
	if err != nil {
		return nil, err
	}
	r, err := ses.s.SendIQElement(ctx, xml.NewDecoder(strings.NewReader(payload)), stanza.IQ{Type: stanza.GetIQ, To: muc})
	if err != nil {
		return nil, err
	}
	defer r.Close()
	var res struct {
		Subs []struct {
			JID string `xml:"jid,attr"`
		} `xml:"urn:xmpp:mucsub:0 subscriptions>subscription"`
	}
	if err := xml.NewTokenDecoder(r).Decode(&res); err != nil {
		return nil, err
	}
	rooms := make([]string, 0, len(res.Subs))
	for _, s := range res.Subs {
		rooms = append(rooms, s.JID)
	}
	return rooms, nil
}

// RoomName asks a room what it is called; the address when it has no name.
func (ses *Session) RoomName(ctx context.Context, room string) string {
	payload := fmt.Sprintf(`<query xmlns="%s"/>`, ns.DiscoInfo)
	to, err := jid.Parse(room)
	if err != nil {
		return room
	}
	r, err := ses.s.SendIQElement(ctx, xml.NewDecoder(strings.NewReader(payload)), stanza.IQ{Type: stanza.GetIQ, To: to})
	if err != nil {
		return room
	}
	defer r.Close()
	var res struct {
		Identities []struct {
			Name string `xml:"name,attr"`
		} `xml:"http://jabber.org/protocol/disco#info query>identity"`
	}
	if err := xml.NewTokenDecoder(r).Decode(&res); err != nil {
		return room
	}
	for _, id := range res.Identities {
		if id.Name != "" {
			return id.Name
		}
	}
	return room
}

// RoomAvatar is the picture in a room's vCard (what the chat sets for a group) as a
// data URL, empty when the room has none.
func (ses *Session) RoomAvatar(ctx context.Context, room string) string {
	to, err := jid.Parse(room)
	if err != nil {
		return ""
	}
	payload := fmt.Sprintf(`<vCard xmlns="%s"/>`, ns.VCard)
	r, err := ses.s.SendIQElement(ctx, xml.NewDecoder(strings.NewReader(payload)), stanza.IQ{Type: stanza.GetIQ, To: to})
	if err != nil {
		return ""
	}
	defer r.Close()
	var res struct {
		Type   string `xml:"vcard-temp vCard>PHOTO>TYPE"`
		BinVal string `xml:"vcard-temp vCard>PHOTO>BINVAL"`
	}
	if err := xml.NewTokenDecoder(r).Decode(&res); err != nil {
		return ""
	}
	data := strings.Join(strings.Fields(res.BinVal), "")
	if data == "" {
		return ""
	}
	mime := strings.TrimSpace(res.Type)
	if mime == "" {
		mime = "image/jpeg"
	}
	return "data:" + mime + ";base64," + data
}

// FindSent finds the archived copy of a message this account just sent.
// The app uses its archive ID to match its pending copy.
func (ses *Session) FindSent(ctx context.Context, msgID string) Message {
	for attempt := 0; attempt < 3; attempt++ {
		msgs, _, err := ses.History(ctx, "", 20)
		if err == nil {
			for _, m := range msgs {
				if m.MsgID == msgID {
					return m
				}
			}
		}
		select {
		case <-ctx.Done():
			return Message{}
		case <-time.After(150 * time.Millisecond):
		}
	}
	return Message{}
}

// Slot asks the server's upload service (XEP-0363) where to PUT a file and where it will be served.
func (ses *Session) Slot(ctx context.Context, filename string, size int64, contentType string) (put, get string, headers map[string]string, err error) {
	service, err := jid.Parse(address.Upload(ses.host))
	if err != nil {
		return "", "", nil, err
	}
	payload := fmt.Sprintf(`<request xmlns="%s" filename="%s" size="%d" content-type="%s"/>`, ns.Upload, attr(filename), size, attr(contentType))
	r, err := ses.s.SendIQElement(ctx, xml.NewDecoder(strings.NewReader(payload)), stanza.IQ{Type: stanza.GetIQ, To: service})
	if err != nil {
		return "", "", nil, err
	}
	defer r.Close()
	var res struct {
		Type string `xml:"type,attr"`
		Slot struct {
			Put struct {
				URL     string `xml:"url,attr"`
				Headers []struct {
					Name  string `xml:"name,attr"`
					Value string `xml:",chardata"`
				} `xml:"header"`
			} `xml:"put"`
			Get struct {
				URL string `xml:"url,attr"`
			} `xml:"get"`
		} `xml:"urn:xmpp:http:upload:0 slot"`
		Error *struct {
			Inner string `xml:",innerxml"`
		} `xml:"error"`
	}
	if err := xml.NewTokenDecoder(r).Decode(&res); err != nil {
		return "", "", nil, err
	}
	if res.Error != nil || res.Slot.Put.URL == "" || res.Slot.Get.URL == "" {
		msg := "no slot"
		if res.Error != nil {
			msg = res.Error.Inner
		}
		return "", "", nil, fmt.Errorf("upload slot: %s", msg)
	}
	headers = map[string]string{}
	for _, h := range res.Slot.Put.Headers {
		headers[h.Name] = h.Value
	}
	return res.Slot.Put.URL, res.Slot.Get.URL, headers, nil
}

func randomID() string {
	b := make([]byte, 6)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}
