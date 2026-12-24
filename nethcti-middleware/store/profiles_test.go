/*
 * Copyright (C) 2025 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package store

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func writeTempFile(t *testing.T, name, content string) string {
	t.Helper()
	tmp := t.TempDir()
	p := filepath.Join(tmp, name)
	if err := os.WriteFile(p, []byte(content), 0o644); err != nil {
		t.Fatalf("failed to write temp file: %v", err)
	}
	return p
}

func TestInitProfilesAndGetters(t *testing.T) {
	profilesJSON := `{
        "1": {"id":"1","name":"Base","macro_permissions": {"phonebook": {"value": true, "permissions": [{"id":"12","name":"ad_phonebook","value":false}]}}},
        "3": {"id":"3","name":"Advanced","macro_permissions": {"phonebook": {"value": true, "permissions": [{"id":"12","name":"ad_phonebook","value":true}]}}}
    }`

	usersJSON := `{
        "giacomo": {"name":"Giacomo","endpoints":{"mainextension":{"201":{}},"extension":{"201":{"type":"webrtc","user":"201","password":"x"},"91201":{"type":"mobile","user":"91201","password":"y"}}},"profile_id":"3"},
        "sample": {"profile_id":"1"}
    }`

	profFile := writeTempFile(t, "profiles.json", profilesJSON)
	usersFile := writeTempFile(t, "users.json", usersJSON)

	if err := InitProfiles(profFile, usersFile); err != nil {
		t.Fatalf("InitProfiles failed: %v", err)
	}

	caps, err := GetUserCapabilities("giacomo")
	if err != nil {
		t.Fatalf("GetUserCapabilities failed: %v", err)
	}
	if got, want := caps["phonebook.ad_phonebook"], true; got != want {
		t.Fatalf("unexpected capability value: got %v want %v", got, want)
	}

	prof, err := GetUserProfile("sample")
	if err != nil {
		t.Fatalf("GetUserProfile failed: %v", err)
	}
	if prof.ID != "1" {
		t.Fatalf("unexpected profile id: got %s want %s", prof.ID, "1")
	}

	displayName, phoneNumbers, err := GetUserDisplayInfo("giacomo")
	if err != nil {
		t.Fatalf("GetUserDisplayInfo failed: %v", err)
	}
	if displayName != "Giacomo" {
		t.Fatalf("unexpected display name: got %s want %s", displayName, "Giacomo")
	}
	if len(phoneNumbers) != 2 {
		t.Fatalf("unexpected phone numbers count: got %d want %d", len(phoneNumbers), 2)
	}
}

func TestMissingProfileReferenceSkipsUserWithoutWipingOthers(t *testing.T) {
	profilesJSON := `{ "1": {"id":"1","name":"Base","macro_permissions": {"phonebook": {"value": true, "permissions": []}}} }`
	usersJSON := `{
        "baduser": {"profile_id":"999"},
        "gooduser": {"profile_id":"1"}
    }`

	profFile := writeTempFile(t, "profiles.json", profilesJSON)
	usersFile := writeTempFile(t, "users.json", usersJSON)

	if err := InitProfiles(profFile, usersFile); err != nil {
		t.Fatalf("InitProfiles should not fail when a single user references an unknown profile: %v", err)
	}

	// The valid user keeps working (capabilities resolvable).
	if _, err := GetUserCapabilities("gooduser"); err != nil {
		t.Fatalf("valid user must remain usable after skipping a bad record: %v", err)
	}

	// The bad user is dropped, not silently granted.
	if _, err := GetUserCapabilities("baduser"); err == nil {
		t.Fatalf("expected user referencing unknown profile to be absent")
	}
}

func TestMissingProfileFieldSkipsUser(t *testing.T) {
	profilesJSON := `{ "1": {"id":"1","name":"Base","macro_permissions": {}} }`
	usersJSON := `{
        "noprofile": {"name":"No Profile"},
        "gooduser": {"profile_id":"1"}
    }`

	profFile := writeTempFile(t, "profiles.json", profilesJSON)
	usersFile := writeTempFile(t, "users.json", usersJSON)

	if err := InitProfiles(profFile, usersFile); err != nil {
		t.Fatalf("InitProfiles should not fail for a user missing profile_id: %v", err)
	}
	if _, err := GetUserProfile("gooduser"); err != nil {
		t.Fatalf("valid user must remain usable: %v", err)
	}
	if _, err := GetUserProfile("noprofile"); err == nil {
		t.Fatalf("expected user without profile_id to be absent")
	}
}

func TestUserLookupIsCaseInsensitive(t *testing.T) {
	// /etc/nethcti/users.json keys preserve the FreePBX display-name casing
	// (e.g. "ThomasSangalli"), while the JWT username from Asterisk/AMI login
	// is lowercased (e.g. "thomassangalli"). Lookups must succeed regardless.
	profilesJSON := `{ "1": {"id":"1","name":"Base","macro_permissions": {"phonebook": {"value": true, "permissions": []}}} }`
	usersJSON := `{ "JonDoe": {"name":"Jon Doe","profile_id":"1"} }`

	profFile := writeTempFile(t, "profiles.json", profilesJSON)
	usersFile := writeTempFile(t, "users.json", usersJSON)

	if err := InitProfiles(profFile, usersFile); err != nil {
		t.Fatalf("InitProfiles failed: %v", err)
	}

	if _, err := GetUserCapabilities("jondoe"); err != nil {
		t.Fatalf("expected case-insensitive lookup to succeed: %v", err)
	}
	if _, err := GetUserCapabilities("JONDOE"); err != nil {
		t.Fatalf("expected case-insensitive lookup to succeed: %v", err)
	}

	displayName, _, err := GetUserDisplayInfo("jondoe")
	if err != nil {
		t.Fatalf("GetUserDisplayInfo failed: %v", err)
	}
	if displayName != "Jon Doe" {
		t.Fatalf("unexpected display name: got %s want %s", displayName, "Jon Doe")
	}
}

func TestReloadProfiles_PartialFailures(t *testing.T) {
	// Start with valid profiles and users
	profilesJSON := `{
        "1": {"id":"1","name":"Base","macro_permissions": {}},
        "2": {"id":"2","name":"Standard","macro_permissions": {}}
    }`
	usersJSON := `{
        "alice": {"profile_id":"1"},
        "bob": {"profile_id":"2"}
    }`

	profFile := writeTempFile(t, "profiles.json", profilesJSON)
	usersFile := writeTempFile(t, "users.json", usersJSON)

	if err := InitProfiles(profFile, usersFile); err != nil {
		t.Fatalf("InitProfiles failed: %v", err)
	}

	// Now replace profiles with an invalid JSON to simulate profiles reload failure
	if err := os.WriteFile(profFile, []byte(`{ invalid json `), 0o644); err != nil {
		t.Fatalf("failed to corrupt profiles file: %v", err)
	}

	// Users file remains valid; reload should NOT return an error
	// (current behavior: it logs the profiles error but keeps previous data)
	if _, err := ReloadProfiles(); err != nil {
		t.Fatalf("unexpected error from ReloadProfiles when only profiles reload fails: %v", err)
	}

	// Verify that previous users are still accessible
	if _, err := GetUserProfile("alice"); err != nil {
		t.Fatalf("expected existing user profile to remain after partial reload failure: %v", err)
	}

	// Now restore profiles to valid content but corrupt users to simulate users reload failure
	if err := os.WriteFile(profFile, []byte(profilesJSON), 0o644); err != nil {
		t.Fatalf("failed to restore profiles file: %v", err)
	}
	if err := os.WriteFile(usersFile, []byte(`{ bad json `), 0o644); err != nil {
		t.Fatalf("failed to corrupt users file: %v", err)
	}

	// Reload should NOT return an error when only users reload fails
	if _, err := ReloadProfiles(); err != nil {
		t.Fatalf("unexpected error from ReloadProfiles when only users reload fails: %v", err)
	}

	// Ensure profile data still available
	if _, err := GetUserCapabilities("bob"); err != nil {
		t.Fatalf("expected existing capabilities to remain after users reload failure: %v", err)
	}
}

func TestReloadProfiles_Concurrent(t *testing.T) {
	// Prepare valid profiles and users
	profilesJSON := `{
        "1": {"id":"1","name":"Base","macro_permissions": {"phonebook": {"value": true, "permissions": [{"id":"12","name":"ad_phonebook","value":true}]}}},
        "2": {"id":"2","name":"Standard","macro_permissions": {"phonebook": {"value": true, "permissions": [{"id":"12","name":"ad_phonebook","value":false}]}}}
    }`
	usersJSON := `{
        "alice": {"profile_id":"1"},
        "bob": {"profile_id":"2"}
    }`

	profFile := writeTempFile(t, "profiles.json", profilesJSON)
	usersFile := writeTempFile(t, "users.json", usersJSON)

	if err := InitProfiles(profFile, usersFile); err != nil {
		t.Fatalf("InitProfiles failed: %v", err)
	}

	// Run many concurrent reloads and lookups
	done := make(chan struct{})

	// Start a goroutine that continuously reloads profiles
	go func() {
		for i := 0; i < 200; i++ {
			if _, err := ReloadProfiles(); err != nil {
				// test should not fail just because one reload had parse errors; continue
			}
		}
		close(done)
	}()

	// Concurrently perform lookups while reloads happen
	for i := 0; i < 200; i++ {
		if _, err := GetUserCapabilities("alice"); err != nil {
			t.Fatalf("GetUserCapabilities failed during concurrent reloads: %v", err)
		}
		if _, err := GetUserProfile("bob"); err != nil {
			t.Fatalf("GetUserProfile failed during concurrent reloads: %v", err)
		}
	}

	<-done
}

func TestInitProfiles_UsesEmbeddedDefaults(t *testing.T) {
	// Parse the embedded default profiles to pick a valid profile id
	var raw map[string]*rawProfile
	if err := json.Unmarshal([]byte(defaultProfilesJSON), &raw); err != nil {
		t.Fatalf("failed to unmarshal embedded profiles: %v", err)
	}

	var anyKey string
	var anyProfileID string
	for k, rp := range raw {
		anyKey = k
		if rp.ID != "" {
			anyProfileID = rp.ID
		} else {
			anyProfileID = k
		}
		break
	}

	if anyKey == "" {
		t.Fatalf("embedded profiles appear empty")
	}

	// Create a users file that references the embedded profile id
	usersJSON := `{"embedded_user": {"profile_id":"` + anyProfileID + `"}}`
	usersFile := writeTempFile(t, "users.json", usersJSON)

	// Provide a non-existent profiles path so loadProfiles falls back to embedded JSON
	profFile := filepath.Join(t.TempDir(), "does-not-exist.json")

	if err := InitProfiles(profFile, usersFile); err != nil {
		t.Fatalf("InitProfiles with embedded defaults failed: %v", err)
	}

	prof, err := GetUserProfile("embedded_user")
	if err != nil {
		t.Fatalf("GetUserProfile failed for embedded_user: %v", err)
	}
	if prof.ID != anyProfileID {
		t.Fatalf("unexpected profile id from embedded defaults: got %s want %s", prof.ID, anyProfileID)
	}
}

func TestLoadProfiles_FallbackPopulatesProfiles(t *testing.T) {
	// Call loadProfiles with a missing file path and verify profiles are populated
	missing := filepath.Join(t.TempDir(), "no-such-file.json")
	if _, err := loadProfiles(missing); err != nil {
		t.Fatalf("loadProfiles failed when falling back to embedded defaults: %v", err)
	}

	profileMutex.RLock()
	got := len(profiles)
	profileMutex.RUnlock()

	if got == 0 {
		t.Fatalf("expected embedded defaults to populate profiles, found %d", got)
	}
}

// FreePBX writes users.json with PHP json_encode(): when no user has a CTI
// profile the map is empty and PHP encodes it as "[]" instead of "{}".
// That must load as "no users", not as a parse error.
func TestEmptyJSONArrayLoadsAsEmptyMap(t *testing.T) {
	profFile := writeTempFile(t, "profiles.json", `{ "1": {"id":"1","name":"Base","macro_permissions": {}} }`)

	for _, content := range []string{"[]", " [ ]\n", "[\n\n]"} {
		usersFile := writeTempFile(t, "users.json", content)
		if err := InitProfiles(profFile, usersFile); err != nil {
			t.Fatalf("InitProfiles must accept empty array users file %q: %v", content, err)
		}
		if UserExists("anyone") {
			t.Fatalf("expected no users for %q", content)
		}
	}
}

// When the last user loses the CTI profile, FreePBX rewrites users.json as
// "[]". The reload must drop that user instead of keeping the previous data,
// otherwise the user stays authorized until the middleware restarts.
func TestReloadWithEmptyArrayUsersRemovesLastUser(t *testing.T) {
	profFile := writeTempFile(t, "profiles.json", `{ "1": {"id":"1","name":"Base","macro_permissions": {}} }`)
	usersFile := writeTempFile(t, "users.json", `{ "alice": {"profile_id":"1"} }`)

	if err := InitProfiles(profFile, usersFile); err != nil {
		t.Fatalf("InitProfiles failed: %v", err)
	}
	if !UserExists("alice") {
		t.Fatalf("expected alice to exist before reload")
	}

	if err := os.WriteFile(usersFile, []byte("[]"), 0o644); err != nil {
		t.Fatalf("failed to write users file: %v", err)
	}
	stats, err := ReloadProfiles()
	if err != nil {
		t.Fatalf("ReloadProfiles failed: %v", err)
	}
	if stats.UsersLoaded != 0 {
		t.Fatalf("expected 0 users after reload, got %d", stats.UsersLoaded)
	}
	if UserExists("alice") {
		t.Fatalf("expected alice to be removed after users.json became []")
	}
}

// FreePBX writes profiles.json as "[]" only when it fails to read the profiles
// from the database: that must stay an error, so the reload keeps the
// previous profiles and users.
func TestReloadWithEmptyArrayProfilesKeepsPreviousProfiles(t *testing.T) {
	profFile := writeTempFile(t, "profiles.json", `{ "1": {"id":"1","name":"Base","macro_permissions": {}} }`)
	usersFile := writeTempFile(t, "users.json", `{ "alice": {"profile_id":"1"} }`)

	if err := InitProfiles(profFile, usersFile); err != nil {
		t.Fatalf("InitProfiles failed: %v", err)
	}

	if err := os.WriteFile(profFile, []byte("[]"), 0o644); err != nil {
		t.Fatalf("failed to write profiles file: %v", err)
	}
	if _, err := ReloadProfiles(); err != nil {
		t.Fatalf("ReloadProfiles failed: %v", err)
	}
	if _, err := GetUserProfile("alice"); err != nil {
		t.Fatalf("expected alice to keep the profile after profiles.json became []: %v", err)
	}
}

// A non-empty array is still a malformed users file and must be rejected.
func TestNonEmptyJSONArrayUsersIsRejected(t *testing.T) {
	usersFile := writeTempFile(t, "users.json", `[{"profile_id":"1"}]`)
	if _, err := loadUsers(usersFile, map[string]*ProfileData{}); err == nil {
		t.Fatalf("expected parse error for non-empty array users file")
	}
}

func initLookupUsers(t *testing.T, usersJSON string) string {
	t.Helper()
	profFile := writeTempFile(t, "profiles.json", `{ "1": {"id":"1","name":"Base","macro_permissions": {}} }`)
	usersFile := writeTempFile(t, "users.json", usersJSON)

	if err := InitProfiles(profFile, usersFile); err != nil {
		t.Fatalf("InitProfiles failed: %v", err)
	}
	return usersFile
}

func TestUserByExtensionFindsMainAndSecondaryDevices(t *testing.T) {
	initLookupUsers(t, `{
        "Mario": {"profile_id":"1","endpoints":{"mainextension":{"201":{}},"extension":{"93201":{"type":"mobile"}}}},
        "anna": {"profile_id":"1","endpoints":{"mainextension":{"202":{}},"extension":{"":{}}}}
    }`)

	for _, ext := range []string{"201", "93201"} {
		username, ok := UserByExtension(ext)
		if !ok || username != "Mario" {
			t.Fatalf("UserByExtension(%q) = %q, %v; want %q, true", ext, username, ok, "Mario")
		}
	}
	for _, ext := range []string{"999", ""} {
		if username, ok := UserByExtension(ext); ok || username != "" {
			t.Fatalf("UserByExtension(%q) = %q, %v; want empty, false", ext, username, ok)
		}
	}
}

func TestUsersByVoicemailReturnsEveryOwner(t *testing.T) {
	initLookupUsers(t, `{
        "mario": {"profile_id":"1","endpoints":{"voicemail":{"300":{}}}},
        "anna": {"profile_id":"1","endpoints":{"voicemail":{"300":{}}}},
        "luca": {"profile_id":"1","endpoints":{"voicemail":{"301":{},"":{}}}}
    }`)

	if got, want := UsersByVoicemail("300"), []string{"anna", "mario"}; !slices.Equal(got, want) {
		t.Fatalf("UsersByVoicemail(300) = %v; want %v", got, want)
	}
	for _, mailbox := range []string{"999", ""} {
		if got := UsersByVoicemail(mailbox); len(got) != 0 {
			t.Fatalf("UsersByVoicemail(%q) = %v; want none", mailbox, got)
		}
	}
}

func TestUsersByNumbersReturnsEachUserOnceSorted(t *testing.T) {
	initLookupUsers(t, `{
        "mario": {"profile_id":"1","endpoints":{"mainextension":{"201":{}},"extension":{"93201":{"type":"mobile"}}}},
        "Anna": {"profile_id":"1","endpoints":{"mainextension":{"202":{}}}},
        "luca": {"profile_id":"1","endpoints":{"mainextension":{"203":{}},"extension":{"":{}}}}
    }`)

	got := UsersByNumbers([]string{"93201", "202", "201", "202", "999"})
	if want := []string{"Anna", "mario"}; !slices.Equal(got, want) {
		t.Fatalf("UsersByNumbers = %v; want %v", got, want)
	}
	for _, numbers := range [][]string{nil, {""}, {"999"}} {
		if got := UsersByNumbers(numbers); len(got) != 0 {
			t.Fatalf("UsersByNumbers(%q) = %v; want none", numbers, got)
		}
	}
}

func TestUsersWithoutEndpointsAreIgnored(t *testing.T) {
	initLookupUsers(t, `{
        "noendpoints": {"profile_id":"1"},
        "mario": {"profile_id":"1","endpoints":{"mainextension":{"201":{}},"voicemail":{"201":{}}}}
    }`)

	if username, ok := UserByExtension("201"); !ok || username != "mario" {
		t.Fatalf("UserByExtension(201) = %q, %v; want %q, true", username, ok, "mario")
	}
	want := []string{"mario"}
	if got := UsersByVoicemail("201"); !slices.Equal(got, want) {
		t.Fatalf("UsersByVoicemail(201) = %v; want %v", got, want)
	}
	if got := UsersByNumbers([]string{"201"}); !slices.Equal(got, want) {
		t.Fatalf("UsersByNumbers(201) = %v; want %v", got, want)
	}
}

func TestLookupsFollowReload(t *testing.T) {
	usersFile := initLookupUsers(t, `{
        "mario": {"profile_id":"1","endpoints":{"mainextension":{"201":{}},"voicemail":{"201":{}}}}
    }`)
	if _, ok := UserByExtension("201"); !ok {
		t.Fatalf("expected extension 201 to be found before reload")
	}

	if err := os.WriteFile(usersFile, []byte("[]"), 0o644); err != nil {
		t.Fatalf("failed to write users file: %v", err)
	}
	if _, err := ReloadProfiles(); err != nil {
		t.Fatalf("ReloadProfiles failed: %v", err)
	}

	if username, ok := UserByExtension("201"); ok {
		t.Fatalf("expected deleted user to be gone, got %q", username)
	}
	if got := UsersByVoicemail("201"); len(got) != 0 {
		t.Fatalf("expected no voicemail owners after reload, got %v", got)
	}
	if got := UsersByNumbers([]string{"201"}); len(got) != 0 {
		t.Fatalf("expected no number owners after reload, got %v", got)
	}
}

func TestCanonicalUsername(t *testing.T) {
	dir := t.TempDir()
	profFile := filepath.Join(dir, "profiles.json")
	usersFile := filepath.Join(dir, "users.json")
	require.NoError(t, os.WriteFile(profFile, []byte(`{"1":{"id":"1","name":"Base","macro_permissions":{}}}`), 0600))
	require.NoError(t, os.WriteFile(usersFile, []byte(`{"Mario.Rossi":{"profile_id":"1"}}`), 0600))
	require.NoError(t, InitProfiles(profFile, usersFile))

	for _, typed := range []string{"mario.rossi", "MARIO.ROSSI", "Mario.Rossi"} {
		assert.Equal(t, "Mario.Rossi", CanonicalUsername(typed), typed)
	}
	assert.Equal(t, "Unknown", CanonicalUsername("Unknown"))
}
