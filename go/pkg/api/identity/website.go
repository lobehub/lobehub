package identity

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"net/http"
	"net/url"
	"strings"
)

// Website is how Better Auth signs the cookie of a session on LobeHub's website.
// The settings are those of the main server.
type Website struct {
	// Secret is AUTH_SECRET. Without it no session is good.
	Secret string
	// Prefix is AUTH_COOKIE_PREFIX.
	Prefix string
	// Secure tells that the website has https.
	Secure bool
}

func (w Website) cookie() string {
	prefix := w.Prefix
	if prefix == "" {
		prefix = "better-auth"
	}
	if w.Secure {
		prefix = "__Secure-" + prefix
	}
	return prefix + ".session_token"
}

// session returns the token of the session in the cookies, or nothing when the
// website has not signed it. Whether the session still exists, only the
// database knows.
func (w Website) session(headers http.Header) string {
	if w.Secret == "" {
		return ""
	}
	cookie, err := (&http.Request{Header: headers}).Cookie(w.cookie())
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
	mac := hmac.New(sha256.New, []byte(w.Secret))
	mac.Write([]byte(value[:dot]))
	if !hmac.Equal(signature, mac.Sum(nil)) {
		return ""
	}
	return value[:dot]
}
