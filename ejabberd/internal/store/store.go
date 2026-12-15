// Package store is the gateway's SQLite: push registrations and a few settings.
// Messages are never stored here, only the ids the app knows them by; the archive is ejabberd's MAM.
package store

import (
	"database/sql"
	"path/filepath"
	"time"

	"github.com/nethesis/ns8-nethvoice/ejabberd/internal/address"
	_ "modernc.org/sqlite"
)

type Store struct{ db *sql.DB }

// WebSub is a browser Web Push subscription bound to an XMPP push node.
type WebSub struct {
	Node, Username, Endpoint, P256dh, Auth string
}

// PNMToken is an Acrobits device, as reported by push_token_report, bound to a node.
type PNMToken struct {
	Node, Username, Selector, Token, AppID string
}

func Open(dir string) (*Store, error) {
	db, err := sql.Open("sqlite", filepath.Join(dir, "chat-gw.db")+"?_pragma=journal_mode(WAL)&_pragma=busy_timeout(5000)")
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	for _, q := range []string{
		`CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
		`CREATE TABLE IF NOT EXISTS web_subs (node TEXT PRIMARY KEY, username TEXT NOT NULL, endpoint TEXT NOT NULL, p256dh TEXT NOT NULL, auth TEXT NOT NULL, created INTEGER NOT NULL)`,
		`CREATE TABLE IF NOT EXISTS pnm_tokens (node TEXT PRIMARY KEY, username TEXT NOT NULL, selector TEXT NOT NULL, token TEXT NOT NULL, app_id TEXT NOT NULL, created INTEGER NOT NULL)`,
		`CREATE INDEX IF NOT EXISTS web_subs_user ON web_subs(username)`,
		`CREATE UNIQUE INDEX IF NOT EXISTS web_subs_endpoint ON web_subs(endpoint)`,
		`CREATE INDEX IF NOT EXISTS pnm_tokens_user ON pnm_tokens(username)`,
		`CREATE INDEX IF NOT EXISTS pnm_tokens_account ON pnm_tokens(username, selector)`,
		`CREATE TABLE IF NOT EXISTS users (username TEXT PRIMARY KEY, name TEXT NOT NULL DEFAULT '', missing_since INTEGER NOT NULL DEFAULT 0, inactive INTEGER NOT NULL DEFAULT 0)`,
		`CREATE TABLE IF NOT EXISTS upload_info (link TEXT PRIMARY KEY, size INTEGER NOT NULL, hash TEXT NOT NULL)`,
		`DROP TABLE IF EXISTS group_access`, // CTI group rooms follow the group members only
		`CREATE TABLE IF NOT EXISTS cti_rooms (slug TEXT PRIMARY KEY, name TEXT NOT NULL)`,
		// Unfinished consultations survive a crash only for cleanup. A blank
		// recipient marks a completed cleanup until retries can no longer arrive.
		`CREATE TABLE IF NOT EXISTS consultation_rooms (id TEXT PRIMARY KEY, recipient TEXT NOT NULL, expires INTEGER NOT NULL)`,
		`CREATE TABLE IF NOT EXISTS app_room_removals (peer TEXT PRIMARY KEY, at INTEGER NOT NULL)`,
		// The app knows a message by its id in its own archive; a retraction names it otherwise.
		`CREATE TABLE IF NOT EXISTS app_msgs (username TEXT NOT NULL, sms_id TEXT NOT NULL, ref TEXT NOT NULL, peer TEXT NOT NULL, author TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (username, sms_id))`,
		`CREATE INDEX IF NOT EXISTS app_msgs_peer ON app_msgs(peer)`,
		`CREATE INDEX IF NOT EXISTS app_msgs_ref ON app_msgs(username, peer, ref)`,
		// Deleted in the app for that person only.
		`CREATE TABLE IF NOT EXISTS user_prefs (username TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (username, key))`,
		`CREATE TABLE IF NOT EXISTS app_hidden (username TEXT NOT NULL, sms_id TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (username, sms_id))`,
		// People outside the PBX invited to a room by link.
	} {
		if _, err := db.Exec(q); err != nil {
			return nil, err
		}
	}
	// Columns added later: an older database gets them; on a current one the statement fails harmlessly.
	for _, q := range []string{
		`ALTER TABLE pnm_tokens ADD COLUMN last_seen INTEGER NOT NULL DEFAULT 0`,
		`ALTER TABLE pnm_tokens ADD COLUMN pending_since INTEGER NOT NULL DEFAULT 0`,
	} {
		_, _ = db.Exec(q)
	}
	st := &Store{db}
	if err := st.initExt(); err != nil {
		return nil, err
	}
	return st, nil
}

func (s *Store) Meta(key string) (string, error) {
	var v string
	err := s.db.QueryRow(`SELECT value FROM meta WHERE key = ?`, key).Scan(&v)
	if err == sql.ErrNoRows {
		return "", nil
	}
	return v, err
}

func (s *Store) SetMeta(key, value string) error {
	_, err := s.db.Exec(`INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, key, value)
	return err
}

