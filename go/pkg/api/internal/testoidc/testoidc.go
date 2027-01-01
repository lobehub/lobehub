// Package testoidc runs the OIDC service for the tests of the API service.
package testoidc

import (
	"crypto/rand"
	"crypto/rsa"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/go-jose/go-jose/v4"

	"github.com/lobehub/lobehub/go/gen/lobehub/oidc/v1/oidcv1connect"
	"github.com/lobehub/lobehub/go/pkg/oidc/business"
	"github.com/lobehub/lobehub/go/pkg/oidc/keys"
	"github.com/lobehub/lobehub/go/pkg/oidc/server"
	"github.com/lobehub/lobehub/go/pkg/verify"
)

const (
	// Issuer is that of logins.
	Issuer = "https://lobehub.test/oidc"
	// Token is the credential of the API service.
	Token = "test-token-of-the-api-service-in-go"
	// MainToken is the credential of the main server.
	MainToken = "test-token-of-the-main-server-itself"
)

// Service is the OIDC service without a database, which keys and tickets do not
// need.
type Service struct {
	*httptest.Server
	keys *keys.Set
}

func New(t *testing.T) *Service {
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
		"DATABASE_URL":        "postgres://unused",
		"JWKS_KEY":            string(raw),
		"KEY_VAULTS_SECRET":   "a2V5LXZhdWx0cy1zZWNyZXQtZm9yLXRlc3RzLW9ubHk=",
		"OIDC_HOST_TOKEN":     MainToken,
		"OIDC_HOST_URL":       "http://127.0.0.1:1",
		"OIDC_SERVICE_TOKENS": "lobehub=" + MainToken + ",api=" + Token,
	}
	config, err := server.ConfigFromEnv(func(name string) string { return env[name] })
	if err != nil {
		t.Fatal(err)
	}
	handlers, err := server.New(business.Default(), config, nil)
	if err != nil {
		t.Fatal(err)
	}
	s := httptest.NewServer(handlers.Internal)
	t.Cleanup(s.Close)
	return &Service{s, set}
}

// Client asks the service with this credential.
func (s *Service) Client(token string) oidcv1connect.TokenServiceClient {
	return verify.Client(http.DefaultClient, s.URL, token)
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
