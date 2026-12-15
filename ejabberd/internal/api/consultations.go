package api

import (
	"context"
	"database/sql"
	"encoding/json"
	"encoding/xml"
	"errors"
	"strconv"
	"strings"
	"time"

	"github.com/nethesis/ns8-nethvoice/ejabberd/internal/address"
	"github.com/nethesis/ns8-nethvoice/ejabberd/internal/consultation"
	"github.com/nethesis/ns8-nethvoice/ejabberd/internal/ns"
	"github.com/nethesis/ns8-nethvoice/ejabberd/internal/svcauth"
	"github.com/nethesis/ns8-nethvoice/ejabberd/internal/xmppc"
)

func (s *Server) CreateConsultation(ctx context.Context, room, user, language string) error {
	title := map[string]string{"it": "Chiamata in attesa", "fr": "Appel en attente", "de": "Wartender Anruf", "es": "Llamada en espera", "pt": "Chamada em espera"}[language]
	if title == "" {
		title = "Call waiting"
	}
	opts := []map[string]string{
		{"name": "allow_user_invites", "value": "false"},
		{"name": "allow_change_subj", "value": "false"},
		{"name": "allowpm", "value": "none"},
	}
	if err := s.createMemberRoom(ctx, room, title, map[string]bool{consultation.Identity: true, user: true}, opts); err != nil {
		return err
	}
	return s.invite(ctx, room, []string{user})
}

// A successful socket write alone doesn't establish that the room accepted
// the post. Use its MAM timestamp as the lower bound for the next answer.
func (s *Server) PostConsultation(ctx context.Context, room, id, body string) (time.Time, error) {
	db, err := s.Archive.open()
	if err != nil {
		return time.Time{}, err
	}
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	ses, err := xmppc.Dial(ctx, s.C2SAddr, s.Host, consultation.Identity, svcauth.Password(s.Secret, consultation.Identity, s.Host, time.Now()))
	if err != nil {
		return time.Time{}, err
	}
	defer ses.Close()
	jid := room + "@" + address.MUC(s.Host)
	if err := ses.SendGroupID(ctx, id, jid, body); err != nil {
		return time.Time{}, err
	}
	return waitForConsultationPost(ctx, db, jid, consultation.Identity+"@"+s.Host, id)
}

func waitForConsultationPost(ctx context.Context, db *sql.DB, jid, sender, id string) (time.Time, error) {
	ticker := time.NewTicker(25 * time.Millisecond)
	defer ticker.Stop()
	for {
		var stamp int64
		var raw string
		// ejabberd may still be committing the room and subscriber copies.
		// Retry only this read within the original timeout, never the post.
		err := db.QueryRowContext(ctx, `SELECT timestamp,xml FROM archive WHERE username=? AND kind='groupchat' AND bare_peer=? ORDER BY timestamp DESC LIMIT 1`, jid, sender).Scan(&stamp, &raw)
		var stanza struct {
			ID string `xml:"id,attr"`
		}
		if err == nil && xml.Unmarshal([]byte(raw), &stanza) == nil && stanza.ID == id {
			return time.UnixMicro(stamp).UTC(), nil
		}
		select {
		case <-ctx.Done():
			return time.Time{}, ctx.Err()
		case <-ticker.C:
		}
	}
}

// Use the authenticated bare_peer recorded by ejabberd, never a nickname,
// a client-supplied timestamp, or the XML's from attribute.
func (s *Server) ConsultationReplies(ctx context.Context, room, user string, after, expires time.Time) ([]consultation.Reply, error) {
	db, err := s.Archive.open()
	if err != nil {
		return nil, err
	}
	rows, err := db.QueryContext(ctx, `SELECT timestamp,xml FROM archive
        WHERE username=? AND kind='groupchat' AND bare_peer=? AND timestamp>? AND timestamp<?
        AND txt <> '' ORDER BY timestamp LIMIT 129`, room+"@"+address.MUC(s.Host), user+"@"+s.Host, after.UnixMicro(), expires.UnixMicro())
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var replies []consultation.Reply
	for count := 0; rows.Next(); count++ {
		if count == 128 {
			// The fixed opening boundary would otherwise return the same
			// truncated prefix on every poll, even if it held no usable replies.
			return nil, errors.New("consultation reply archive capacity exceeded")
		}
		var stamp int64
		var raw string
		if err := rows.Scan(&stamp, &raw); err != nil {
			return nil, err
		}
		id, text := consultationText(raw)
		if text == "" {
			continue
		}
		if id == "" {
			id = "time:" + strconv.FormatInt(stamp, 10)
		} else {
			id = "msg:" + id
		}
		replies = append(replies, consultation.Reply{ID: id, Text: text, At: time.UnixMicro(stamp).UTC()})
	}
	return replies, rows.Err()
}