// PutWebSub stores a browser subscription: same endpoint and user keep the node,
// a new user on the same browser gets a new one.
func (s *Store) PutWebSub(w WebSub) (node string, err error) {
	var owner string
	err = s.db.QueryRow(`SELECT node, username FROM web_subs WHERE endpoint = ?`, w.Endpoint).Scan(&node, &owner)
	switch {
	case err == nil && owner == w.Username:
		_, err = s.db.Exec(`UPDATE web_subs SET p256dh = ?, auth = ? WHERE node = ?`, w.P256dh, w.Auth, node)
		return node, err
	case err == nil:
		if _, err := s.db.Exec(`DELETE FROM web_subs WHERE node = ?`, node); err != nil {
			return "", err
		}
	case err != sql.ErrNoRows:
		return "", err
	}
	_, err = s.db.Exec(`INSERT INTO web_subs(node, username, endpoint, p256dh, auth, created) VALUES(?,?,?,?,?,?)`,
		w.Node, w.Username, w.Endpoint, w.P256dh, w.Auth, time.Now().Unix())
	return w.Node, err
}

func (s *Store) WebSub(node string) (*WebSub, error) {
	w := &WebSub{}
	err := s.db.QueryRow(`SELECT node, username, endpoint, p256dh, auth FROM web_subs WHERE node = ?`, node).Scan(&w.Node, &w.Username, &w.Endpoint, &w.P256dh, &w.Auth)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	return w, err
}

func (s *Store) DeleteWebSub(node, username string) error {
	_, err := s.db.Exec(`DELETE FROM web_subs WHERE node = ? AND (username = ? OR ? = '')`, node, username, username)
	return err
}

// PutPNM stores an Acrobits device; a known account and selector keep their (random) node.
func (s *Store) PutPNM(t PNMToken) (node string, err error) {
	if t.Token != "" {
		s.dropOtherOwners(t)
	}
	err = s.db.QueryRow(`SELECT node FROM pnm_tokens WHERE username = ? AND selector = ?`, t.Username, t.Selector).Scan(&node)
	if err == nil {
		_, err = s.db.Exec(`UPDATE pnm_tokens SET token = ?, app_id = ? WHERE node = ?`, t.Token, t.AppID, node)
		return node, err
	}
	if err != sql.ErrNoRows {
		return "", err
	}
	_, err = s.db.Exec(`INSERT INTO pnm_tokens(node, username, selector, token, app_id, created) VALUES(?,?,?,?,?,?)`,
		t.Node, t.Username, t.Selector, t.Token, t.AppID, time.Now().Unix())
	return t.Node, err
}

// dropOtherOwners: a device token belongs to whoever registered it last (a shared phone changes user).
func (s *Store) dropOtherOwners(t PNMToken) {
	_, _ = s.db.Exec(`DELETE FROM pnm_tokens WHERE token = ? AND username <> ?`, t.Token, t.Username)
}

// UploadInfo is the size and CRC32 of one of our uploads, once read.
func (s *Store) UploadInfo(link string) (size int64, hash string, ok bool) {
	ok = s.db.QueryRow(`SELECT size, hash FROM upload_info WHERE link = ?`, link).Scan(&size, &hash) == nil
	return
}

func (s *Store) PutUploadInfo(link string, size int64, hash string) {
	_, _ = s.db.Exec(`INSERT OR REPLACE INTO upload_info(link, size, hash) VALUES(?,?,?)`, link, size, hash)
}

func (s *Store) PNM(node string) (*PNMToken, error) {
	t := &PNMToken{}
	err := s.db.QueryRow(`SELECT node, username, selector, token, app_id FROM pnm_tokens WHERE node = ?`, node).Scan(&t.Node, &t.Username, &t.Selector, &t.Token, &t.AppID)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	return t, err
}

func (s *Store) DeletePNM(node string) error {
	_, err := s.db.Exec(`DELETE FROM pnm_tokens WHERE node = ?`, node)
	return err
}

