package consultation

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// AgentPrefix is reserved for gateway-authenticated XMPP accounts.
const AgentPrefix = "voice-agent."

var agentID = regexp.MustCompile(`^[a-z][a-z0-9_-]{0,47}$`)
var extensionID = regexp.MustCompile(`^[0-9]{1,20}$`)
var replyID = regexp.MustCompile(`^[A-Za-z0-9._:-]{1,128}$`)

type DirectMessage struct {
	Recipient string `json:"recipient"`
	Extension string `json:"extension"`
	Account   uint64 `json:"account"`
	ID        string `json:"id"`
	Body      string `json:"body"`
	ReplyTo   string `json:"reply_to"`
}

type DirectReply struct {
	Cursor int64  `json:"cursor"`
	User   string `json:"user"`
	ID     string `json:"id"`
	Text   string `json:"text"`
	Reply  string `json:"reply_to"`
}

type DirectChats interface {
	PostDirect(context.Context, string, DirectMessage) (bool, error)
	HasDirect(context.Context, string, string, string) (bool, error)
	ReadDirect(context.Context, string, int64) ([]DirectReply, int64, error)
}

// ErrNotSent means the gateway did not submit the stanza to the XMPP stream.
var ErrNotSent = errors.New("direct message not sent")

func (s *Service) direct(w http.ResponseWriter, r *http.Request) {
	chat, ok := s.Rooms.(DirectChats)
	agent := r.PathValue("agent")
	if !ok || !agentID.MatchString(agent) {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	ctx := r.Context()
	account := AgentPrefix + agent
	w.Header().Set("Content-Type", "application/json")
	if r.Method == http.MethodGet && r.PathValue("id") == "" {
		after, err := strconv.ParseInt(r.URL.Query().Get("after"), 10, 64)
		if err != nil || after < 0 {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		replies, cursor, err := chat.ReadDirect(ctx, account, after)
		if err != nil {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		encoder := json.NewEncoder(w)
		encoder.SetEscapeHTML(false)
		_ = encoder.Encode(map[string]any{"cursor": cursor, "replies": replies})
		return
	}
	if r.Method == http.MethodGet {
		recipient, id := r.URL.Query().Get("recipient"), r.PathValue("id")
		if !nick.MatchString(recipient) || !identifier.MatchString(id) {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		delivered, err := chat.HasDirect(ctx, account, recipient, id)
		if err != nil {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]bool{"delivered": delivered})
		return
	}
	var message DirectMessage
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192))
	dec.DisallowUnknownFields()
	if dec.Decode(&message) != nil || dec.Decode(new(any)) != io.EOF ||
		!identifier.MatchString(message.ID) || !nick.MatchString(message.Recipient) ||
		message.Recipient == Identity || strings.HasPrefix(message.Recipient, AgentPrefix) ||
		!extensionID.MatchString(message.Extension) || message.Account == 0 ||
		len(message.Body) > 2000 || strings.TrimSpace(message.Body) == "" ||
		(message.ReplyTo != "" && !replyID.MatchString(message.ReplyTo)) {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	// Reconcile previously accepted stanzas even after access has been revoked.
	exists, err := chat.HasDirect(ctx, account, message.Recipient, message.ID)
	if err != nil {
		w.WriteHeader(http.StatusFailedDependency)
		return
	}
	if !exists {
		owner, err := s.Read(ctx, message.Extension)
		if err != nil {
			w.WriteHeader(http.StatusFailedDependency)
			return
		}
		if !owner.Chat || owner.ID != message.Recipient || owner.Account != message.Account {
			w.WriteHeader(http.StatusPreconditionFailed)
			return
		}
		exists, err = chat.PostDirect(ctx, account, message)
		if errors.Is(err, ErrNotSent) {
			w.WriteHeader(http.StatusFailedDependency)
			return
		}
		if err != nil || !exists {
			w.WriteHeader(http.StatusConflict)
			return
		}
	}
	_ = json.NewEncoder(w).Encode(map[string]bool{"delivered": true})
}

// AgentDirectory exposes only currently published agent names and chat addresses.
type ChatAgent struct {
	Username string `json:"username"`
	Name     string `json:"name"`
}

func AgentDirectory(base, token string) func(context.Context) ([]ChatAgent, error) {
	// Startup already validates the same origin through Recipient Reader.
	client := &http.Client{Timeout: 2 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error {
		return http.ErrUseLastResponse
	}}
	return func(ctx context.Context) ([]ChatAgent, error) {
		u, err := url.Parse(base)
		if err != nil || u.Hostname() != "127.0.0.1" || u.Scheme != "http" {
			return nil, errors.New("agent directory unavailable")
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, base+"/v1/chat-agents", nil)
		if err != nil {
			return nil, err
		}
		req.Header.Set("Authorization", "Bearer "+token)
		res, err := client.Do(req)
		if err != nil {
			return nil, err
		}
		defer res.Body.Close()
		var value struct {
			Agents []ChatAgent `json:"agents"`
		}
		if res.StatusCode != http.StatusOK || json.NewDecoder(io.LimitReader(res.Body, 65536)).Decode(&value) != nil ||
			len(value.Agents) > 128 {
			return nil, errors.New("agent directory unavailable")
		}
		return value.Agents, nil
	}
}
