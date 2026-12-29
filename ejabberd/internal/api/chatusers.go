package api

import (
	"net/http"
	"sort"
	"strings"

	"github.com/nethesis/ns8-nethvoice/ejabberd/internal/cti"
	"github.com/nethesis/ns8-nethvoice/ejabberd/internal/logx"
)

// chatUsers lists the operators whose CTI profile has the chat: the others get no chat button
// and are not offered as contacts. Unknown (no CTI configuration) is a 503, and the clients
// then offer everyone, as before.
func (s *Server) chatUsers(w http.ResponseWriter, r *http.Request) {
	if _, _, err := s.bearerUser(r); err != nil {
		fail(w, 401, "unauthorized")
		return
	}
	if s.CTIConfig == "" {
		fail(w, 503, "CTI configuration not available")
		return
	}
	allowed, err := cti.ChatUsers(s.CTIConfig)
	if err != nil || len(allowed) == 0 {
		// Never a guess: an empty list while the CTI rewrites its files would hide everyone.
		logx.Debugf("users/chat: CTI configuration not readable: %v", err)
		fail(w, 503, "CTI configuration not available")
		return
	}
	// The CTI composer also checks this list for direct agent chats.
	// An unavailable directory must not hide regular CTI users.
	if s.ChatAgents != nil {
		if agents, err := s.ChatAgents(r.Context()); err == nil {
			for _, agent := range agents {
				allowed[agent.Username] = true
			}
		}
		w.Header().Set("Cache-Control", "no-store")
	}
	out := make([]string, 0, len(allowed))
	for u := range allowed {
		out = append(out, u)
	}
	sort.Strings(out)
	writeJSON(w, 200, map[string]any{"users": out})
}

// withoutChat: an operator in the CTI whose profile has no chat. False when the CTI
// configuration cannot be read, so a message is never refused on a guess.
func (s *Server) withoutChat(user string) bool {
	if s.CTIConfig == "" {
		return false
	}
	allowed, err := cti.ChatUsers(s.CTIConfig)
	if err != nil || len(allowed) == 0 {
		return false
	}
	return !allowed[strings.ToLower(user)]
}
