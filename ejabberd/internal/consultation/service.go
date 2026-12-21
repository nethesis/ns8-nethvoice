// Package consultation owns the private transport interface, never LLM decisions.
package consultation

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/nethesis/ns8-nethvoice/ejabberd/internal/address"
	"github.com/nethesis/ns8-nethvoice/ejabberd/internal/store"
)

const Identity = "voice-agent-assistant"

var nick = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{0,63}$`)
var identifier = regexp.MustCompile(`^[a-f0-9]{32}$`)

type Recipient struct {
	Version   int       `json:"version"`
	ID        string    `json:"recipient_id"`
	Account   uint64    `json:"account_id"`
	Extension string    `json:"mainextension"`
	Presence  string    `json:"effective_presence"`
	Device    string    `json:"device_state"`
	Chat      bool      `json:"chat_allowed"`
	At        time.Time `json:"observed_at"`
}

// Reader talks only to the private FreePBX listener using a scoped key.
func Reader(base, token string) (func(context.Context, string) (Recipient, error), error) {
	u, err := url.Parse(base)
	if err != nil || u.Scheme != "http" || u.Hostname() != "127.0.0.1" || u.Port() == "" || u.User != nil || u.Path != "" || u.RawQuery != "" || u.Fragment != "" || len(token) < 32 {
		return nil, errors.New("invalid_recipient_service")
	}
	client := &http.Client{Timeout: 2 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	return func(ctx context.Context, extension string) (Recipient, error) {
		var value Recipient
		if !regexp.MustCompile(`^[0-9]{1,20}$`).MatchString(extension) {
			return value, errors.New("invalid_extension")
		}
		req, _ := http.NewRequestWithContext(ctx, "GET", base+"/v1/recipients/"+extension, nil)
		req.Header.Set("Authorization", "Bearer "+token)
		res, err := client.Do(req)
		if err != nil {
			return value, err
		}
		defer res.Body.Close()
		if res.StatusCode != 200 {
			return value, errors.New("recipient_unavailable")
		}
		if json.NewDecoder(io.LimitReader(res.Body, 8192)).Decode(&value) != nil || value.Version != 1 || !nick.MatchString(value.ID) || value.ID == Identity || value.Extension != extension || time.Since(value.At) > 3*time.Second || time.Until(value.At) > time.Second {
			return Recipient{}, errors.New("invalid_recipient")
		}
		return value, nil
	}, nil
}

type Message struct {
	// Accepted for compatibility with Satellite versions that send this flag.
	PreserveReplies bool      `json:"preserve_replies,omitempty"`
	ID              string    `json:"message_id"`
	Opening         bool      `json:"opening"`
	Recipient       string    `json:"recipient"`
	Extension       string    `json:"mainextension"`
	Language        string    `json:"language"`
	Body            string    `json:"body"`
	Expires         time.Time `json:"expires_at"`
}

type Reply struct {
	ID           string    `json:"id"`
	Text         string    `json:"text"`
	At           time.Time `json:"at"`
	BeforePrompt bool      `json:"before_prompt,omitempty"`
}

// Rooms binds XMPP and archive operations to a server-generated local room name.
type Rooms interface {
	CreateConsultation(context.Context, string, string, string) error
	PostConsultation(context.Context, string, string, string) (time.Time, error)
	ConsultationReplies(context.Context, string, string, time.Time, time.Time) ([]Reply, error)
	RemoveConsultation(context.Context, string, string) error
}

// All mutable fields are protected by Service.mu. No network I/O holds it.
type room struct {
	recipient, extension string
	expires, after       time.Time
	replyAfter           time.Time
	sent                 map[string][32]byte
	seen                 map[string]bool
	busy, closed         bool
}

type Service struct {
	Store  *store.Store
	Host   string
	Token  string
	Read   func(context.Context, string) (Recipient, error)
	Rooms  Rooms
	mu     sync.Mutex
	known  map[string]*room
	wake   chan struct{}
	verify map[string]time.Time // accessed only by the cleanup worker
}

func New(st *store.Store, host string, rooms Rooms) *Service {
	return &Service{Store: st, Host: host, Rooms: rooms, wake: make(chan struct{}, 1),
		known: map[string]*room{}, verify: map[string]time.Time{}}
}

func (s *Service) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("POST /v1/consultations/{id}/messages", s.send)
	mux.HandleFunc("GET /v1/consultations/{id}/replies", s.replies)
	mux.HandleFunc("DELETE /v1/consultations/{id}", s.close)
	mux.HandleFunc("POST /v1/agent-chats/{agent}/messages", s.direct)
	mux.HandleFunc("GET /v1/agent-chats/{agent}/messages/{id}", s.direct)
	mux.HandleFunc("GET /v1/agent-chats/{agent}/replies", s.direct)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		if len(s.Token) < 32 || subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), []byte("Bearer "+s.Token)) != 1 {
			w.WriteHeader(401)
			return
		}
		mux.ServeHTTP(w, r)
	})
}

func (s *Service) authorized(ctx context.Context, extension, user string) bool {
	recipient, err := s.Read(ctx, extension)
	return err == nil && recipient.Chat && recipient.ID == user && recipient.Extension == extension
}

func (s *Service) signal() {
	select {
	case s.wake <- struct{}{}:
	default:
	}
}

func (s *Service) reserve(id string, m Message) (*room, int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	c := s.known[id]
	if c == nil {
		if !m.Opening {
			return nil, 410
		}
		if len(s.known) >= 512 {
			return nil, 503
		}
		ok, err := s.Store.ReserveConsultation(id, m.Recipient, m.Expires)
		if err != nil {
			return nil, 503
		}
		if !ok {
			return nil, 410
		}
		c = &room{recipient: m.Recipient, extension: m.Extension, expires: m.Expires, sent: map[string][32]byte{}, seen: map[string]bool{}}
		s.known[id] = c
	}
	if c.closed || !time.Now().Before(c.expires) {
		return nil, 410
	}
	if c.busy || c.recipient != m.Recipient || c.extension != m.Extension || !c.expires.Equal(m.Expires) {
		return nil, 409
	}
	if hash, ok := c.sent[m.ID]; ok {
		if hash != sha256.Sum256([]byte(m.Body)) {
			return nil, 409
		}
		return nil, 204
	}
	if m.Opening != (len(c.sent) == 0) || len(c.sent) >= 32 {
		return nil, 409
	}
	c.busy = true
	return c, 0
}

func (s *Service) send(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var m Message
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192))
	decoder.DisallowUnknownFields()
	if !identifier.MatchString(id) || decoder.Decode(&m) != nil || decoder.Decode(new(any)) != io.EOF ||
		!identifier.MatchString(m.ID) || !nick.MatchString(m.Recipient) || m.Recipient == Identity ||
		strings.TrimSpace(m.Body) == "" || len(m.Body) > 2000 || len(m.Language) > 32 ||
		time.Until(m.Expires) <= 0 || time.Until(m.Expires) > 60*time.Second {
		w.WriteHeader(400)
		return
	}
	if !s.authorized(r.Context(), m.Extension, m.Recipient) {
		w.WriteHeader(403)
		return
	}
	c, status := s.reserve(id, m)
	if status != 0 {
		w.WriteHeader(status)
		return
	}
	ctx, cancel := context.WithDeadline(r.Context(), c.expires)
	defer cancel()
	name := address.ConsultationPrefix + id
	var err error
	if m.Opening {
		err = s.Rooms.CreateConsultation(ctx, name, c.recipient, m.Language)
	}
	var at time.Time
	if err == nil && s.active(c) {
		at, err = s.Rooms.PostConsultation(ctx, name, m.ID, m.Body)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	c.busy = false
	if err != nil || c.closed || at.IsZero() || !time.Now().Before(c.expires) {
		c.closed = true
		s.signal()
		w.WriteHeader(503)
		return
	}
	c.sent[m.ID] = sha256.Sum256([]byte(m.Body))
	// Keep unread replies after the opening. Each follow-up advances only
	// the boundary for fresh consent.
	if m.Opening {
		c.replyAfter = at
	}
	c.after = at
	w.WriteHeader(204)
}

func (s *Service) active(c *room) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return !c.closed && time.Now().Before(c.expires)
}

func (s *Service) replies(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !identifier.MatchString(id) {
		w.WriteHeader(400)
		return
	}
	s.mu.Lock()
	c := s.known[id]
	if c == nil || c.closed || c.after.IsZero() || !time.Now().Before(c.expires) {
		s.mu.Unlock()
		w.WriteHeader(410)
		return
	}
	after, replyAfter := c.after, c.replyAfter
	s.mu.Unlock()
	if !s.authorized(r.Context(), c.extension, c.recipient) {
		s.mu.Lock()
		c.closed = true
		s.mu.Unlock()
		s.signal()
		w.WriteHeader(403)
		return
	}
	rows, err := s.Rooms.ConsultationReplies(r.Context(), address.ConsultationPrefix+id, c.recipient, replyAfter, c.expires)
	if err != nil {
		w.WriteHeader(503)
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if c.closed || !time.Now().Before(c.expires) {
		w.WriteHeader(410)
		return
	}
	// Release one answer at a time. Never queue a second acceptance behind
	// a decision that may change the question or close the consultation.
	replies := []Reply{}
	if !c.busy && after.Equal(c.after) {
		for _, reply := range rows {
			if !reply.At.After(replyAfter) || !reply.At.Before(c.expires) || c.seen[reply.ID] {
				continue
			}
			if len(c.seen) >= 128 {
				w.WriteHeader(503)
				return
			}
			c.seen[reply.ID] = true
			reply.BeforePrompt = !reply.At.After(after)
			replies = append(replies, reply)
			break
		}
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]any{"version": 1, "replies": replies})
}

func (s *Service) close(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !identifier.MatchString(id) {
		w.WriteHeader(400)
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if c := s.known[id]; c != nil {
		c.closed = true
	} else {
		// Close can overtake a slow recipient lookup on the initial POST.
		if _, err := s.Store.ReserveConsultation(id, "", time.Now().Add(time.Minute)); err != nil {
			w.WriteHeader(503)
			return
		}
	}
	s.signal()
	w.WriteHeader(204)
}

func (s *Service) MobileAllowed(jid, user string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	id := strings.TrimPrefix(address.Local(jid), address.ConsultationPrefix)
	c := s.known[id]
	return c != nil && jid == address.ConsultationPrefix+id+"@"+address.MUC(s.Host) &&
		c.recipient == user && !c.closed && !c.after.IsZero() && time.Now().Before(c.expires)
}

func (s *Service) DND(ctx context.Context, user string) bool {
	s.mu.Lock()
	var extension string
	for _, c := range s.known {
		if c.recipient == user && time.Now().Before(c.expires) {
			extension = c.extension
			break
		}
	}
	s.mu.Unlock()
	if extension == "" {
		return false
	}
	r, err := s.Read(ctx, extension)
	return err != nil || !r.Chat || r.ID != user || r.Presence == "dnd" || r.Device == "dnd"
}

// Sweep also runs when the private listener is disabled. A new gateway never
// restores a live conversation from disk, even when its deadline is in the future.
func (s *Service) Sweep(ctx context.Context) {
	tick := time.NewTicker(time.Second)
	defer tick.Stop()
	var nextPrune time.Time
	for {
		s.sweep(ctx)
		if time.Now().After(nextPrune) {
			s.Store.PruneConsultations(time.Now())
			nextPrune = time.Now().Add(time.Minute)
		}
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		case <-s.wake:
		}
	}
}

func (s *Service) sweep(ctx context.Context) {
	pending, err := s.Store.PendingConsultations()
	if err != nil {
		log.Print("consultation: cannot read cleanup journal")
		return
	}
	for id, user := range pending {
		if ctx.Err() != nil {
			return
		}
		if !identifier.MatchString(id) || !nick.MatchString(user) || user == Identity {
			continue
		}
		check, second := s.verify[id]
		if second && time.Now().Before(check) {
			continue
		}
		s.mu.Lock()
		c := s.known[id]
		if c != nil && (c.busy || !c.closed && time.Now().Before(c.expires)) {
			s.mu.Unlock()
			continue
		}
		delete(s.known, id)
		s.mu.Unlock()
		task, cancel := context.WithTimeout(ctx, 3*time.Second)
		err := s.Rooms.RemoveConsultation(task, address.ConsultationPrefix+id, user)
		cancel()
		if err != nil {
			log.Print("consultation: cleanup incomplete, will retry")
			continue
		}
		// A cancelled admin create or queued MucSub copy can land after
		// deletion. Keep ownership durable until a second pass has succeeded.
		if !second {
			delay := 5 * time.Second
			if c == nil || c.after.IsZero() {
				delay = 65 * time.Second
			}
			s.verify[id] = time.Now().Add(delay)
		} else if s.Store.FinishConsultation(id) == nil {
			delete(s.verify, id)
		}
	}
}

func Loopback(address string) bool {
	host, port, err := net.SplitHostPort(address)
	return err == nil && host == "127.0.0.1" && port != ""
}