func consultationText(raw string) (string, string) {
	var msg struct {
		XMLName xml.Name `xml:"message"`
		ID      string   `xml:"id,attr"`
		Origin  struct {
			ID string `xml:"id,attr"`
		} `xml:"urn:xmpp:sid:0 origin-id"`
		Body     []string `xml:"body"`
		Fallback []struct {
			For  string `xml:"for,attr"`
			Body []struct {
				Start int `xml:"start,attr"`
				End   int `xml:"end,attr"`
			} `xml:"body"`
		} `xml:"urn:xmpp:fallback:0 fallback"`
		Other []struct{ XMLName xml.Name } `xml:",any"`
	}
	if xml.Unmarshal([]byte(raw), &msg) != nil || len(msg.Body) != 1 || len(msg.Fallback) > 1 {
		return "", ""
	}
	for _, el := range msg.Other {
		switch el.XMLName.Local {
		case "x", "file-sharing", "file", "media-sharing", "attachment", "reference", "html", "retract", "reactions", "replace", "forwarded", "delay", "apply-to":
			return "", ""
		}
	}
	body := msg.Body[0]
	for _, f := range msg.Fallback {
		chars := []rune(body)
		if f.For != ns.Reply || len(f.Body) != 1 || f.Body[0].Start != 0 || f.Body[0].End <= 0 || f.Body[0].End >= len(chars) {
			return "", ""
		}
		body = string(chars[f.Body[0].End:])
	}
	var lines []string
	for _, line := range strings.Split(body, "\n") {
		line = strings.TrimSpace(line)
		if !strings.HasPrefix(line, ">") && !strings.HasPrefix(line, "┃") {
			lines = append(lines, line)
		}
	}
	body = strings.TrimSpace(strings.Join(lines, "\n"))
	if len(body) > 2000 || strings.Contains(strings.ToLower(body), "<blockquote") {
		return "", ""
	}
	if msg.Origin.ID != "" {
		msg.ID = msg.Origin.ID
	}
	if len(msg.ID) > 128 {
		return "", ""
	}
	return msg.ID, body
}

func (s *Server) RemoveConsultation(ctx context.Context, room, user string) error {
	muc := address.MUC(s.Host)
	jid := room + "@" + muc
	if !address.IsConsultation(jid) {
		return errors.New("invalid consultation room")
	}
	// A failed create could be a collision with a pre-existing, user-owned room.
	var affs []struct{ JID, Affiliation string }
	err := s.ejabberd(ctx, "get_room_affiliations", map[string]string{"room": room, "service": muc}, &affs)
	if err != nil && !roomMissing(err) {
		return err
	}
	db, errDB := s.Archive.open()
	if errDB != nil {
		return errDB
	}
	if err != nil {
		// If a prior destroy lost its MAM delete, trigger the server's cleanup
		// hook again on a private, empty room. Never expose the orphan history.
		var orphan bool
		if err := db.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM archive WHERE username=? AND kind='groupchat')`, jid).Scan(&orphan); err != nil {
			return err
		}
		if orphan {
			err = s.createMemberRoom(ctx, room, "", nil, []map[string]string{{"name": "allow_user_invites", "value": "false"}})
			if err != nil {
				return err
			}
		}
	}
	if err == nil {
		for _, a := range affs {
			if a.Affiliation != "member" || (a.JID != user+"@"+s.Host && a.JID != consultation.Identity+"@"+s.Host) {
				return errors.New("unexpected consultation affiliations")
			}
		}
		err = s.ejabberd(ctx, "destroy_room", map[string]string{"name": room, "service": muc}, nil)
		if err != nil && !roomMissing(err) {
			return err
		}
	}
	// destroy_room is asynchronous. Wait for removal before purging copies.
	for {
		var exists bool
		if err := db.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM muc_room WHERE name=? AND host=?)`, room, muc).Scan(&exists); err != nil {
			return err
		}
		if !exists {
			break
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(30 * time.Millisecond):
		}
	}
	noticeErr := errors.Join(s.tellRemoved(ctx, user, room), s.Store.MarkRoomRemoved(jid))
	for _, member := range []string{user, consultation.Identity} {
		if err := s.ejabberd(ctx, "remove_mam_for_user_with_peer", map[string]string{"user": member, "host": s.Host, "with": jid}, nil); err != nil {
			return err
		}
	}
	var remains bool
	if err := db.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM archive WHERE username=?)
        OR EXISTS(SELECT 1 FROM archive WHERE username IN (?,?) AND bare_peer=?)`, jid, user, consultation.Identity, jid).Scan(&remains); err != nil {
		return err
	}
	if remains {
		return errors.New("consultation archive still present")
	}
	return noticeErr
}

// MAM and deletion IDs are both microsecond timestamps. Even a capped page
// must include deletions up to its last message, but never advance beyond it.
// Once caught up, also include deletions that preceded the archive read.
func removalThrough(msgs []xmppc.Message, started int64, caughtUp bool) int64 {
	var through int64
	if caughtUp {
		through = started
	}
	for _, msg := range msgs {
		if stamp, err := strconv.ParseInt(msg.ID, 10, 64); err == nil && stamp > through {
			through = stamp
		}
	}
	return through
}

// Acrobits has no MucSub stream. On its next incremental fetch, use the
// same delete payload as a group retraction, scoped to this user's copies.
func (s *Server) mobileRemovals(user, cursor string, through int64) []sms {
	after, err := strconv.ParseInt(cursor, 10, 64)
	if err != nil {
		return nil
	}
	var result []sms
	for _, removal := range s.Store.RoomRemovals(user, after) {
		if removal.At > through {
			break
		}
		var del []map[string]string
		for _, id := range removal.IDs {
			del = append(del, map[string]string{"sms_id": id, "scope": "everywhere"})
		}
		body, _ := json.Marshal(del)
		result = append(result, sms{SmsID: strconv.FormatInt(removal.At, 10), Sender: removal.Peer, StreamID: removal.Peer,
			SendingDate: time.UnixMicro(removal.At).UTC().Format(time.RFC3339), ContentType: deleteType, SmsText: string(body)})
	}
	return result
}