// DeletePNMToken: the app logged out; only the device holding the token can name it.
func (s *Store) DeletePNMToken(username, selector, token string) (bool, error) {
	res, err := s.db.Exec(`DELETE FROM pnm_tokens WHERE username = ? AND selector = ? AND token = ?`, username, selector, token)
	if err != nil {
		return false, err
	}
	n, _ := res.RowsAffected()
	return n > 0, nil
}

// Seen records that the app of this account called the gateway: it is logged in and answering.
func (s *Store) Seen(username string) {
	_, _ = s.db.Exec(`UPDATE pnm_tokens SET last_seen = ?, pending_since = 0 WHERE username = ?`, time.Now().Unix(), username)
}

// Pushed records a push the phone has not answered yet; the first unanswered one counts.
func (s *Store) Pushed(node string) {
	_, _ = s.db.Exec(`UPDATE pnm_tokens SET pending_since = ? WHERE node = ? AND pending_since = 0`, time.Now().Unix(), node)
}

// PNMUsers: accounts with an app seen in the last week and no push unanswered for 3 minutes
// (a logged-in app fetches right after a push; the app never reports a logout).
func (s *Store) PNMUsers() ([]string, error) {
	now := time.Now().Unix()
	rows, err := s.db.Query(`SELECT DISTINCT username FROM pnm_tokens
		WHERE MAX(last_seen, created) > ? AND (pending_since = 0 OR pending_since > ?)`, now-7*24*3600, now-3*60)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var users []string
	for rows.Next() {
		var u string
		if err := rows.Scan(&u); err != nil {
			return nil, err
		}
		users = append(users, u)
	}
	return users, rows.Err()
}

// ChatUser is an account the gateway has seen: missing once gone from the CTI users,
// inactive after the grace period (its history stays, it is out of groups and pushes).
type ChatUser struct {
	Username, Name string
	MissingSince   int64
	Inactive       bool
}

// SeenUser records an account that used the chat, with its current name: the one shown once it is gone.
func (s *Store) SeenUser(username, name string) {
	_, _ = s.db.Exec(`INSERT INTO users (username, name) VALUES (?, ?)
		ON CONFLICT(username) DO UPDATE SET name = excluded.name WHERE excluded.name != '' AND excluded.name != users.name`, username, name)
}

