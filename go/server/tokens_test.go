package server_test

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"
	"github.com/go-jose/go-jose/v4"
	"google.golang.org/protobuf/types/known/structpb"

	"github.com/lobehub/lobehub/go/business"
	"github.com/lobehub/lobehub/go/caller"
	oidcv1 "github.com/lobehub/lobehub/go/gen/lobehub/oidc/v1"
	"github.com/lobehub/lobehub/go/oidc/keys"
	"github.com/lobehub/lobehub/go/server"
	"github.com/lobehub/lobehub/go/verify"
)

func TestTokenService(t *testing.T) {
	const market = "test-token-of-the-market-service"
	env := environment("postgres://unused")
	env["OIDC_SERVICE_TOKENS"] += ",market=" + market
	config, err := configure(env)
	if err != nil {
		t.Fatal(err)
	}
	var usages []business.Usage
	slots := business.Default()
	slots.Usage = func(_ context.Context, usage business.Usage) { usages = append(usages, usage) }
	// Internal tokens do not need the database.
	handlers, err := server.New(slots, config, nil)
	if err != nil {
		t.Fatal(err)
	}
	s := httptest.NewServer(handlers.Internal)
	defer s.Close()

	claims, err := structpb.NewStruct(map[string]any{"device_id": "device-1"})
	if err != nil {
		t.Fatal(err)
	}
	request := &oidcv1.IssueTokenRequest{Type: "device-exec", Subject: "user_a", Claims: claims}
	issued, err := verify.Client(http.DefaultClient, s.URL, token).IssueToken(t.Context(), request)
	if err != nil {
		t.Fatal(err)
	}
	if left := time.Until(issued.GetExpiresAt().AsTime()); left < 4*time.Minute || left > 5*time.Minute {
		t.Errorf("expires in %s", left)
	}

	other := verify.Client(http.DefaultClient, s.URL, market)
	if _, err := other.IssueToken(t.Context(), request); connect.CodeOf(err) != connect.CodePermissionDenied {
		t.Errorf("another caller: %v", err)
	}
	// It may check one, though, with a copy of the keys or by asking.
	expect := verify.Expect{Purpose: "device-exec", Subject: true, Claims: []string{"device_id"}}
	if got, err := verify.New(verify.InternalKeys(other)).Verify(t.Context(), issued.GetToken(), expect); err != nil || got.String("device_id") != "device-1" {
		t.Errorf("got %v, %v", got, err)
	}
	for kind, want := range map[string]bool{"device-exec": true, "tunnel-access": false} {
		got, err := other.CheckToken(t.Context(), &oidcv1.CheckTokenRequest{Type: kind, Token: issued.GetToken()})
		if err != nil || got.GetActive() != want || want != (got.GetClaims() != nil) {
			t.Errorf("%s: %v, %v", kind, got, err)
		}
	}

	login, err := other.GetLoginKeys(t.Context(), &oidcv1.GetLoginKeysRequest{})
	if err != nil || len(login.GetIssuers()) != 1 || login.GetIssuers()[0].GetIssuer() != "https://lobehub.test/oidc" {
		t.Errorf("got %v, %v", login, err)
	}

	if _, err := other.ReportTokenUsage(t.Context(), &oidcv1.ReportTokenUsageRequest{Usages: []*oidcv1.TokenUsage{
		{Verifier: "trpc", Issuer: "https://lobehub.test/oidc", Audiences: []string{"urn:lobehub:chat"}, ClientId: "lobehub-cli", KeyId: "key-1", Count: 3},
		{Verifier: "trpc", Purpose: "cli-sandbox", Count: 2},
		{Verifier: "trpc"},
		{Verifier: "acceptance-review", Issuer: "https://lobehub.test/oidc", Audiences: []string{"urn:lobehub:acceptance"}, Count: 1},
		{Verifier: "acceptance-review", Issuer: "https://lobehub.test/oidc", Audiences: []string{"urn:lobehub:site"}, Count: 1},
		{Verifier: "acceptance-review", Issuer: "https://lobehub.test/oidc", Audiences: []string{"urn:lobehub:acceptance-extension"}, Count: 1},
	}}); err != nil {
		t.Fatal(err)
	}
	if want := []business.Usage{
		{Kind: "internal-token", TokenType: "device-exec", Count: 1},
		{Kind: "failure", TokenType: "device-exec", Verifier: "issue-token", Problem: "permission_denied", Count: 1},
		{Kind: "token-check", Verifier: "trpc", ClientID: "lobehub-cli", Issuer: "https://lobehub.test/oidc", Audience: "urn:lobehub:chat", KeyID: "key-1", Count: 3},
		{Kind: "token-check", Verifier: "trpc", Purpose: "cli-sandbox", Problem: "issuer-missing", Count: 2},
		{Kind: "token-check", Verifier: "acceptance-review", Issuer: "https://lobehub.test/oidc", Audience: "urn:lobehub:acceptance", Count: 1},
		{Kind: "token-check", Verifier: "acceptance-review", Issuer: "https://lobehub.test/oidc", Audience: "urn:lobehub:site", Count: 1},
		{Kind: "token-check", Verifier: "acceptance-review", Issuer: "https://lobehub.test/oidc", Audience: "urn:lobehub:acceptance-extension", Count: 1},
	}; !slices.Equal(usages, want) {
		t.Errorf("got %+v", usages)
	}
}

