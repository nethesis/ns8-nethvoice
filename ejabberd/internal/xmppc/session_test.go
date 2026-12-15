package xmppc

import (
	"encoding/xml"
	"io"
	"strings"
	"testing"

	"github.com/nethesis/ns8-nethvoice/ejabberd/internal/ns"
	"mellium.im/xmpp/mux"
	"mellium.im/xmpp/stanza"
)

func TestArchivePreservesDirectReply(t *testing.T) {
	const result = `<message xmlns="jabber:client"><result xmlns="urn:xmpp:mam:2" queryid="query" id="archive-id">
	  <forwarded xmlns="urn:xmpp:forward:0">
	    <delay xmlns="urn:xmpp:delay" stamp="2026-12-10T17:00:00Z"/>
	    <message xmlns="jabber:client" type="chat" from="alice@chat.internal/cti" to="voice-agent-assistant@chat.internal">
	      <body>&gt; È in attesa&#10;Accetto</body>
	      <reply xmlns="urn:xmpp:reply:0" id="call-request" to="voice-agent-assistant@chat.internal"/>
	      FALLBACK
	    </message>
	  </forwarded>
</result></message>`
	for _, test := range []struct {
		name, fallback string
		quoteEnd       int
	}{
		{"absent", "", 0},
		{"prefix", `<fallback xmlns="urn:xmpp:fallback:0" for="urn:xmpp:reply:0"><body start="0" end="14"/></fallback>`, 14},
		{"whole body", `<fallback xmlns="urn:xmpp:fallback:0" for="urn:xmpp:reply:0"><body/></fallback>`, 21},
		{"multiple ranges", `<fallback xmlns="urn:xmpp:fallback:0" for="urn:xmpp:reply:0"><body start="14" end="21"/><body start="0" end="14"/></fallback>`, 21},
	} {
		t.Run(test.name, func(t *testing.T) {
			input := strings.Replace(result, "FALLBACK", test.fallback, 1)
			stream := struct {
				*xml.Decoder
				*xml.Encoder
			}{xml.NewDecoder(strings.NewReader(input)), xml.NewEncoder(io.Discard)}
			ses := Session{queries: map[string][]Message{"query": nil}}
			start, err := stream.Token()
			if err != nil {
				t.Fatal(err)
			}
			message := start.(xml.StartElement)
			handler := mux.New(stanza.NSClient, mux.MessageFunc(stanza.NormalMessage, xml.Name{Space: ns.MAM, Local: "result"}, ses.onResult))
			if err := handler.HandleXMPP(stream, &message); err != nil {
				t.Fatal(err)
			}
			messages := ses.queries["query"]
			if len(messages) != 1 || messages[0].ReplyID != "call-request" ||
				messages[0].ReplyTo != "voice-agent-assistant@chat.internal" ||
				messages[0].QuoteStart != 0 || messages[0].QuoteEnd != test.quoteEnd {
				t.Fatalf("unexpected reply metadata in archive result: %+v", messages)
			}
		})
	}
}
