// Package testoidc runs the OIDC service for the tests of the API service.
package testoidc

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"net/http/httptest"
	"net/url"
	"testing"

	"github.com/go-jose/go-jose/v4"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/lobehub/lobehub/go/pkg/oidc/business"
	"github.com/lobehub/lobehub/go/pkg/oidc/keys"
	"github.com/lobehub/lobehub/go/pkg/oidc/server"
)

const (
	// Issuer is that of logins.
	Issuer = "https://lobehub.test/oidc"
	// Token is the credential of the API service.
	Token = "test-token-of-the-api-service-in-go"

	mainToken = "test-token-of-the-main-server-itself"
	secret    = "secret-of-the-website-for-tests-only"
)

// Service is the OIDC service.
type Service struct {
	*httptest.Server
	keys *keys.Set
}

// New starts it. The database is for sessions, and can be nil in a test without.
func New(t *testing.T, pool *pgxpool.Pool) *Service {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(jose.JSONWebKeySet{Keys: []jose.JSONWebKey{{Key: key, KeyID: "test", Algorithm: "RS256", Use: "sig"}}})
	if err != nil {
		t.Fatal(err)
	}
	set, err := keys.Parse(string(raw))
	if err != nil {
		t.Fatal(err)
	}
	env := map[string]string{
		"APP_URL":             "https://lobehub.test",
		"AUTH_SECRET":         secret,
		"DATABASE_URL":        "postgres://unused",
		"JWKS_KEY":            string(raw),
		"KEY_VAULTS_SECRET":   "a2V5LXZhdWx0cy1zZWNyZXQtZm9yLXRlc3RzLW9ubHk=",
		"OIDC_HOST_TOKEN":     mainToken,
		"OIDC_HOST_URL":       "http://127.0.0.1:1",
		"OIDC_SERVICE_TOKENS": "lobehub=" + mainToken + ",api=" + Token,
	}
	config, err := server.ConfigFromEnv(func(name string) string { return env[name] })
	if err != nil {
		t.Fatal(err)
	}
	handlers, err := server.New(business.Default(), config, pool)
	if err != nil {
		t.Fatal(err)
	}
	s := httptest.NewServer(handlers.Internal)
	t.Cleanup(s.Close)
	return &Service{s, set}
}

// Cookie is what the browser sends for the session with this token.
func Cookie(token string) string {
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(token))
	return "__Secure-better-auth.session_token=" + url.QueryEscape(token+"."+base64.StdEncoding.EncodeToString(mac.Sum(nil)))
}

// Sign makes any token with the key of the service.
func (s *Service) Sign(t *testing.T, claims map[string]any) string {
	t.Helper()
	token, err := s.keys.Sign("", claims)
	if err != nil {
		t.Fatal(err)
	}
	return token
}