// What a client is refused is counted, but not that it has to wait for the user.
func TestFailuresAreCounted(t *testing.T) {
	db := open(t)
	config, err := configure(environment(db.URL))
	if err != nil {
		t.Fatal(err)
	}
	var usages []business.Usage
	slots := business.Default()
	slots.Usage = func(_ context.Context, usage business.Usage) { usages = append(usages, usage) }
	handlers, err := server.New(slots, config, db.Service(t))
	if err != nil {
		t.Fatal(err)
	}
	post := func(path string, form url.Values) map[string]any {
		r := httptest.NewRequest(http.MethodPost, "/oidc"+path, strings.NewReader(form.Encode()))
		r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		r.Header.Set(caller.CredentialHeader, token)
		w := httptest.NewRecorder()
		handlers.Internal.ServeHTTP(w, r)
		var out map[string]any
		if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
			t.Fatalf("%s: %d %s", path, w.Code, w.Body)
		}
		return out
	}
	const deviceGrant = "urn:ietf:params:oauth:grant-type:device_code"
	started := post("/device/auth", url.Values{"client_id": {"lobehub-cli"}, "scope": {"openid"}})
	for _, it := range []struct {
		form          url.Values
		client, route string
		problem       string
	}{
		{url.Values{"client_id": {"lobehub-cli"}, "grant_type": {deviceGrant}, "device_code": {started["device_code"].(string)}}, "", "", ""},
		{url.Values{"client_id": {"lobehub-cli"}, "grant_type": {"refresh_token"}, "refresh_token": {"x"}}, "lobehub-cli", "token/refresh_token", "invalid_grant"},
		{url.Values{"client_id": {"lobehub-cli"}, "grant_type": {"made up"}}, "lobehub-cli", "token", "unsupported_grant_type"},
		{url.Values{"client_id": {"made up"}, "grant_type": {"refresh_token"}}, "", "token/refresh_token", "invalid_client"},
	} {
		usages = nil
		post("/token", it.form)
		var want []business.Usage
		if it.problem != "" {
			want = []business.Usage{{Kind: "failure", ClientID: it.client, Verifier: it.route, Problem: it.problem, Count: 1}}
		}
		for i := range usages {
			usages[i].Host = ""
		}
		if !slices.Equal(usages, want) {
			t.Errorf("%v: got %+v", it.form, usages)
		}
	}
}

type rulesWithKeys struct {
	business.RulePolicy
	keys *keys.Set
}

func (r rulesWithKeys) Issuers() []business.Rules {
	return append(r.RulePolicy.Issuers(), business.Rules{Issuer: "https://id.test", Keys: r.keys})
}

// The main service finds the key of a token by its id only.
func TestAnotherIssuerNeedsKeysWithIDsOfTheirOwn(t *testing.T) {
	config, err := configure(environment("postgres://unused"))
	if err != nil {
		t.Fatal(err)
	}
	id := config.Provider.Deployment.Keys.Public().Keys[0].KeyID
	for kid, ok := range map[string]bool{"another": true, id: false} {
		private, err := rsa.GenerateKey(rand.Reader, 2048)
		if err != nil {
			t.Fatal(err)
		}
		raw, err := json.Marshal(jose.JSONWebKeySet{Keys: []jose.JSONWebKey{{Key: private, KeyID: kid}}})
		if err != nil {
			t.Fatal(err)
		}
		set, err := keys.Parse(string(raw))
		if err != nil {
			t.Fatal(err)
		}
		slots := business.Default()
		rules := slots.Rules
		slots.Rules = func(d business.Deployment) (business.RulePolicy, error) {
			policy, err := rules(d)
			return rulesWithKeys{policy, set}, err
		}
		if _, err := server.New(slots, config, nil); (err == nil) != ok {
			t.Errorf("%s: %v", kid, err)
		}
	}
}
