// Package website reads the session that Better Auth keeps for LobeHub's website.
package website

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"net/http"
	"net/url"
	"strings"
)

// Cookie is how the website signs the cookie of a session. The settings are those
// of the main server.
type Cookie struct {
	// Secret is AUTH_SECRET. Without it no session can be checked.
	Secret string
	// Prefix is AUTH_COOKIE_PREFIX.
	Prefix string
	// Secure tells that the website has https.
	Secure bool
}

func (c Cookie) name() string {
	prefix := c.Prefix
	if prefix == "" {
		prefix = "better-auth"
	}
	if c.Secure {
		prefix = "__Secure-" + prefix
	}
	return prefix + ".session_token"
}

// Token returns the token of the session in this "Cookie" header, or nothing when
// the website has not signed it. Whether the session still exists, only the
// database knows.
func (c Cookie) Token(header string) string {
	if c.Secret == "" {
		return ""
	}
	cookie, err := (&http.Request{Header: http.Header{"Cookie": {header}}}).Cookie(c.name())
	if err != nil {
		return ""
	}
	value := cookie.Value
	if decoded, err := url.PathUnescape(value); err == nil {
		value = decoded
	}
	dot := strings.LastIndexByte(value, '.')
	if dot < 1 {
		return ""
	}
	signature, err := base64.StdEncoding.DecodeString(value[dot+1:])
	if err != nil {
		return ""
	}
	mac := hmac.New(sha256.New, []byte(c.Secret))
	mac.Write([]byte(value[:dot]))
	if !hmac.Equal(signature, mac.Sum(nil)) {
		return ""
	}
	return value[:dot]
}
