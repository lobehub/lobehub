package identity_test

import (
	"context"
	"errors"
	"maps"
	"testing"
	"time"

	"connectrpc.com/connect"

	oidcv1 "github.com/lobehub/lobehub/go/gen/lobehub/oidc/v1"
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

func TestTokens(t *testing.T) {
	oidc := testoidc.New(t)
	database := testdb.Open(t, "../store/grants.sql", "lobehub_api")
	if _, err := database.Owner.Exec(t.Context(), `INSERT INTO users (id) VALUES ('ada')`); err != nil {
		t.Fatal(err)
	}
	who := identity.New(oidc.Client(testoidc.Token), database.Service(t))

	now := time.Now().Unix()
	with := func(base claims, change claims) claims {
		out := maps.Clone(base)
		maps.Copy(out, change)
		maps.DeleteFunc(out, func(_ string, value any) bool { return value == nil })
		return out
	}
	login := claims{
		"iss": testoidc.Issuer, "aud": []string{provider.APIAudience}, "sub": "ada", "client_id": "lobehub-desktop",
		"scope": "read", "iat": now, "exp": now + 3600,
	}
	ticket := claims{
		"iss": "urn:lobehub:internal", "aud": "urn:lobehub:api", "purpose": "api-ticket", "sub": "ada",
		"iat": now, "exp": now + 300,
	}
	for name, it := range map[string]struct {
		token string
		ok    bool
	}{
		"a login":                   {oidc.Sign(t, login), true},
		"a ticket":                  {oidc.Sign(t, ticket), true},
		"a login that has expired":  {oidc.Sign(t, with(login, claims{"exp": now - 1})), false},
		"a ticket that has expired": {oidc.Sign(t, with(ticket, claims{"iat": now - 300, "exp": now})), false},
		"a ticket for too long":     {oidc.Sign(t, with(ticket, claims{"exp": now + 3600})), false},
		"another app":               {oidc.Sign(t, with(login, claims{"client_id": "lca_somebody"})), false},
		"no app":                    {oidc.Sign(t, with(login, claims{"client_id": nil})), false},
		"only some scopes":          {oidc.Sign(t, with(login, claims{"scope": "read chat:read"})), false},
		"another audience":          {oidc.Sign(t, with(login, claims{"aud": "https://lobehub.test/mcp"})), false},
		"another issuer":            {oidc.Sign(t, with(login, claims{"iss": "https://evil.test"})), false},
		"no issuer":                 {oidc.Sign(t, with(login, claims{"iss": nil})), false},
		"bound to a key":            {oidc.Sign(t, with(login, claims{"cnf": claims{"jkt": "a"}})), false},
		"a purpose of its own":      {oidc.Sign(t, with(login, claims{"purpose": "cli-sandbox"})), false},
		"a ticket for the gateway": {oidc.Sign(t, with(ticket, claims{
			"aud": "urn:lobehub:agent-runtime:gateway", "purpose": "agent-runtime-browser", "view": "owner",
		})), false},
		"somebody else's key": {testoidc.New(t).Sign(t, login), false},
		"a user who is gone":  {oidc.Sign(t, with(login, claims{"sub": "bob"})), false},
		"nonsense":            {"nonsense", false},
		"nothing":             {"", false},
	} {
		for _, headers := range []map[string]string{{"Oidc-Auth": it.token}, {"Authorization": "Bearer " + it.token}} {
			found, err := ask(t, who, headers)
			if it.ok {
				if err != nil || found != (identity.Identity{UserID: "ada"}) {
					t.Errorf("%s: got %v, %v", name, found, err)
				}
				continue
			}
			var refused *connect.Error
			if !errors.As(err, &refused) || refused.Code() != connect.CodeUnauthenticated || refused.Meta().Get("X-Auth-Required") != "true" {
				t.Errorf("%s: got %v, %v", name, found, err)
			}
		}
	}
	// What the main server gets for a page.
	issued, err := oidc.Client(testoidc.MainToken).IssueToken(t.Context(), &oidcv1.IssueTokenRequest{Type: "api-ticket", Subject: "ada"})
	if err != nil {
		t.Fatal(err)
	}
	if found, err := ask(t, who, map[string]string{"Oidc-Auth": issued.GetToken()}); err != nil || found.UserID != "ada" {
		t.Errorf("an issued ticket: got %v, %v", found, err)
	}

	// A cookie says nothing here, so another site cannot use it either.
	if _, err := ask(t, who, map[string]string{"Cookie": "better-auth.session_token=a"}); connect.CodeOf(err) != connect.CodeUnauthenticated {
		t.Errorf("a cookie: %v", err)
	}

	// Keys that are known stay good. Without any, nobody is signed out.
	oidc.Close()
	if _, err := ask(t, who, map[string]string{"Oidc-Auth": oidc.Sign(t, login)}); err != nil {
		t.Errorf("while the OIDC service is down: %v", err)
	}
	if err := who.Ready(t.Context()); err != nil {
		t.Errorf("not ready any more: %v", err)
	}
	fresh := identity.New(oidc.Client(testoidc.Token), database.Service(t))
	for _, token := range []claims{login, ticket} {
		if _, err := ask(t, fresh, map[string]string{"Oidc-Auth": oidc.Sign(t, token)}); connect.CodeOf(err) != connect.CodeUnavailable {
			t.Errorf("without keys: %v", err)
		}
	}
	if fresh.Ready(t.Context()) == nil {
		t.Error("ready without keys")
	}
}

func TestAccountsAndWorkspaces(t *testing.T) {
	oidc := testoidc.New(t)
	database := testdb.Open(t, "../store/grants.sql", "lobehub_api")
	now := time.Now().Truncate(time.Second)
	for _, sql := range []string{
		`INSERT INTO users (id, banned, ban_expires, sessions_revoked_at) VALUES
			('ada', false, null, null), ('banned', true, null, null),
			('banned-for-now', true, now() + interval '1 day', null), ('banned-before', true, now() - interval '1 day', null),
			('signed-out', false, null, to_timestamp($1)), ('signed-in-again', false, null, to_timestamp($1 - 0.5))`,
		`INSERT INTO workspaces (id, slug, name, primary_owner_id) VALUES ('team', 'team', 'Team', 'ada'), ('others', 'others', 'Others', 'ada')`,
		`INSERT INTO workspace_members (workspace_id, user_id, role, deleted_at) VALUES ('team', 'ada', 'viewer', null), ('others', 'ada', 'member', now())`,
	} {
		args := []any{}
		if sql[:17] == "INSERT INTO users" {
			args = append(args, float64(now.Unix()+1))
		}
		if _, err := database.Owner.Exec(t.Context(), sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	who := identity.New(oidc.Client(testoidc.Token), database.Service(t))
	for name, it := range map[string]struct {
		user, asked, workspace string
		ok                     bool
	}{
		"own data":              {"ada", "", "", true},
		"a member":              {"ada", "team", "team", true},
		"no member any more":    {"ada", "others", "", true},
		"no such workspace":     {"ada", "nowhere", "", true},
		"never a member":        {"banned-before", "team", "", true},
		"banned":                {"banned", "", "", false},
		"banned for now":        {"banned-for-now", "", "", false},
		"signed out everywhere": {"signed-out", "", "", false},
		"in the same second":    {"signed-in-again", "", "", true},
	} {
		token := oidc.Sign(t, claims{
			"iss": "urn:lobehub:internal", "aud": "urn:lobehub:api", "purpose": "api-ticket", "sub": it.user,
			"iat": now.Unix(), "exp": now.Unix() + 300,
		})
		found, err := ask(t, who, map[string]string{"Oidc-Auth": token, "X-Workspace-Id": it.asked})
		if it.ok && (err != nil || found != identity.Identity{UserID: it.user, WorkspaceID: it.workspace}) ||
			!it.ok && connect.CodeOf(err) != connect.CodeUnauthenticated {
			t.Errorf("%s: got %v, %v", name, found, err)
		}
	}
}

// The OIDC service refuses this service itself then, which is not about the user.
func TestAWrongCredentialSignsNobodyOut(t *testing.T) {
	oidc := testoidc.New(t)
	who := identity.New(oidc.Client("not-the-credential-of-this-service"), nil)
	_, err := ask(t, who, map[string]string{"Oidc-Auth": oidc.Sign(t, claims{"iss": testoidc.Issuer})})
	if connect.CodeOf(err) != connect.CodeUnavailable {
		t.Errorf("got %v", err)
	}
}
