package identity_test

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"testing"
	"time"

	"connectrpc.com/connect"

	"github.com/lobehub/lobehub/go/pkg/api/identity"
	"github.com/lobehub/lobehub/go/pkg/api/internal/testoidc"
	"github.com/lobehub/lobehub/go/pkg/oidc/provider"
	"github.com/lobehub/lobehub/go/pkg/testdb"
)

type claims = map[string]any

// ask returns who the service takes the sender for.
func ask(t *testing.T, who *identity.Interceptor, headers map[string]string) (identity.Identity, error) {
	t.Helper()
	r := connect.NewRequest(&struct{}{})
	for name, value := range headers {
		r.Header().Set(name, value)
	}
	var found identity.Identity
	_, err := who.WrapUnary(func(ctx context.Context, _ connect.AnyRequest) (connect.AnyResponse, error) {
		found = identity.Of(ctx)
		return nil, nil
	})(t.Context(), r)
	return found, err
}

func login(t *testing.T, oidc *testoidc.Service, change claims) string {
	t.Helper()
	now := time.Now().Unix()
	out := claims{
		"iss": testoidc.Issuer, "aud": []string{provider.APIAudience}, "sub": "ada", "client_id": "lobehub-desktop",
		"scope": "openid profile", "iat": now, "exp": now + 3600,
	}
	maps.Copy(out, change)
	maps.DeleteFunc(out, func(_ string, value any) bool { return value == nil })
	return oidc.Sign(t, out)
}

func signedOut(err error) bool {
	var refused *connect.Error
	return errors.As(err, &refused) && refused.Code() == connect.CodeUnauthenticated && refused.Meta().Get("X-Auth-Required") == "true"
}

func start(t *testing.T, statements ...string) (*testoidc.Service, *identity.Interceptor, testdb.DB) {
	t.Helper()
	database := testdb.Open(t, "../store/grants.sql", "lobehub_api")
	for _, sql := range statements {
		if _, err := database.Owner.Exec(t.Context(), sql); err != nil {
			t.Fatal(err)
		}
	}
	oidc := testoidc.New(t)
	return oidc, identity.New(http.DefaultClient, oidc.URL, testoidc.Token, website, database.Service(t)), database
}

const sessions = `INSERT INTO auth_sessions (id, token, user_id, updated_at, expires_at)
	SELECT id, 'session-of-' || id, id, now(), now() AT TIME ZONE 'UTC' + interval '1 hour' FROM users`

func TestTokens(t *testing.T) {
	oidc, who, database := start(t, `INSERT INTO users (id) VALUES ('ada')`)
	now := time.Now().Unix()
	for name, it := range map[string]struct {
		token string
		ok    bool
	}{
		"a login":                         {login(t, oidc, nil), true},
		"an app that the owner has added": {login(t, oidc, claims{"client_id": "lca_somebody"}), true},
		"another app of LobeHub":          {login(t, oidc, claims{"client_id": "lobehub-pet"}), true},
		"has expired":                     {login(t, oidc, claims{"exp": now - 1}), false},
		"an app that registered itself":   {login(t, oidc, claims{"client_id": "lcd_somebody"}), false},
		"no app":                          {login(t, oidc, claims{"client_id": nil}), false},
		"an app for its owner":            {login(t, oidc, claims{"client_id": "lca_somebody", "lobehub_owner": "ada"}), false},
		"an app for itself":               {login(t, oidc, claims{"client_id": "ada"}), false},
		"only some scopes":                {login(t, oidc, claims{"scope": "openid chat:read"}), false},
		"another audience":                {login(t, oidc, claims{"aud": "https://lobehub.test/mcp"}), false},
		"another issuer":                  {login(t, oidc, claims{"iss": "https://evil.test"}), false},
		"no issuer":                       {login(t, oidc, claims{"iss": nil}), false},
		"bound to a key":                  {login(t, oidc, claims{"cnf": claims{"jkt": "a"}}), false},
		"a purpose of its own":            {login(t, oidc, claims{"purpose": "cli-sandbox"}), false},
		"somebody else's key":             {login(t, testoidc.New(t), nil), false},
		"a user who is gone":              {login(t, oidc, claims{"sub": "bob"}), false},
		"nonsense":                        {"nonsense", false},
		"nothing":                         {"", false},
	} {
		found, err := ask(t, who, map[string]string{"Oidc-Auth": it.token})
		if it.ok && (err != nil || found != identity.Identity{UserID: "ada"}) || !it.ok && !signedOut(err) {
			t.Errorf("%s: got %v, %v", name, found, err)
		}
	}
	// tRPC does not read this header either.
	if _, err := ask(t, who, map[string]string{"Authorization": "Bearer " + login(t, oidc, nil)}); !signedOut(err) {
		t.Errorf("in another header: %v", err)
	}

	// Keys that are known stay good. Without any, nobody is signed out.
	token := login(t, oidc, nil)
	oidc.Close()
	if _, err := ask(t, who, map[string]string{"Oidc-Auth": token}); err != nil {
		t.Errorf("while the OIDC service is down: %v", err)
	}
	if err := who.Ready(t.Context()); err != nil {
		t.Errorf("not ready any more: %v", err)
	}
	fresh := identity.New(http.DefaultClient, oidc.URL, testoidc.Token, website, database.Service(t))
	if _, err := ask(t, fresh, map[string]string{"Oidc-Auth": token}); connect.CodeOf(err) != connect.CodeUnavailable {
		t.Errorf("without keys: %v", err)
	}
	if fresh.Ready(t.Context()) == nil {
		t.Error("ready without keys")
	}
}

