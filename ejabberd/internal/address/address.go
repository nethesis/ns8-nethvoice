// Package address: the tenant's XMPP addresses, how they are built and read.
package address

import (
	"regexp"
	"strings"
)

// The services ejabberd runs beside the tenant's domain.
func MUC(host string) string    { return "conference." + host }
func Push(host string) string   { return "push." + host }
func Upload(host string) string { return "upload." + host }

// IsRoom tells a group address (room@conference.host) from a user.
func IsRoom(j string) bool { return strings.Contains(j, "@conference.") }

// Bare drops the resource: user@host/res -> user@host.
func Bare(j string) string {
	if i := strings.IndexByte(j, '/'); i >= 0 {
		return j[:i]
	}
	return j
}

// Local is the part before the @: the username.
func Local(j string) string { return strings.SplitN(j, "@", 2)[0] }

// The app reads spaces and commas in an address as several people: a group's name goes
// with look-alikes that keep it one name (no-break space, low comma), and comes back with Name.
var (
	toThread   = strings.NewReplacer(" ", " ", ",", "‚")
	fromThread = strings.NewReplacer(" ", " ", "‚", ",")
)

// Thread is a group's name as the app's address for it.
func Thread(name string) string { return toThread.Replace(name) }

// Name is the group name behind an app address.
func Name(thread string) string { return fromThread.Replace(thread) }

var username = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]*$`)

// Author is who wrote in a room as a notification or the app shows it: colleagues by name, people
// outside by the nick they chose (never username-like), marked so they never pass for a colleague.
func Author(nick, name string) string {
	if nick == "" || username.MatchString(nick) {
		return name
	}
	return strings.TrimSuffix(nick, " ·") + " (External)"
}

const ConsultationPrefix = "consultation-"

var consultation = regexp.MustCompile(`^consultation-[0-9a-f]{32}@conference\.[^@/]+$`)

func IsConsultation(room string) bool { return consultation.MatchString(room) }

// RoomThread keeps equal display titles from merging two calls on a phone.
func RoomThread(room, name string) string {
	if IsConsultation(room) || IsConsultation(name) {
		return room
	}
	return Thread(name)
}