func (s *Store) ChatUsers() ([]ChatUser, error) {
	rows, err := s.db.Query(`SELECT username, name, missing_since, inactive FROM users`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []ChatUser
	for rows.Next() {
		var u ChatUser
		if err := rows.Scan(&u.Username, &u.Name, &u.MissingSince, &u.Inactive); err != nil {
			return nil, err
		}
		out = append(out, u)
	}
	return out, rows.Err()
}

// SetPresent: in the CTI users (again), with its current name.
func (s *Store) SetPresent(username, name string) error {
	_, err := s.db.Exec(`UPDATE users SET name = ?, missing_since = 0, inactive = 0 WHERE username = ?`, name, username)
	return err
}

func (s *Store) SetMissing(username string, since int64) error {
	_, err := s.db.Exec(`UPDATE users SET missing_since = ? WHERE username = ?`, since, username)
	return err
}

// SetInactive retires an account: its push registrations go, the row stays for its name.
func (s *Store) SetInactive(username string) error {
	for _, q := range []string{`DELETE FROM web_subs WHERE username = ?`, `DELETE FROM pnm_tokens WHERE username = ?`, `UPDATE users SET inactive = 1 WHERE username = ?`} {
		if _, err := s.db.Exec(q, username); err != nil {
			return err
		}
	}
	return nil
}

// Away: missing or inactive, so nothing is pushed to its devices.
func (s *Store) Away(username string) bool {
	var n int
	_ = s.db.QueryRow(`SELECT COUNT(*) FROM users WHERE username = ? AND (missing_since > 0 OR inactive = 1)`, username).Scan(&n)
	return n > 0
}

func (s *Store) IsInactive(username string) bool {
	var n int
	_ = s.db.QueryRow(`SELECT COUNT(*) FROM users WHERE username = ? AND inactive = 1`, username).Scan(&n)
	return n > 0
}

// CTIRooms are the rooms made for CTI groups: slug -> name last given.
func (s *Store) CTIRooms() (map[string]string, error) {
	rows, err := s.db.Query(`SELECT slug, name FROM cti_rooms`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]string{}
	for rows.Next() {
		var slug, name string
		if err := rows.Scan(&slug, &name); err != nil {
			return nil, err
		}
		out[slug] = name
	}
	return out, rows.Err()
}

func (s *Store) PutCTIRoom(slug, name string) {
	_, _ = s.db.Exec(`INSERT OR REPLACE INTO cti_rooms (slug, name) VALUES (?, ?)`, slug, name)
}

func (s *Store) DeleteCTIRoom(slug string) {
	_, _ = s.db.Exec(`DELETE FROM cti_rooms WHERE slug = ?`, slug)
}

// AppMsg is a message as the app knows it: ref is its origin-id, or the room's id in a group.
type AppMsg struct {
	SmsID, Ref, Peer, Author string
}

func (s *Store) PutAppMsgs(username string, msgs []AppMsg) {
	if len(msgs) == 0 {
		return
	}
	tx, err := s.db.Begin()
	if err != nil {
		return
	}
	now := time.Now().Unix()
	for _, m := range msgs {
		res, err := tx.Exec(`INSERT OR IGNORE INTO app_msgs (username, sms_id, ref, peer, author, at) VALUES (?,?,?,?,?,?)`, username, m.SmsID, m.Ref, m.Peer, m.Author, now)
		if err == nil && address.IsConsultation(m.Peer) {
			// A send or fetch already in progress during closure may finish
			// after the phone has consumed the first deletion notification.
			if n, _ := res.RowsAffected(); n == 1 {
				_, _ = tx.Exec(`UPDATE app_room_removals SET at=max(at+1,?) WHERE peer=?`, time.Now().UnixMicro(), m.Peer)
			} else if m.Ref != "" {
				// An archive fetch can supply the room stanza ID missing from
				// a delivery receipt, or replace a legacy sender origin ID.
				_, _ = tx.Exec(`UPDATE app_msgs SET ref=? WHERE username=? AND sms_id=? AND peer=? AND author=? AND ref<>?`,
					m.Ref, username, m.SmsID, m.Peer, m.Author, m.Ref)
			}
		}
	}
	_ = tx.Commit()
}

func (s *Store) AppMsg(username, smsID string) (AppMsg, bool) {
	m := AppMsg{SmsID: smsID}
	err := s.db.QueryRow(`SELECT ref, peer, author FROM app_msgs WHERE username = ? AND sms_id = ?`, username, smsID).Scan(&m.Ref, &m.Peer, &m.Author)
	return m, err == nil
}

// AppMsgIDs are the app's ids of author's message ref with peer.
func (s *Store) AppMsgIDs(username, peer, ref, author string) []string {
	rows, err := s.db.Query(`SELECT sms_id FROM app_msgs WHERE username = ? AND peer = ? AND ref = ? AND author = ?`, username, peer, ref, author)
	if err != nil {
		return nil
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		if rows.Scan(&id) == nil {
			ids = append(ids, id)
		}
	}
	return ids
}

func (s *Store) Hide(username, smsID string) {
	_, _ = s.db.Exec(`INSERT OR IGNORE INTO app_hidden (username, sms_id, at) VALUES (?,?,?)`, username, smsID, time.Now().Unix())
}

func (s *Store) Hidden(username string) map[string]bool {
	out := map[string]bool{}
	rows, err := s.db.Query(`SELECT sms_id FROM app_hidden WHERE username = ?`, username)
	if err != nil {
		return out
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		if rows.Scan(&id) == nil {
			out[id] = true
		}
	}
	return out
}

// PruneAppMsgs forgets ids older than the longest history the archive keeps.
func (s *Store) PruneAppMsgs(before time.Time) {
	for _, q := range []string{`DELETE FROM app_msgs WHERE at < ?`, `DELETE FROM app_hidden WHERE at < ?`} {
		_, _ = s.db.Exec(q, before.Unix())
	}
	// An offline phone can fetch the deletion after the consultation has expired.
	_, _ = s.db.Exec(`DELETE FROM app_room_removals WHERE at < ?`, before.UnixMicro())
}

// Pref is one of a person's chat settings, "" when never set.
func (s *Store) Pref(username, key string) string {
	var v string
	_ = s.db.QueryRow(`SELECT value FROM user_prefs WHERE username = ? AND key = ?`, username, key).Scan(&v)
	return v
}

func (s *Store) SetPref(username, key, value string) error {
	_, err := s.db.Exec(`INSERT OR REPLACE INTO user_prefs (username, key, value) VALUES (?,?,?)`, username, key, value)
	return err
}
