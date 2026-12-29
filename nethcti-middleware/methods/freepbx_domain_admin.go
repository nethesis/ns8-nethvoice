/*
 * Copyright (C) 2026 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package methods

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/nethesis/nethcti-middleware/configuration"
	"github.com/nethesis/nethcti-middleware/db"
	"github.com/nethesis/nethcti-middleware/logs"
)

const (
	domainAdminKeyLifetime  = 43200 * time.Second
	domainAdminSuperadmin   = "superadmin"
	domainAdminSectionWrite = "write"
	domainAdminSectionRead  = "read"
	v1ResponseFilterKey     = "v1ResponseFilter"
)

var domainAdminUsernameRe = regexp.MustCompile(`^[A-Za-z0-9._@-]{1,190}$`)

var domainAdminSections = []string{"dashboard", "users", "trunks", "routes", "phones", "agents", "integrations"}

var domainAdminHiddenFields = map[string]bool{"secret": true, "password": true}

type domainAdminAccount struct {
	SHA1        string
	Sections    string
	KeyIssuedAt sql.NullString
}

type domainAdminAccess struct {
	sections []string
	write    bool
	filter   func([]byte) ([]byte, error)
	request  func(*http.Request) bool
}

var (
	lookupDomainAdmin = getDomainAdminAccount
	domainAdminNow    = time.Now
)

func getDomainAdminAccount(username string) (domainAdminAccount, error) {
	var account domainAdminAccount
	database := db.GetDB()
	if database == nil {
		return account, fmt.Errorf("database connection not available")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	err := database.QueryRowContext(ctx,
		"SELECT a.`password_sha1`, COALESCE(a.`sections`, ''), DATE_FORMAT(d.`key_issued_at`, '%Y-%m-%d %H:%i:%s') "+
			"FROM `asterisk`.`ampusers` a JOIN `asterisk`.`rest_domain_admins` d ON d.`username` = a.`username` "+
			"WHERE a.`username` = ?", username,
	).Scan(&account.SHA1, &account.Sections, &account.KeyIssuedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return account, errUserNotFound
	}
	if err != nil {
		return account, fmt.Errorf("query domain admin: %w", err)
	}
	return account, nil
}

func domainAdminSectionLevels(sections string) map[string]string {
	entries := map[string]bool{}
	for _, entry := range strings.Split(sections, ";") {
		entries[strings.TrimSpace(entry)] = true
	}
	if entries["*"] || entries["nethvoice:"+domainAdminSuperadmin] {
		return map[string]string{domainAdminSuperadmin: domainAdminSectionWrite}
	}
	levels := map[string]string{}
	for _, section := range domainAdminSections {
		if entries["nethvoice:"+section] {
			levels[section] = domainAdminSectionWrite
		} else if entries["nethvoice:"+section+":read"] {
			levels[section] = domainAdminSectionRead
		}
	}
	return levels
}

func domainAdminKeyExpired(issuedAt sql.NullString, now time.Time) bool {
	if !issuedAt.Valid || issuedAt.String == "" {
		return true
	}
	issued, err := time.ParseInLocation("2006-01-02 15:04:05", issuedAt.String, time.UTC)
	if err != nil {
		return true
	}
	return now.Sub(issued) >= domainAdminKeyLifetime
}

func domainAdminAPIAccess(method, path string) domainAdminAccess {
	switch {
	case method == http.MethodGet && (path == "/astproxy/extensions" || strings.HasPrefix(path, "/astproxy/extension/")):
		return domainAdminAccess{sections: []string{"dashboard", "users", "phones"}}
	case method == http.MethodGet && (path == "/astproxy/trunks" || strings.HasPrefix(path, "/astproxy/trunk/")):
		return domainAdminAccess{sections: []string{"dashboard", "trunks"}}
	case method == http.MethodGet && path == "/user/endpoints/all":
		return domainAdminAccess{sections: []string{"dashboard", "users"}, filter: withoutHiddenFields}
	case method == http.MethodPost && path == "/user/presence":
		return domainAdminAccess{sections: []string{"dashboard", "users"}, write: true, request: setsPresenceOnline}
	}
	return domainAdminAccess{}
}

func setsPresenceOnline(request *http.Request) bool {
	if request.URL.RawQuery != "" || request.Body == nil {
		return false
	}
	body, err := io.ReadAll(io.LimitReader(request.Body, 4096))
	request.Body.Close()
	request.Body = io.NopCloser(bytes.NewReader(body))
	if err != nil {
		return false
	}
	var fields map[string]json.RawMessage
	var status string
	if json.Unmarshal(body, &fields) != nil || json.Unmarshal(fields["status"], &status) != nil {
		return false
	}
	return status == "online"
}

func domainAdminAllowed(levels map[string]string, access domainAdminAccess) bool {
	if levels[domainAdminSuperadmin] == domainAdminSectionWrite {
		return true
	}
	for _, section := range access.sections {
		level := levels[section]
		if level == domainAdminSectionWrite || (level == domainAdminSectionRead && !access.write) {
			return true
		}
	}
	return false
}

func withoutHiddenFields(body []byte) ([]byte, error) {
	decoder := json.NewDecoder(bytes.NewReader(body))
	decoder.UseNumber()
	var data interface{}
	if err := decoder.Decode(&data); err != nil {
		return nil, err
	}
	return json.Marshal(dropHiddenFields(data))
}

func dropHiddenFields(value interface{}) interface{} {
	switch typed := value.(type) {
	case map[string]interface{}:
		for key, item := range typed {
			if domainAdminHiddenFields[strings.ToLower(key)] {
				delete(typed, key)
				continue
			}
			typed[key] = dropHiddenFields(item)
		}
	case []interface{}:
		for i, item := range typed {
			typed[i] = dropHiddenFields(item)
		}
	}
	return value
}

func IsDomainAdminFreePBXRequest(c *gin.Context) bool {
	user := c.GetHeader("User")
	return user != "" && user != "admin" && c.GetHeader("Secretkey") != "" &&
		c.GetHeader("Authorization") == "" && !IsSupportUser(c)
}

func AuthorizeDomainAdminFreePBXRequest(c *gin.Context, path string) int {
	username := c.GetHeader("User")
	secret := configuration.Config.NethVoiceSecretKey
	ip := c.ClientIP()
	key := supportFailureKey(ip, username)

	if secret == "" {
		logs.Log("[ERROR][FREEPBX_AUTH] NETHVOICESECRETKEY not configured, cannot validate domain admin")
		return http.StatusUnauthorized
	}
	if !domainAdminUsernameRe.MatchString(username) {
		logs.Log("[WARNING][FREEPBX_AUTH] malformed domain admin username from " + ip)
		return http.StatusUnauthorized
	}
	if supportThrottled(key) {
		return http.StatusTooManyRequests
	}

	account, err := lookupDomainAdmin(username)
	if err == nil && !sha1HexRe.MatchString(account.SHA1) {
		err = errors.New("ampusers row has no valid password hash")
	}
	if err != nil {
		recordSupportFailure(key)
		logs.Log(fmt.Sprintf("[WARNING][FREEPBX_AUTH] domain admin %s from %s: %v", username, ip, err))
		return http.StatusUnauthorized
	}
	if !secretKeyMatches(c.GetHeader("Secretkey"), computeFreePBXSecretKey(username, account.SHA1, secret)) {
		recordSupportFailure(key)
		logs.Log(fmt.Sprintf("[WARNING][FREEPBX_AUTH] invalid Secretkey for domain admin %s from %s", username, ip))
		return http.StatusUnauthorized
	}
	clearSupportFailures(key)
	if domainAdminKeyExpired(account.KeyIssuedAt, domainAdminNow().UTC()) {
		logs.Log(fmt.Sprintf("[INFO][FREEPBX_AUTH] expired session of domain admin %s from %s", username, ip))
		return http.StatusUnauthorized
	}

	levels := domainAdminSectionLevels(account.Sections)
	access := domainAdminAPIAccess(c.Request.Method, path)
	if !domainAdminAllowed(levels, access) || (access.request != nil && levels[domainAdminSuperadmin] != domainAdminSectionWrite && !access.request(c.Request)) {
		logs.Log(fmt.Sprintf("[WARNING][FREEPBX_AUTH] domain admin %s from %s lacks the permission for %s %s", username, ip, c.Request.Method, path))
		return http.StatusForbidden
	}

	adminSHA1, err := lookupAdminSHA1()
	if err != nil || !sha1HexRe.MatchString(adminSHA1) {
		logs.Log(fmt.Sprintf("[ERROR][FREEPBX_AUTH] failed to get admin SHA1 password: %v", err))
		return http.StatusUnauthorized
	}

	c.Request.Header.Set("User", "admin")
	c.Request.Header.Set("Secretkey", computeFreePBXSecretKey("admin", adminSHA1, secret))
	c.Request.Header.Set("Authorization-User", "admin")
	if access.filter != nil && levels[domainAdminSuperadmin] != domainAdminSectionWrite {
		c.Set(v1ResponseFilterKey, access.filter)
	}
	logs.Log(fmt.Sprintf("[INFO][FREEPBX_AUTH] rewrote headers for domain admin %s -> admin", username))
	return http.StatusOK
}

func SetDomainAdminLookupForTest(lookup func(string) (string, string, string, error), adminSHA1 func() (string, error)) func() {
	origLookup, origAdmin := lookupDomainAdmin, lookupAdminSHA1
	lookupDomainAdmin = func(username string) (domainAdminAccount, error) {
		sha1, sections, issuedAt, err := lookup(username)
		return domainAdminAccount{SHA1: sha1, Sections: sections, KeyIssuedAt: sql.NullString{String: issuedAt, Valid: issuedAt != ""}}, err
	}
	lookupAdminSHA1 = adminSHA1
	return func() { lookupDomainAdmin, lookupAdminSHA1 = origLookup, origAdmin }
}
