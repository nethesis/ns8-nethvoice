package api

import (
	"context"
	"encoding/xml"
	"errors"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/nethesis/ns8-nethvoice/ejabberd/internal/consultation"
	"github.com/nethesis/ns8-nethvoice/ejabberd/internal/svcauth"
	"github.com/nethesis/ns8-nethvoice/ejabberd/internal/xmppc"
)

func (s *Server) PostDirect(ctx context.Context, agent string, message consultation.DirectMessage) (bool, error) {
	ctx, cancel := context.WithTimeout(ctx, 2200*time.Millisecond)
	defer cancel()
	ses, err := xmppc.Dial(ctx, s.C2SAddr, s.Host, agent, svcauth.Password(s.Secret, agent, s.Host, time.Now()))
	if err != nil {
		return false, consultation.ErrNotSent
	}
	defer ses.Close()
	s.Store.SeenUser(agent, strings.TrimPrefix(agent, consultation.AgentPrefix))
	if err := ses.SendChatID(ctx, message.ID, message.Recipient+"@"+s.Host, message.Body, message.ReplyTo); err != nil {
		return false, err
	}
	ticker := time.NewTicker(80 * time.Millisecond)
	defer ticker.Stop()
	for {
		found, err := s.HasDirect(ctx, agent, message.Recipient, message.ID)
		if err != nil || found {
			return found, err
		}
		select {
		case <-ctx.Done():
			return false, ctx.Err()
		case <-ticker.C:
		}
	}
}

func (s *Server) HasDirect(ctx context.Context, agent, recipient, id string) (bool, error) {
	db, err := s.Archive.open()
	if err != nil {
		return false, err
	}
	var found bool
	sender := agent + "@" + s.Host
	rows, err := db.QueryContext(ctx, `SELECT xml FROM archive WHERE username=? AND bare_peer=?
		AND kind='chat' AND origin_id=? LIMIT 8`, recipient, sender, id)
	if err != nil {
		return false, err
	}
	defer rows.Close()
	for rows.Next() {
		var raw string
		var metadata struct {
			From string `xml:"from,attr"`
		}
		if err := rows.Scan(&raw); err != nil {
			return false, err
		}
		if xml.Unmarshal([]byte(raw), &metadata) == nil {
			from, _, _ := strings.Cut(metadata.From, "/")
			found = found || from == sender
		}
	}
	return found, rows.Err()
}

var directUser = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{0,63}$`)
var directReference = regexp.MustCompile(`^[A-Za-z0-9._:-]{1,128}$`)

func (s *Server) ReadDirect(ctx context.Context, agent string, after int64) ([]consultation.DirectReply, int64, error) {
	db, err := s.Archive.open()
	if err != nil {
		return nil, after, err
	}
	rows, err := db.QueryContext(ctx, `SELECT timestamp,bare_peer,xml FROM archive WHERE username=? AND kind='chat'
		AND timestamp>? ORDER BY timestamp LIMIT 16`, agent, after)
	if err != nil {
		return nil, after, err
	}
	defer rows.Close()
	replies := []consultation.DirectReply{}
	for rows.Next() {
		var peer, raw string
		var ts int64
		if err := rows.Scan(&ts, &peer, &raw); err != nil {
			return nil, after, err
		}
		after = ts
		user, host, ok := strings.Cut(peer, "@")
		if !ok || host != s.Host || !directUser.MatchString(user) || user == consultation.Identity ||
			strings.HasPrefix(user, consultation.AgentPrefix) {
			continue
		}
		var message struct {
			From  string `xml:"from,attr"`
			Reply struct {
				ID string `xml:"id,attr"`
				To string `xml:"to,attr"`
			} `xml:"urn:xmpp:reply:0 reply"`
		}
		if xml.Unmarshal([]byte(raw), &message) != nil {
			continue
		}
		sender, _, _ := strings.Cut(message.From, "/")
		if sender != peer {
			continue
		}
		id, body := consultationText(raw)
		if body == "" {
			continue
		}
		if !directReference.MatchString(id) {
			id = strconv.FormatInt(ts, 10)
		}
		replyTo := message.Reply.ID
		to, _, _ := strings.Cut(message.Reply.To, "/")
		if replyTo != "" && ((to != "" && to != agent+"@"+s.Host) || !directReference.MatchString(replyTo)) {
			// A mismatched explicit reference must not become an implicit
			// reply to whichever consultation happens to be active.
			replyTo = "invalid-reference"
		}
		replies = append(replies, consultation.DirectReply{Cursor: ts, User: user, ID: id, Text: body, Reply: replyTo})
	}
	return replies, after, errors.Join(rows.Err(), rows.Close())
}

func (s *Server) chatAgents(w http.ResponseWriter, r *http.Request) {
	if _, _, err := s.bearerUser(r); err != nil {
		fail(w, http.StatusUnauthorized, "unauthorized")
		return
	}
	agents := []consultation.ChatAgent{}
	if s.ChatAgents != nil {
		value, err := s.ChatAgents(r.Context())
		if err != nil {
			fail(w, http.StatusServiceUnavailable, "agent directory unavailable")
			return
		}
		agents = append(agents, value...)
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]any{"agents": agents})
}

func (s *Server) agentChatAllowed(ctx context.Context, username string) bool {
	if s.ChatAgents == nil {
		return false
	}
	agents, err := s.ChatAgents(ctx)
	if err != nil {
		return false
	}
	for _, agent := range agents {
		if agent.Username == username {
			return true
		}
	}
	return false
}
