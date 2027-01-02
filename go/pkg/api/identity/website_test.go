package identity_test

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/url"
	"os"
	"strings"
	"testing"

	"github.com/lobehub/lobehub/go/pkg/api/identity"
	"github.com/lobehub/lobehub/go/pkg/api/internal/testoidc"
	"github.com/lobehub/lobehub/go/pkg/testdb"
)

var website = identity.Website{Secret: "secret-of-the-website-for-tests-only", Secure: true}

func signature(secret, token string) string {
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(token))
	return base64.StdEncoding.EncodeToString(mac.Sum(nil))
}

// cookie is what the browser sends for the session with this token.
func cookie(token string) string {
	return "__Secure-better-auth.session_token=" + url.QueryEscape(token+"."+signature(website.Secret, token))
}

// The same cases are tried with Better Auth itself, in
// src/libs/better-auth/session.bothLanguages.test.ts.
func TestCookiesOfTheWebsite(t *testing.T) {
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
	database := testdb.Open(t, "../store/grants.sql", "lobehub_api")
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

	oidc := testoidc.New(t)
	try := func(t *testing.T, site identity.Website, cookie, want string) {
		t.Helper()
		who := identity.New(http.DefaultClient, oidc.URL, testoidc.Token, site, pool)
		found, err := ask(t, who, map[string]string{"Cookie": cookie})
		if want != "" && (err != nil || found.UserID != want) || want == "" && !signedOut(err) {
			t.Errorf("got %v, %v, want %q", found, err, want)
		}
	}
	for _, it := range shared.Cases {
		t.Run(it.Name, func(t *testing.T) {
			want := ""
			if it.User != nil {
				want = *it.User
			}
			try(t, identity.Website{Secret: shared.Secret, Prefix: it.Prefix, Secure: strings.HasPrefix(it.AppURL, "https://")}, it.Cookie, want)
		})
	}

	// Without a secret anybody could sign.
	try(t, identity.Website{}, "better-auth.session_token=token-of-ada."+signature("", "token-of-ada"), "")
}
