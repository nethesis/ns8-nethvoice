package api

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/nethesis/ns8-nethvoice/ejabberd/internal/address"
	"github.com/nethesis/ns8-nethvoice/ejabberd/internal/consultation"
	"github.com/nethesis/ns8-nethvoice/ejabberd/internal/store"
	"github.com/nethesis/ns8-nethvoice/ejabberd/internal/xmppc"
)

const testRoom = "consultation-0123456789abcdef0123456789abcdef"
const testJID = testRoom + "@conference.chat.internal"

func archiveFixture(t *testing.T) (*Server, *sql.DB) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "archive.db")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	if _, err = db.Exec(`CREATE TABLE archive(username TEXT,bare_peer TEXT,timestamp INTEGER,kind TEXT,txt TEXT,xml TEXT);
        CREATE TABLE muc_room(name TEXT,host TEXT)`); err != nil {
		t.Fatal(err)
	}
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return &Server{Host: "chat.internal", Store: st, Archive: &Archive{Path: path}}, db
}

func TestConsultationPostWaitsForArchiveCommit(t *testing.T) {
	s, db := archiveFixture(t)
	reader, err := s.Archive.open()
	if err != nil {
		t.Fatal(err)
	}
	const sender = "voice-agent-assistant@chat.internal"
	if _, err := db.Exec(`INSERT INTO archive(username,kind,bare_peer,timestamp,xml) VALUES (?,'groupchat',?,1,'<message id="earlier"/>')`, testJID, sender); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), time.Second)
	defer cancel()
	done := make(chan error, 1)
	go func() {
		time.Sleep(50 * time.Millisecond)
		_, err := db.Exec(`INSERT INTO archive(username,kind,bare_peer,timestamp,xml) VALUES (?,'groupchat',?,2,'<message id="current"/>')`, testJID, sender)
		done <- err
	}()
	at, err := waitForConsultationPost(ctx, reader, testJID, sender, "current")
	if insertErr := <-done; err != nil || insertErr != nil || at.UnixMicro() != 2 {
		t.Fatal(at, err, insertErr)
	}
}

func TestConsultationArchiveIdentity(t *testing.T) {
	s, db := archiveFixture(t)
	for _, m := range []struct {
		room, sender, kind string
		at                 int
	}{
		{testJID, "alice", "groupchat", 1}, {testJID, "alice", "groupchat", 2},
		{testJID, "bob", "groupchat", 3}, {testJID, consultation.Identity, "groupchat", 4},
		{"old@conference.chat.internal", "alice", "groupchat", 5}, {testJID, "alice", "chat", 6},
		{testJID, "alice", "groupchat", 7},
	} {
		_, err := db.Exec(`INSERT INTO archive VALUES (?,?,?,?,'Accetto','<message from="alice@chat.internal"><body>Accetto</body></message>')`, m.room, m.sender+"@chat.internal", m.at, m.kind)
		if err != nil {
			t.Fatal(err)
		}
	}
	replies, err := s.ConsultationReplies(t.Context(), testRoom, "alice", time.UnixMicro(1), time.UnixMicro(7))
	if err != nil || len(replies) != 1 || replies[0].Text != "Accetto" || replies[0].At.UnixMicro() != 2 {
		t.Fatalf("archive %v, %v", replies, err)
	}
	ro, _ := s.Archive.open()
	if _, err := ro.Exec("DELETE FROM archive"); err == nil {
		t.Fatal("archive writable")
	}
}

