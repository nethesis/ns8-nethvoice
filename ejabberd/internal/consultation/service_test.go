package consultation

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/nethesis/ns8-nethvoice/ejabberd/internal/store"
)

type fakeRooms struct {
	creates, posts, removes int
	fail                    string
	replies                 []Reply
	hook                    func()
	at                      time.Time
}

func (f *fakeRooms) CreateConsultation(ctx context.Context, room, user, language string) error {
	f.creates++
	if f.hook != nil {
		f.hook()
	}
	if f.fail == "invite" {
		return errors.New("invite")
	}
	return nil
}
func (f *fakeRooms) PostConsultation(ctx context.Context, room, id, body string) (time.Time, error) {
	f.posts++
	if f.fail == "send" {
		return time.Time{}, errors.New("uncertain")
	}
	f.at = time.Now().UTC()
	return f.at, nil
}
func (f *fakeRooms) ConsultationReplies(ctx context.Context, room, user string, after, expires time.Time) ([]Reply, error) {
	if f.hook != nil {
		f.hook()
	}
	return f.replies, nil
}
func (f *fakeRooms) RemoveConsultation(ctx context.Context, room, user string) error {
	f.removes++
	if f.fail == "cleanup" {
		return errors.New("purge")
	}
	return nil
}
func fixture(t *testing.T) (*Service, *fakeRooms, Message) {
	t.Helper()
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	rooms := &fakeRooms{}
	s := New(st, "chat.internal", rooms)
	s.Token = strings.Repeat("t", 32)
	s.Read = func(context.Context, string) (Recipient, error) {
		return Recipient{Version: 1, ID: "alice", Extension: "203", Chat: true, Presence: "dnd", At: time.Now()}, nil
	}
	return s, rooms, Message{ID: strings.Repeat("b", 32), Opening: true, Recipient: "alice", Extension: "203", Language: "it", Body: "Synthetic call reason", Expires: time.Now().Add(time.Minute)}
}

const callID = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
const roomJID = "consultation-" + callID + "@conference.chat.internal"
const path = "/v1/consultations/" + callID

func request(t *testing.T, s *Service, method, suffix string, m Message, want int) string {
	t.Helper()
	data, _ := json.Marshal(m)
	r := httptest.NewRequest(method, path+suffix, bytes.NewReader(data))
	if want != 401 {
		r.Header.Set("Authorization", "Bearer "+s.Token)
	}
	w := httptest.NewRecorder()
	s.Handler().ServeHTTP(w, r)
	if w.Code != want {
		t.Fatalf("%s %s: got %d want %d", method, suffix, w.Code, want)
	}
	return w.Body.String()
}

func TestPrivateRoom(t *testing.T) {
	s, f, m := fixture(t)
	for _, op := range []struct{ method, suffix string }{{"POST", "/messages"}, {"GET", "/replies"}, {"DELETE", ""}} {
		request(t, s, op.method, op.suffix, m, 401)
	}
	m.Recipient = "bob"
	request(t, s, "POST", "/messages", m, 403)
	m.Recipient = "alice"
	request(t, s, "POST", "/messages", m, 204)
	request(t, s, "POST", "/messages", m, 204)
	m.Body = "changed"
	request(t, s, "POST", "/messages", m, 409)
	if f.creates != 1 || f.posts != 1 || !s.DND(t.Context(), "alice") {
		t.Fatal("duplicate send or missing DND")
	}
	if !s.MobileAllowed(roomJID, "alice") || s.MobileAllowed(roomJID, "bob") || s.MobileAllowed("Chiamata in attesa", "alice") {
		t.Fatal("mobile ownership")
	}
	f.replies = []Reply{
		{ID: "old", Text: "no", At: f.at},
		{ID: "ok", Text: "Accetto", At: f.at.Add(time.Microsecond)},
		{ID: "ok", Text: "Accetto", At: f.at.Add(time.Microsecond)},
		{ID: "late", Text: "no", At: m.Expires},
	}
	if !strings.Contains(request(t, s, "GET", "/replies", m, 200), "Accetto") {
		t.Fatal("plain reply lost")
	}
	if !strings.Contains(request(t, s, "GET", "/replies", m, 200), `"replies":[]`) {
		t.Fatal("reply replayed")
	}
	m.Opening = false
	m.ID = strings.Repeat("c", 32)
	request(t, s, "POST", "/messages", m, 204)
	if f.creates != 1 || f.posts != 2 {
		t.Fatal("recreated room")
	}
	f.hook = func() { request(t, s, "DELETE", "", m, 204) }
	request(t, s, "GET", "/replies", m, 410)
	if s.MobileAllowed(roomJID, "alice") {
		t.Fatal("closed mobile room")
	}
	request(t, s, "GET", "/replies", m, 410)
	request(t, s, "DELETE", "", m, 204)
	s.sweep(t.Context())
	if f.removes != 1 {
		t.Fatal("missing removal")
	}
	request(t, s, "POST", "/messages", m, 410)
}

