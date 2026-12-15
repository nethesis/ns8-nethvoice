package main

import (
	"database/sql"
	"net"
	"path/filepath"
	"strings"
	"testing"

	"github.com/nethesis/ns8-nethvoice/ejabberd/internal/api"
	"github.com/nethesis/ns8-nethvoice/ejabberd/internal/store"
)

func TestArchiveWriteDuringRead(t *testing.T) {
	path := filepath.Join(t.TempDir(), "chat.db")
	for i := 0; i < 2; i++ {
		if err := prepareArchive(path); err != nil {
			t.Fatal(err)
		}
	}
	writer, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer writer.Close()
	if _, err := writer.Exec("CREATE TABLE archive(id INTEGER); INSERT INTO archive VALUES (1)"); err != nil {
		t.Fatal(err)
	}
	reader, err := sql.Open("sqlite", "file:"+path+"?mode=ro")
	if err != nil {
		t.Fatal(err)
	}
	defer reader.Close()
	rows, err := reader.Query("SELECT id FROM archive")
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	if !rows.Next() {
		t.Fatal("no archive row")
	}
	if _, err := writer.Exec("INSERT INTO archive VALUES (2)"); err != nil {
		t.Fatalf("read-only gateway blocked ejabberd insert: %v", err)
	}
}

func TestOptionalConsultationCannotBlockChatStartup(t *testing.T) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	t.Setenv("VOICE_AGENT_RECIPIENT_URL", "http://127.0.0.1:12345")
	t.Setenv("VOICE_AGENT_RECIPIENT_TOKEN", strings.Repeat("r", 32))
	t.Setenv("VOICE_AGENT_CHAT_TOKEN", strings.Repeat("c", 32))
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	for _, addr := range []string{"", "127.0.0.1:", listener.Addr().String()} {
		t.Setenv("CHAT_CONSULTATION_LISTEN", addr)
		if srv := startConsultation(t.Context(), &api.Server{Store: st}, nil); srv != nil {
			t.Fatalf("unexpected consultation listener at %q", addr)
		}
	}
}