func TestConsultationStanza(t *testing.T) {
	for _, test := range []struct{ xml, want string }{
		{`<body>Accetto</body>`, "Accetto"},
		{`<body>Rifiuto</body>`, "Rifiuto"},
		{`<body>&gt; È☎&#10;Accetto</body><fallback xmlns="urn:xmpp:fallback:0" for="urn:xmpp:reply:0"><body start="0" end="5"/></fallback>`, "Accetto"},
		{`<body>&gt; Accetto&#10;┃ Accetto&#10;Digli che lo richiamo</body>`, "Digli che lo richiamo"},
		{`<body>&gt; Accetto</body>`, ""},
		{`<body>Accetto</body><fallback xmlns="urn:xmpp:fallback:0" for="urn:xmpp:reply:0"><body/></fallback>`, ""},
		{`<body>Accetto</body><x xmlns="jabber:x:oob"><url>file</url></x>`, ""},
		{`<body>Accetto</body><file-sharing xmlns="urn:xmpp:sfs:0"/>`, ""},
		{`<body>Accetto</body><retract xmlns="urn:xmpp:message-retract:1"/>`, ""},
		{`<body>Accetto</body><body>Rifiuto</body>`, ""},
		{`<body>Accetto`, ""},
	} {
		id, got := consultationText(`<message type="groupchat" id="a"><origin-id xmlns="urn:xmpp:sid:0" id="b"/>` + test.xml + `</message>`)
		if got != test.want || got != "" && id != "b" {
			t.Errorf("%s -> %s %q", test.xml, id, got)
		}
	}
}

func TestConsultationArchiveOverflowIsReported(t *testing.T) {
	s, db := archiveFixture(t)
	_, err := db.Exec(`WITH RECURSIVE stamps(n) AS (SELECT 2 UNION ALL SELECT n+1 FROM stamps WHERE n<130)
        INSERT INTO archive SELECT ?, 'alice@chat.internal', n, 'groupchat', 'quoted text',
        '<message><body>&gt; quoted text</body></message>' FROM stamps`, testJID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.ConsultationReplies(t.Context(), testRoom, "alice", time.UnixMicro(1), time.UnixMicro(200)); err == nil {
		t.Fatal("truncated archive reported as an empty poll")
	}
}

func TestConsultationAdministration(t *testing.T) {
	s, db := archiveFixture(t)
	calls := make(chan string, 10)
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		cmd := strings.TrimPrefix(r.URL.Path, "/")
		var data struct {
			Room, Name, User, With, Stanza string
			Users                          []string
			Options                        []struct{ Name, Value string }
		}
		if err := json.NewDecoder(r.Body).Decode(&data); err != nil {
			t.Error(err)
		}
		calls <- cmd + data.User
		switch cmd {
		case "create_room_with_opts":
			opts := map[string]string{}
			for _, opt := range data.Options {
				opts[opt.Name] = opt.Value
			}
			if data.Room != testRoom || opts["title"] != "Chiamata in attesa" || opts["members_only"] != "true" || opts["public"] != "false" || opts["public_list"] != "false" || opts["allow_user_invites"] != "false" ||
				opts["affiliations"] != "member=alice@chat.internal;member=voice-agent-assistant@chat.internal" ||
				opts["subscribers"] != "alice@chat.internal=alice=messages=config;voice-agent-assistant@chat.internal=voice-agent-assistant=messages=config" {
				t.Error(opts)
			}
		case "send_direct_invitation":
			if !reflect.DeepEqual(data.Users, []string{"alice@chat.internal"}) {
				t.Error(data.Users)
			}
			http.Error(w, "invitation failed", 500)
			return
		case "get_room_affiliations":
			w.Write([]byte(`[{"jid":"alice@chat.internal","affiliation":"member"},{"jid":"voice-agent-assistant@chat.internal","affiliation":"member"}]`))
			return
		case "destroy_room":
			if data.Name != testRoom {
				t.Error(data.Name)
			}
		case "send_stanza":
			if !strings.Contains(data.Stanza, "<destroy/>") || !strings.Contains(data.Stanza, testJID) {
				t.Error("missing removal")
			}
		case "remove_mam_for_user_with_peer":
			if data.With != testJID {
				t.Error(data.With)
			}
			if _, err := db.Exec("DELETE FROM archive WHERE username=? AND bare_peer=?", data.User, data.With); err != nil {
				t.Error(err)
			}
		}
		w.Write([]byte("0"))
	}))
	defer api.Close()
	s.EjabberdAPI = api.URL
	if err := s.CreateConsultation(t.Context(), testRoom, "alice", "it"); err == nil {
		t.Fatal("ignored invitation failure")
	}
	if _, err := db.Exec(`INSERT INTO archive(username,bare_peer) VALUES ('alice',?),('voice-agent-assistant',?),('alice','unrelated')`, testJID, testJID); err != nil {
		t.Fatal(err)
	}
	if err := s.RemoveConsultation(t.Context(), testRoom, "alice"); err != nil {
		t.Fatal(err)
	}
	close(calls)
	var got []string
	for cmd := range calls {
		got = append(got, cmd)
	}
	if strings.Join(got, ",") != "create_room_with_opts,send_direct_invitation,get_room_affiliations,destroy_room,send_stanza,remove_mam_for_user_with_peeralice,remove_mam_for_user_with_peervoice-agent-assistant" {
		t.Error(got)
	}
	var count int
	if err := db.QueryRow("SELECT count(*) FROM archive").Scan(&count); err != nil || count != 1 {
		t.Fatal(count, err)
	}
	if address.RoomThread(testJID, "Call waiting") != testJID || address.RoomThread("g-sales@conference.chat.internal", "Sales") != "Sales" {
		t.Fatal("wrong mobile address")
	}
}

