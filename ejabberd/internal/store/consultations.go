package store

import "time"

// Reserve before the first ejabberd operation, including a possibly interrupted create.
func (s *Store) ReserveConsultation(id, recipient string, expires time.Time) (bool, error) {
	res, err := s.db.Exec(`INSERT INTO consultation_rooms(id,recipient,expires) VALUES(?,?,?) ON CONFLICT(id) DO NOTHING`, id, recipient, expires.UnixMicro())
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n == 1, err
}

func (s *Store) FinishConsultation(id string) error {
	_, err := s.db.Exec(`UPDATE consultation_rooms SET recipient='' WHERE id=?`, id)
	return err
}

// Pending rows are never pruned by age. Only a verified purge can retire one.
func (s *Store) PendingConsultations() (map[string]string, error) {
	rows, err := s.db.Query(`SELECT id,recipient FROM consultation_rooms WHERE recipient<>''`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	pending := map[string]string{}
	for rows.Next() {
		var id, recipient string
		if err := rows.Scan(&id, &recipient); err != nil {
			return nil, err
		}
		pending[id] = recipient
	}
	return pending, rows.Err()
}

func (s *Store) PruneConsultations(now time.Time) {
	s.db.Exec(`DELETE FROM consultation_rooms WHERE recipient='' AND expires < ?`, now.Add(-2*time.Minute).UnixMicro())
	cutoff := now.Add(-2 * time.Minute).UnixMicro()
	s.db.Exec(`DELETE FROM app_msgs WHERE peer IN (SELECT peer FROM app_room_removals WHERE at < ?)`, cutoff)
	s.db.Exec(`DELETE FROM app_room_removals WHERE at < ?`, cutoff)
	// Retire old direct-message receipts after an upgrade.
	s.db.Exec(`DELETE FROM meta WHERE key LIKE 'consultation:%' AND unixepoch(json_extract(value,'$.expires_at')) < ?`, now.Add(-2*time.Minute).Unix())
}

// Keep only a short-lived deletion timestamp. Message IDs come from the
// existing per-account record of what was actually handed to the app.
func (s *Store) MarkRoomRemoved(jid string) error {
	_, err := s.db.Exec(`INSERT OR IGNORE INTO app_room_removals(peer,at) VALUES (?,?)`, jid, time.Now().UnixMicro())
	return err
}

type RoomRemoval struct {
	Peer string
	At   int64
	IDs  []string
}

func (s *Store) RoomRemovals(user string, after int64) []RoomRemoval {
	rows, err := s.db.Query(`SELECT r.peer,r.at,m.sms_id FROM app_room_removals r JOIN app_msgs m ON m.peer=r.peer
        WHERE m.username=? AND r.at>? ORDER BY r.at,r.peer,m.sms_id`, user, after)
	if err != nil {
		return nil
	}
	defer rows.Close()
	var result []RoomRemoval
	for rows.Next() {
		var peer, id string
		var at int64
		if rows.Scan(&peer, &at, &id) != nil {
			return nil
		}
		if len(result) == 0 || result[len(result)-1].Peer != peer {
			result = append(result, RoomRemoval{Peer: peer, At: at})
		}
		m := &result[len(result)-1]
		m.IDs = append(m.IDs, id)
	}
	return result
}
