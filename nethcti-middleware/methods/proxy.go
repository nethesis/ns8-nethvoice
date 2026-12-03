/*
 * Copyright (C) 2025 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

package methods

import (
	"errors"
	"fmt"
	"io"
	"net/http"
	neturl "net/url"
	"strings"
	"time"

	jwt "github.com/appleboy/gin-jwt/v3"
	"github.com/fatih/structs"
	"github.com/gin-gonic/gin"

	"github.com/nethesis/nethcti-middleware/configuration"
	"github.com/nethesis/nethcti-middleware/logs"
	"github.com/nethesis/nethcti-middleware/models"
	"github.com/nethesis/nethcti-middleware/store"
)

// ProxyV1Request forwards requests to the legacy V1 API
func ProxyV1Request(c *gin.Context, path string, allowAnonymous bool) {
	// Check if V1 endpoint is configured
	if configuration.Config.V1ApiEndpoint == "" {
		c.JSON(http.StatusServiceUnavailable, gin.H{
			"code":    503,
			"message": "V1 API endpoint not configured",
		})
		return
	}

	// Extract path from the original request
	if path == "" {
		path = "/"
	}

	requester := ""
	authType := "unknown"

	// Build the forwarding URL
	url := configuration.Config.V1Protocol + "://" + configuration.Config.V1ApiEndpoint + configuration.Config.V1ApiPath + path

	// Create a new request
	req, err := http.NewRequest(c.Request.Method, url, c.Request.Body)
	if err != nil {
		logs.Log("failed to create proxy request")
		c.JSON(http.StatusInternalServerError, gin.H{
			"code":    500,
			"message": "Failed to forward request",
		})
		return
	}

	// Copy headers from the original request
	for name, values := range c.Request.Header {
		// Never forward the password-less login headers of a client: only
		// the middleware itself sends them to V1 (see LoginV1)
		if isTrustedLoginHeader(name) {
			continue
		}
		for _, value := range values {
			req.Header.Add(name, value)

			// Set Host header with X-Forwarded-Host only for Tancredi routes
			// This allows nethcti-server to proxy correctly to Tancredi
			// This is a workaround, remove when Tancredi is routed internally in
			// middleware
			if strings.HasPrefix(path, "/tancredi") && name == "X-Forwarded-Host" {
				req.Host = value
			}
		}
	}

	if _, ok := c.Get(v1ResponseFilterKey); ok {
		req.Header.Del("Accept-Encoding")
	}

	// Check if this is a FreePBX API call (has Authorization-User header)
	authorizationUser := c.GetHeader("Authorization-User")
	isFreePBXCall := authorizationUser != ""
	nethCTIToken := ""

	switch {
	case allowAnonymous:
		requester = "anonymous-static"
		authType = "static-bypass"
	case isFreePBXCall:
		requester = authorizationUser
		authType = "freepbx"
		// For FreePBX calls, don't add Authorization header - the Authorization-User header is enough
	default:
		// Regular JWT-based authentication flow
		JWTToken := strings.TrimPrefix(c.GetHeader("Authorization"), "Bearer ")
		if JWTToken == "" {
			c.JSON(http.StatusUnauthorized, gin.H{
				"code":    401,
				"message": "Authorization token not provided",
			})
			return
		}

		// Extract claims from the JWT token
		claims := jwt.ExtractClaims(c)
		username := claims["id"].(string)
		requester = username
		authType = "jwt-session"

		userSession, hasSession := store.GetSession(username)
		if !hasSession || userSession.NethCTIToken == "" {
			c.JSON(http.StatusUnauthorized, gin.H{
				"code":    401,
				"message": "User session not found",
			})
			return
		}
		nethCTIToken = userSession.NethCTIToken
	}

	if nethCTIToken != "" {
		// Add the NetCTI token to the request headers
		req.Header.Set("Authorization", nethCTIToken)
	}

	// Copy query parameters, except the middleware token (?jwt=)
	req.URL.RawQuery = c.Request.URL.RawQuery
	if query := c.Request.URL.Query(); query.Has("jwt") {
		query.Del("jwt")
		req.URL.RawQuery = query.Encode()
	}

	// Create HTTP client with timeout
	client := &http.Client{
		Timeout: time.Second * 30,
	}

	// Forward the request
	resp, err := client.Do(req)
	if err != nil {
		// path only, and the error without the URL: the query may carry tokens
		var urlErr *neturl.Error
		if errors.As(err, &urlErr) {
			err = urlErr.Err
		}
		logs.Log(fmt.Sprintf("[ERROR][PROXY][V1] request failed method=%s path=%s requester=%s auth=%s err=%v", c.Request.Method, req.URL.Path, requester, authType, err))
		c.JSON(http.StatusBadGateway, gin.H{
			"code":    502,
			"message": "Failed to reach V1 API",
		})
		return
	}
	defer resp.Body.Close()

	c.Set("proxied", true)

	// Copy response headers
	for name, values := range resp.Header {
		for _, value := range values {
			c.Header(name, value)
		}
	}

	// Determine message based on allowAnonymous
	message := "API not found"
	if allowAnonymous {
		message = "File not found"
	}

	// Check if V1 API returned 404 and provide a more complete response
	if resp.StatusCode == http.StatusNotFound {
		c.JSON(http.StatusNotFound, structs.Map(models.StatusNotFound{
			Code:    404,
			Message: message,
			Data:    nil,
		}))
		return
	}

	// Set response status code
	c.Status(resp.StatusCode)

	// Copy response body
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		logs.Log("failed to read V1 API response")
		c.JSON(http.StatusInternalServerError, gin.H{
			"code":    500,
			"message": "Failed to process V1 API response",
		})
		return
	}

	if filter, ok := c.Get(v1ResponseFilterKey); ok {
		c.Writer.Header().Del("Content-Length")
		filtered, err := filter.(func([]byte) ([]byte, error))(body)
		if resp.StatusCode != http.StatusOK || err != nil {
			c.Writer.Header().Del("Content-Type")
			c.JSON(http.StatusBadGateway, gin.H{
				"code":    502,
				"message": "Failed to process V1 API response",
			})
			return
		}
		body = filtered
	}

	// Write response body
	c.Writer.Write(body)
}

// isTrustedLoginHeader reports whether the header belongs to the trusted SSO
// or internal login of the V1 server.
func isTrustedLoginHeader(name string) bool {
	canonical := http.CanonicalHeaderKey(name)
	return strings.HasPrefix(canonical, "X-Internal-") || strings.HasPrefix(canonical, "X-Sso-")
}