func TestRemovalThroughPagedHistory(t *testing.T) {
	msgs := []xmppc.Message{{ID: "101", From: "alice"}, {ID: "102", From: "bob"}}
	if removalThrough(msgs, 200, false) != 102 || removalThrough(msgs, 200, true) != 200 ||
		removalThrough(msgs, 90, true) != 102 || removalThrough(nil, 200, false) != 0 {
		t.Fatal("removal cursor skipped over a message or deletion")
	}
}

func TestMobileRemovalOnlyTargetsDeliveredIDs(t *testing.T) {
	s, _ := archiveFixture(t)
	s.Retention = 30
	s.Store.PutAppMsgs("alice", []store.AppMsg{{SmsID: "123", Peer: testJID, Author: consultation.Identity},
		{SmsID: "127", Peer: testJID, Author: "alice"}, {SmsID: "456", Peer: "other", Author: "alice"}})
	if err := s.Store.MarkRoomRemoved(testJID); err != nil {
		t.Fatal(err)
	}
	if len(s.mobileRemovals("alice", "123", 150)) != 0 {
		t.Fatal("advanced past unread messages")
	}
	through := time.Now().UnixMicro()
	got := s.mobileRemovals("alice", "123", through)
	if len(got) != 1 || got[0].StreamID != testJID || got[0].ContentType != deleteType ||
		got[0].SmsText != `[{"scope":"everywhere","sms_id":"123"},{"scope":"everywhere","sms_id":"127"}]` {
		t.Fatal(got)
	}
	if len(s.mobileRemovals("alice", got[0].SmsID, through)) != 0 || len(s.mobileRemovals("bob", "1", through)) != 0 ||
		len(s.mobileRemovals("alice", "", through)) != 0 {
		t.Fatal("unexpected removal")
	}
	s.Store.PutAppMsgs("alice", []store.AppMsg{{SmsID: "late-origin", Peer: testJID, Author: "alice"}})
	late := s.mobileRemovals("alice", got[0].SmsID, time.Now().Add(time.Second).UnixMicro())
	if len(late) != 1 || !strings.Contains(late[0].SmsText, "late-origin") {
		t.Fatal("missed outgoing ID after purge")
	}
	delayedFetch := time.Now().Add(24 * time.Hour)
	s.Store.PruneConsultations(delayedFetch)
	s.Store.PruneAppMsgs(delayedFetch.AddDate(0, 0, -s.Retention-1))
	if delayed := s.mobileRemovals("alice", "123", delayedFetch.UnixMicro()); len(delayed) != 1 || delayed[0].SmsText != late[0].SmsText {
		t.Fatal("missed room deletion after a day offline", delayed)
	}
	if _, ok := s.Store.AppMsg("alice", "456"); !ok {
		t.Fatal("unrelated ID lost")
	}
	s.Store.PruneAppMsgs(delayedFetch)
	if _, ok := s.Store.AppMsg("alice", "123"); ok {
		t.Fatal("retained delivered IDs")
	}
	// Give a stale removal timestamp a receipt to join if pruning left it behind.
	s.Store.PutAppMsgs("alice", []store.AppMsg{{SmsID: "late-receipt", Peer: testJID, Author: "alice"}})
	if expired := s.mobileRemovals("alice", "123", delayedFetch.UnixMicro()); len(expired) != 0 {
		t.Fatal("retained room deletion past chat history retention", expired)
	}
	if address.RoomThread("g-sales@conference.chat.internal", testJID) == testJID {
		t.Fatal("title aliases consultation")
	}
}