// Which cookies are good is in website_test.go.
func TestSessions(t *testing.T) {
	oidc, who, database := start(t, `INSERT INTO users (id) VALUES ('ada'), ('bob')`, sessions)
	ada := cookie("session-of-ada")
	for name, it := range map[string]struct {
		headers map[string]string
		user    string
	}{
		"a session":             {map[string]string{"Cookie": "theme=dark; " + ada + "; a=b"}, "ada"},
		"no session":            {map[string]string{"Cookie": cookie("session-of-nobody")}, ""},
		"another cookie":        {map[string]string{"Cookie": "theme=dark"}, ""},
		"the token comes first": {map[string]string{"Cookie": ada, "Oidc-Auth": login(t, oidc, claims{"sub": "bob"})}, "bob"},
		// The same as with tRPC.
		"a token that is not good":      {map[string]string{"Cookie": ada, "Oidc-Auth": "nonsense"}, "ada"},
		"a token of a user who is gone": {map[string]string{"Cookie": ada, "Oidc-Auth": login(t, oidc, claims{"sub": "gone"})}, ""},
	} {
		found, err := ask(t, who, it.headers)
		if it.user != "" && (err != nil || found.UserID != it.user) || it.user == "" && !signedOut(err) {
			t.Errorf("%s: got %v, %v", name, found, err)
		}
	}

	// Signing out counts at once.
	if _, err := database.Owner.Exec(t.Context(), `DELETE FROM auth_sessions WHERE user_id = 'ada'`); err != nil {
		t.Fatal(err)
	}
	if _, err := ask(t, who, map[string]string{"Cookie": ada}); !signedOut(err) {
		t.Errorf("after signing out: %v", err)
	}
	oidc.Close()
	if found, err := ask(t, who, map[string]string{"Cookie": cookie("session-of-bob")}); err != nil || found.UserID != "bob" {
		t.Errorf("while the OIDC service is down: got %v, %v", found, err)
	}
	// Nobody is signed out because the database fails.
	if _, err := database.Owner.Exec(t.Context(), `REVOKE SELECT (token) ON auth_sessions FROM lobehub_api`); err != nil {
		t.Fatal(err)
	}
	if _, err := ask(t, who, map[string]string{"Cookie": cookie("session-of-bob")}); err == nil || signedOut(err) {
		t.Errorf("while the database fails: %v", err)
	}
}

func TestAnAPIKeyIsNobodyElse(t *testing.T) {
	oidc, who, _ := start(t, `INSERT INTO users (id) VALUES ('ada')`, sessions)
	_, err := ask(t, who, map[string]string{
		"Cookie": cookie("session-of-ada"), "Oidc-Auth": login(t, oidc, nil), "X-API-Key": "sk-lh-key",
	})
	if connect.CodeOf(err) != connect.CodePermissionDenied {
		t.Errorf("got %v", err)
	}
}

func TestAccountsAndWorkspaces(t *testing.T) {
	now := time.Now().Truncate(time.Second)
	oidc, who, _ := start(t,
		fmt.Sprintf(`INSERT INTO users (id, banned, ban_expires, sessions_revoked_at) VALUES
			('ada', false, null, null), ('banned', true, null, null),
			('banned-for-now', true, now() + interval '1 day', null), ('banned-before', true, now() - interval '1 day', null),
			('signed-out', false, null, to_timestamp(%d)), ('signed-in-again', false, null, to_timestamp(%d.5))`, now.Unix()+1, now.Unix()),
		`INSERT INTO workspaces (id, slug, name, primary_owner_id) VALUES ('team', 'team', 'Team', 'ada'), ('others', 'others', 'Others', 'ada')`,
		`INSERT INTO workspace_members (workspace_id, user_id, role, deleted_at) VALUES ('team', 'ada', 'viewer', null), ('others', 'ada', 'member', now())`,
		sessions,
	)
	for name, it := range map[string]struct {
		user, asked, workspace string
		token, session         bool
	}{
		"own data":           {"ada", "", "", true, true},
		"a member":           {"ada", "team", "team", true, true},
		"no member any more": {"ada", "others", "", true, true},
		"no such workspace":  {"ada", "nowhere", "", true, true},
		"never a member":     {"banned-before", "team", "", true, true},
		"banned":             {"banned", "", "", false, false},
		"banned for now":     {"banned-for-now", "", "", false, false},
		// That deletes the sessions there were, so this one is newer.
		"signed out everywhere": {"signed-out", "", "", false, true},
		"in the same second":    {"signed-in-again", "", "", true, true},
	} {
		for kind, by := range map[string]struct {
			header, value string
			ok            bool
		}{
			"token":   {"Oidc-Auth", login(t, oidc, claims{"sub": it.user, "iat": now.Unix()}), it.token},
			"session": {"Cookie", cookie("session-of-" + it.user), it.session},
		} {
			found, err := ask(t, who, map[string]string{by.header: by.value, "X-Workspace-Id": it.asked})
			if by.ok && (err != nil || found != identity.Identity{UserID: it.user, WorkspaceID: it.workspace}) || !by.ok && !signedOut(err) {
				t.Errorf("%s, %s: got %v, %v", name, kind, found, err)
			}
		}
	}
}

// The OIDC service refuses this service itself then, which is not about the user.
func TestAWrongCredentialSignsNobodyOut(t *testing.T) {
	oidc := testoidc.New(t)
	who := identity.New(http.DefaultClient, oidc.URL, "not-the-credential-of-this-service", website, nil)
	if _, err := ask(t, who, map[string]string{"Oidc-Auth": login(t, oidc, nil)}); connect.CodeOf(err) != connect.CodeUnavailable {
		t.Errorf("got %v", err)
	}
}
