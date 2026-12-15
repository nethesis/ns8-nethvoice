# ejabberd

Image `nethvoice-ejabberd`: the official ejabberd plus two Go programs.

- `chat-extauth`: ejabberd external auth; the password is the CTI JWT (Chat permission required).
- `chat-gateway`: XEP-0357 push (Web Push, Acrobits PNM), the Acrobits `fetch_messages`, `send_message`, `push_token_report`, `account_removal_report` services, text search in the archive (`GET /chat-gw/search`, read-only on ejabberd's database: MAM has no text search on SQLite), and the account's groups with their pictures (`GET /chat-gw/groups`, for the mobile app's contacts through ctiapp-authproxy).

```sh
go vet ./...
```

Only errors reach the journal. To see everything else (deliveries, connections, accounts retired):

```sh
runagent -m nethvoice1 python3 -c 'import agent; agent.set_env("CHAT_DEBUG", "1")'
runagent -m nethvoice1 systemctl --user restart chat-server chat-gateway
```

Set it back to `0` the same way.

## Private call consultation transport

The optional `CHAT_CONSULTATION_LISTEN=127.0.0.1:<port>` listener uses a separate
route table and `VOICE_AGENT_CHAT_TOKEN` (at least 32 random characters). It exposes
only authenticated consultation operations. `VOICE_AGENT_RECIPIENT_URL` and
`VOICE_AGENT_RECIPIENT_TOKEN` point to the scoped FreePBX loopback service. Never expose
these through the public gateway or reverse proxy. The NS8 module provisions them.

`voice-agent-assistant` is a reserved XMPP service identity. The gateway derives its
short-lived password internally; Satellite never receives the component secret.

Deploy the gateway, Satellite, CTI server, chat server unit and rendered chat
server configuration together. Before ejabberd starts, the unit runs
`chat-gateway --prepare-archive` as the archive owner in a network-isolated
container to enable SQLite write-ahead logging. This lets ejabberd persist
messages while the gateway reads the archive. Keep the existing SQLite backup
procedure so snapshots include committed writes in the WAL.
The private routes are scoped to one random 32-hex consultation ID.

| Route | Behavior |
| --- | --- |
| `POST /v1/consultations/{id}/messages` | Send a message. The opening post reserves the room and subscribes the two members. Follow-ups keep the verified recipient and deadline. Each post has a separate idempotency key. |
| `GET /v1/consultations/{id}/replies` | Consume at most one new plain-text answer after the latest assistant post. |
| `DELETE /v1/consultations/{id}` | Immediately invalidate the consultation and schedule cleanup. Repeated closes are safe. |

The CTI group creation path installs member affiliations and MucSub subscriptions.
Each `consultation-<id>@conference.<host>` is private and created only through
the local administration socket. That address also identifies the thread for
mobile contacts, pushes, fetches and replies. The displayed title is localized.
Only the verified colleague's room archive rows qualify, using the server's
bare peer and microsecond timestamps. The archive mount stays read-only.

The gateway journals the ID, recipient and expiry before creation. On startup
it treats unfinished rooms as abandoned, even with the private listener disabled.
It destroys the room, sends removal notices and purges both subscribers' copies.
An additional pass catches late writes. Failed cleanup remains pending. Completed
IDs expire shortly after the original deadline. Live decisions and message hashes
exist only in memory. Device notifications and local copies can outlive the room.

Run `go test ./...` and `go vet ./...`. The voice-agent runner exercises a real
invitation, plain replies, archive cleanup, DND reconfirmation, hangup and timeout.
Check CTI, NethLink and mobile on the installed client versions before rollout.