func TestMobileConsultationReceiptGetsRoomRetractionID(t *testing.T) {
	s, _ := archiveFixture(t)
	receipt := store.AppMsg{SmsID: "123", Peer: testJID, Author: "alice"}
	legacy := store.AppMsg{SmsID: "124", Ref: "origin-id", Peer: testJID, Author: "alice"}
	s.Store.PutAppMsgs("alice", []store.AppMsg{receipt, legacy})
	for _, msg := range []store.AppMsg{receipt, legacy} {
		msg.Ref = "room-" + msg.SmsID
		s.Store.PutAppMsgs("alice", []store.AppMsg{msg, {SmsID: msg.SmsID, Peer: testJID, Author: "alice"}})
		if got, ok := s.Store.AppMsg("alice", msg.SmsID); !ok || got != msg {
			t.Fatalf("room reference missing from receipt: %+v", got)
		}
	}
}

func TestIncompleteRoomPurge(t *testing.T) {
	s, db := archiveFixture(t)
	if _, err := db.Exec(`INSERT INTO archive(username,kind) VALUES (?,'groupchat')`, testJID); err != nil {
		t.Fatal(err)
	}
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/get_room_affiliations":
			http.Error(w, "The room does not exist.", 400)
			return
		case "/create_room_with_opts":
			var args struct {
				Options []struct{ Name, Value string }
			}
			if json.NewDecoder(r.Body).Decode(&args) != nil {
				t.Error("bad request")
			}
			for _, opt := range args.Options {
				if opt.Name == "affiliations" || opt.Name == "subscribers" {
					t.Error("exposed orphan messages")
				}
			}
			if _, err := db.Exec("INSERT INTO muc_room VALUES (?,?)", testRoom, "conference.chat.internal"); err != nil {
				t.Error(err)
			}
		case "/destroy_room":
			if _, err := db.Exec("DELETE FROM archive WHERE username=?", testJID); err != nil {
				t.Error(err)
			}
			if _, err := db.Exec("DELETE FROM muc_room WHERE name=?", testRoom); err != nil {
				t.Error(err)
			}
		case "/remove_mam_for_user_with_peer":
			if _, err := db.Exec("DELETE FROM archive WHERE bare_peer=?", testJID); err != nil {
				t.Error(err)
			}
		}
		w.Write([]byte("0"))
	}))
	defer api.Close()
	s.EjabberdAPI = api.URL
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
	defer cancel()
	if err := s.RemoveConsultation(ctx, testRoom, "alice"); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec("INSERT INTO archive(username,bare_peer,kind) VALUES ('alice',?,'chat')", testJID); err != nil {
		t.Fatal(err)
	}
	if err := s.RemoveConsultation(ctx, testRoom, "alice"); err != nil {
		t.Fatal(err)
	}
}
