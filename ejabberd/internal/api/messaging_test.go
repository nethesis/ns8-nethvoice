package api

import (
	"context"
	"testing"
)

func TestDirectMessageArchiveOwnershipAndReply(t *testing.T) {
	server, db := archiveFixture(t)
	if _, err := db.Exec(`ALTER TABLE archive ADD COLUMN origin_id TEXT`); err != nil {
		t.Fatal(err)
	}
	for _, row := range []struct {
		user, peer  string
		stamp       int
		origin, xml string
	}{
		{"bob", "voice-agent.alice@chat.internal", 1, "spoofed", `<message from="bob@chat.internal/device"><body>outgoing</body></message>`},
		{"bob", "voice-agent.alice@chat.internal", 2, "verified", `<message from="voice-agent.alice@chat.internal/agent"><body>delivered</body></message>`},
		{"voice-agent.alice", "bob@chat.internal", 3, "response", `<message from="bob@chat.internal/device" id="response"><body>yes</body><reply xmlns="urn:xmpp:reply:0" id="verified" to="voice-agent.alice@chat.internal"/></message>`},
		{"voice-agent.alice", "bob@chat.internal", 4, "outbound", `<message from="voice-agent.alice@chat.internal/device"><body>outbound</body></message>`},
		{"voice-agent.bob", "bob@chat.internal", 5, "other", `<message from="bob@chat.internal/device"><body>for another agent</body></message>`},
	} {
		if _, err := db.Exec("INSERT INTO archive(username,bare_peer,timestamp,kind,xml,origin_id) VALUES (?,?,?,'chat',?,?)",
			row.user, row.peer, row.stamp, row.xml, row.origin); err != nil {
			t.Fatal(err)
		}
	}
	ctx := context.Background()
	for id, want := range map[string]bool{"verified": true, "spoofed": false, "absent": false} {
		if found, err := server.HasDirect(ctx, "voice-agent.alice", "bob", id); err != nil || found != want {
			t.Fatalf("receipt %s: found=%v err=%v", id, found, err)
		}
	}
	replies, cursor, err := server.ReadDirect(ctx, "voice-agent.alice", 0)
	if err != nil || cursor != 4 || len(replies) != 1 || replies[0].Reply != "verified" || replies[0].User != "bob" {
		t.Fatalf("invalid direct replies: %+v %d %v", replies, cursor, err)
	}
}