func TestAvailabilityPromptsPreserveUnreadReplies(t *testing.T) {
	s, f, m := fixture(t)
	request(t, s, "POST", "/messages", m, 204)
	m.Opening, m.PreserveReplies = false, true
	m.ID, m.Body = strings.Repeat("c", 32), "Please become available"
	request(t, s, "POST", "/messages", m, 204)
	pending := Reply{ID: "pending", Text: "Rifiuto", At: f.at}
	m.ID, m.Body = strings.Repeat("d", 32), "Do you still want to accept?"
	request(t, s, "POST", "/messages", m, 204)
	m.PreserveReplies = false
	m.ID, m.Body = strings.Repeat("e", 32), "Could you clarify your reply?"
	request(t, s, "POST", "/messages", m, 204)
	fresh := Reply{ID: "fresh", Text: "Accetto", At: f.at.Add(time.Microsecond)}
	f.replies = []Reply{pending, fresh}
	for _, want := range []Reply{pending, fresh} {
		var got struct{ Replies []Reply }
		body := request(t, s, "GET", "/replies", m, 200)
		want.BeforePrompt = want.ID == pending.ID
		if err := json.Unmarshal([]byte(body), &got); err != nil || len(got.Replies) != 1 || got.Replies[0] != want {
			t.Fatalf("unexpected reply envelope: %s", body)
		}
	}
}

func TestClarificationPreservesUnreadRefusal(t *testing.T) {
	s, f, m := fixture(t)
	request(t, s, "POST", "/messages", m, 204)
	f.replies = []Reply{{ID: "refusal", Text: "Rifiuto", At: f.at.Add(time.Microsecond)}}
	m.Opening = false
	m.ID, m.Body = strings.Repeat("c", 32), "Caller clarification answer"
	request(t, s, "POST", "/messages", m, 204)
	f.replies = append(f.replies, Reply{ID: "fresh", Text: "Accetto", At: f.at.Add(time.Microsecond)})
	var got struct{ Replies []Reply }
	body := request(t, s, "GET", "/replies", m, 200)
	if err := json.Unmarshal([]byte(body), &got); err != nil || len(got.Replies) != 1 ||
		got.Replies[0].ID != "refusal" || !got.Replies[0].BeforePrompt {
		t.Fatalf("unread refusal missing or misclassified: %s", body)
	}
	body = request(t, s, "GET", "/replies", m, 200)
	got.Replies = nil
	if err := json.Unmarshal([]byte(body), &got); err != nil || len(got.Replies) != 1 ||
		got.Replies[0].ID != "fresh" || got.Replies[0].BeforePrompt {
		t.Fatalf("fresh reply missing or misclassified: %s", body)
	}
}

func TestRecoveryNeverRestoresDecisions(t *testing.T) {
	for _, failure := range []string{"invite", "send", "restart", "expired", "revoke", "cancel"} {
		t.Run(failure, func(t *testing.T) {
			s, f, m := fixture(t)
			f.fail = failure
			status := 204
			if failure == "invite" || failure == "send" || failure == "cancel" {
				status = 503
			}
			if failure == "cancel" {
				f.hook = func() { request(t, s, "DELETE", "", m, 204); s.sweep(t.Context()) }
			}
			request(t, s, "POST", "/messages", m, status)
			if failure == "cancel" && (f.posts != 0 || f.removes != 0) {
				t.Fatal("cleanup raced creation")
			}
			switch failure {
			case "restart":
				next := New(s.Store, s.Host, f)
				next.Token, next.Read = s.Token, s.Read
				s = next
			case "expired":
				s.known[callID].expires = time.Now()
			case "revoke":
				s.Read = func(context.Context, string) (Recipient, error) { return Recipient{}, nil }
				request(t, s, "GET", "/replies", m, 403)
			}
			request(t, s, "GET", "/replies", m, 410)
			f.fail = "cleanup"
			s.sweep(t.Context())
			pending, err := s.Store.PendingConsultations()
			if err != nil || pending[callID] != "alice" {
				t.Fatal("lost cleanup record")
			}
			f.fail = ""
			s.sweep(t.Context())
			pending, err = s.Store.PendingConsultations()
			if err != nil || len(pending) != 1 {
				t.Fatal("missing delayed verification")
			}
			s.verify[callID] = time.Now()
			s.sweep(t.Context())
			pending, err = s.Store.PendingConsultations()
			if err != nil || len(pending) != 0 || f.removes != 3 {
				t.Fatal("cleanup retry")
			}
			if failure != "revoke" {
				request(t, s, "POST", "/messages", m, 410)
			}
			if f.creates != 1 {
				t.Fatal("replayed create")
			}
		})
	}
}

func TestCloseBeforeCreateAndExpiry(t *testing.T) {
	s, f, m := fixture(t)
	request(t, s, "DELETE", "", m, 204)
	request(t, s, "POST", "/messages", m, 410)
	m.Expires = time.Now()
	request(t, s, "POST", "/messages", m, 400)
	if f.creates != 0 {
		t.Fatal("unexpected room")
	}
}

func TestRecipientReaderIsPrivateAndRejectsStaleState(t *testing.T) {
	if _, err := Reader("http://example.org:80", strings.Repeat("t", 32)); err == nil {
		t.Fatal("external service")
	}
	if _, err := Reader("http://user@127.0.0.1:80", strings.Repeat("t", 32)); err == nil {
		t.Fatal("URL credentials")
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+strings.Repeat("t", 32) {
			t.Error("scoped auth missing")
		}
		json.NewEncoder(w).Encode(Recipient{Version: 1, ID: "alice", Extension: "203", Chat: true, Presence: "online", Device: "online", At: time.Now().Add(-time.Minute)})
	}))
	defer server.Close()
	read, err := Reader(server.URL, strings.Repeat("t", 32))
	if err != nil {
		t.Fatal(err)
	}
	if _, err = read(context.Background(), "203"); err == nil {
		t.Fatal("stale state accepted")
	}
	for _, address := range []string{"0.0.0.0:8000", "[::]:8000", "example.org:8000"} {
		if Loopback(address) {
			t.Fatal(address)
		}
	}
}
