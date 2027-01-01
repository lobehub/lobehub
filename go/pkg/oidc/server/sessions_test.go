package server_test

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"

	"connectrpc.com/connect"

	oidcv1 "github.com/lobehub/lobehub/go/gen/lobehub/oidc/v1"
	"github.com/lobehub/lobehub/go/gen/lobehub/oidc/v1/oidcv1connect"
	"github.com/lobehub/lobehub/go/pkg/oidc/business"
	"github.com/lobehub/lobehub/go/pkg/oidc/server"
	"github.com/lobehub/lobehub/go/pkg/verify"
)

const apiToken = "test-token-of-the-api-service-in-go"

// The same cases are tried with Better Auth itself, in
// src/libs/better-auth/session.bothLanguages.test.ts.
func TestSessionsOfTheWebsite(t *testing.T) {
	raw, err := os.ReadFile("../../../../src/libs/better-auth/bothLanguages/session.json")
	if err != nil {
		t.Fatal(err)
	}
	var shared struct {
		Secret   string
		Sessions []struct {
			Token, User string
			Expired     bool
		}
		Cases []struct {
			Name, AppURL, Prefix, Cookie string
			User                         *string
		}
	}
	if err := json.Unmarshal(raw, &shared); err != nil {
		t.Fatal(err)
	}
	database := open(t)
	if _, err := database.Owner.Exec(t.Context(), `INSERT INTO users (id) VALUES ('ada'), ('bob')`); err != nil {
		t.Fatal(err)
	}
	for _, it := range shared.Sessions {
		if _, err := database.Owner.Exec(t.Context(), `INSERT INTO auth_sessions (id, token, user_id, updated_at, expires_at)
			VALUES ($1, $1, $2, now(), now() AT TIME ZONE 'UTC' + CASE WHEN $3 THEN -1 ELSE 1 END * interval '1 minute')`, it.Token, it.User, it.Expired); err != nil {
			t.Fatal(err)
		}
	}
	// A minute is less than any offset, so a mix-up of the time zones is seen.
	pool := database.Service(t)
	if _, err := database.Owner.Exec(t.Context(), `DO $$ BEGIN EXECUTE format('ALTER DATABASE %I SET timezone TO ''Asia/Shanghai''', current_database()); END $$`); err != nil {
		t.Fatal(err)
	}
	pool.Reset()

	ask := func(t *testing.T, change map[string]string, credential, cookie string) (string, error) {
		t.Helper()
		env := environment(database.URL)
		env["OIDC_SERVICE_TOKENS"] += ",api=" + apiToken
		for name, value := range change {
			env[name] = value
		}
		config, err := configure(env)
		if err != nil {
			t.Fatal(err)
		}
		handlers, err := server.New(business.Default(), config, pool)
		if err != nil {
			t.Fatal(err)
		}
		s := httptest.NewServer(handlers.Internal)
		defer s.Close()
		sessions := oidcv1connect.NewSessionServiceClient(http.DefaultClient, s.URL, verify.Credential(credential))
		answer, err := sessions.CheckSession(t.Context(), &oidcv1.CheckSessionRequest{Cookie: cookie})
		return answer.GetUserId(), err
	}
	for _, it := range shared.Cases {
		t.Run(it.Name, func(t *testing.T) {
			want := ""
			if it.User != nil {
				want = *it.User
			}
			env := map[string]string{"APP_URL": it.AppURL, "AUTH_COOKIE_PREFIX": it.Prefix, "AUTH_SECRET": shared.Secret}
			if got, err := ask(t, env, apiToken, it.Cookie); err != nil || got != want {
				t.Errorf("got %q, %v, want %q", got, err, want)
			}
		})
	}

	// Who else may ask, and what happens without the secret.
	cookie := "__Secure-" + shared.Cases[0].Cookie
	if _, err := ask(t, map[string]string{"AUTH_SECRET": shared.Secret}, token, cookie); connect.CodeOf(err) != connect.CodePermissionDenied {
		t.Errorf("another caller: %v", err)
	}
	if _, err := ask(t, nil, apiToken, cookie); connect.CodeOf(err) != connect.CodeFailedPrecondition {
		t.Errorf("without a secret: %v", err)
	}
}
