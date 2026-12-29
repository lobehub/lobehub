package server_test

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"
	"github.com/go-jose/go-jose/v4"
	"google.golang.org/protobuf/types/known/structpb"

	"github.com/lobehub/lobehub/go/business"
	oidcv1 "github.com/lobehub/lobehub/go/gen/lobehub/oidc/v1"
	"github.com/lobehub/lobehub/go/oidc/keys"
	"github.com/lobehub/lobehub/go/oidc/tokens"
	"github.com/lobehub/lobehub/go/server"
	"github.com/lobehub/lobehub/go/verify"
)

func TestTokenService(t *testing.T) {
	const gateway = "test-token-of-the-gateway-service"
	env := environment("postgres://unused")
	env["OIDC_SERVICE_TOKENS"] += ",agent-runtime-gateway=" + gateway
	config, err := configure(env)
	if err != nil {
		t.Fatal(err)
	}
	var usages []business.Usage
	slots := business.Default()
	slots.TokenTypes = func(d business.Deployment, types map[string]business.TokenType) error {
		types["not-for-lobehub"] = business.TokenType{
			Issuer: tokens.InternalIssuer, Purpose: "not-for-lobehub", Keys: d.Keys,
			TTL: time.Minute, MaxTTL: time.Minute, Callers: []string{"market"},
		}
		return nil
	}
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
	main := verify.Client(http.DefaultClient, s.URL, token)
	issued, err := main.IssueToken(t.Context(), request)
	if err != nil {
		t.Fatal(err)
	}
	if left := time.Until(issued.GetExpiresAt().AsTime()); left < 4*time.Minute || left > 5*time.Minute {
		t.Errorf("expires in %s", left)
	}

	other := verify.Client(http.DefaultClient, s.URL, gateway)
	if _, err := other.IssueToken(t.Context(), request); connect.CodeOf(err) != connect.CodePermissionDenied {
		t.Errorf("another caller: %v", err)
	}
	// The table lets the main service in, and the type of the token does not.
	if _, err := main.IssueToken(t.Context(), &oidcv1.IssueTokenRequest{Type: "not-for-lobehub"}); connect.CodeOf(err) != connect.CodePermissionDenied {
		t.Errorf("a type of another caller: %v", err)
	}
	// The other one may check a token, though, with a copy of the keys.
	expect := verify.Expect{Purpose: "device-exec", Subject: true, Claims: []string{"device_id"}}
	if got, err := verify.New(verify.InternalKeys(other)).Verify(t.Context(), issued.GetToken(), expect); err != nil || got.String("device_id") != "device-1" {
		t.Errorf("got %v, %v", got, err)
	}
	// Nobody asks the service instead.
	if _, err := main.CheckToken(t.Context(), &oidcv1.CheckTokenRequest{Type: "device-exec", Token: issued.GetToken()}); connect.CodeOf(err) != connect.CodePermissionDenied {
		t.Errorf("CheckToken: %v", err)
	}

	login, err := main.GetLoginKeys(t.Context(), &oidcv1.GetLoginKeysRequest{})
	if err != nil || len(login.GetIssuers()) != 1 || login.GetIssuers()[0].GetIssuer() != "https://lobehub.test/oidc" {
		t.Errorf("got %v, %v", login, err)
	}

	if _, err := main.ReportTokenUsage(t.Context(), &oidcv1.ReportTokenUsageRequest{Usages: []*oidcv1.TokenUsage{
		{Verifier: "trpc", Issuer: "https://lobehub.test/oidc", Audiences: []string{"urn:lobehub:chat"}, ClientId: "lobehub-cli", Count: 3},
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
		{Kind: "token-check", Verifier: "trpc", ClientID: "lobehub-cli", Issuer: "https://lobehub.test/oidc", Audience: "urn:lobehub:chat", Count: 3},
		{Kind: "token-check", Verifier: "trpc", Purpose: "cli-sandbox", Problem: "issuer-missing", Count: 2},
		{Kind: "token-check", Verifier: "acceptance-review", Issuer: "https://lobehub.test/oidc", Audience: "urn:lobehub:acceptance", Count: 1},
		{Kind: "token-check", Verifier: "acceptance-review", Issuer: "https://lobehub.test/oidc", Audience: "urn:lobehub:site", Count: 1},
		{Kind: "token-check", Verifier: "acceptance-review", Issuer: "https://lobehub.test/oidc", Audience: "urn:lobehub:acceptance-extension", Count: 1},
	}; !slices.Equal(usages, want) {
		t.Errorf("got %+v", usages)
	}
}

type rulesWithOnly struct {
	business.RulePolicy
	keys *keys.Set
}

func (r rulesWithOnly) Issuers() []business.Rules {
	return []business.Rules{{Issuer: "https://id.test", Keys: r.keys}}
}

// The main service knows the deployment's own keys by their being good for both.
func TestTheKeysOfTheDeploymentStayInBothLists(t *testing.T) {
	config, err := configure(environment("postgres://unused"))
	if err != nil {
		t.Fatal(err)
	}
	other := newKeys(t, "another")
	logins := business.Default()
	rules := logins.Rules
	logins.Rules = func(d business.Deployment) (business.RulePolicy, error) {
		policy, err := rules(d)
		return rulesWithOnly{policy, other}, err
	}
	internal := business.Default()
	internal.TokenTypes = func(_ business.Deployment, types map[string]business.TokenType) error {
		for name, it := range types {
			it.Issuer, it.Purpose, it.Keys = tokens.InternalIssuer, name, other
			types[name] = it
		}
		return nil
	}
	for name, slots := range map[string]business.Slots{"logins": logins, "internal tokens": internal} {
		if _, err := server.New(slots, config, nil); err == nil || !strings.Contains(err.Error(), "JWKS_KEY") {
			t.Errorf("%s with other keys only: %v", name, err)
		}
	}

	// And no other key is, or the main service would trust it for everything.
	both := business.Default()
	both.Rules = func(d business.Deployment) (business.RulePolicy, error) {
		policy, err := rules(d)
		return rulesWithKeys{policy, other}, err
	}
	both.TokenTypes = func(_ business.Deployment, types map[string]business.TokenType) error {
		types["own"] = business.TokenType{
			Issuer: tokens.InternalIssuer, Purpose: "own", Keys: other,
			TTL: time.Minute, MaxTTL: time.Minute, Callers: []string{"lobehub"},
		}
		return nil
	}
	if _, err := server.New(both, config, nil); err == nil || !strings.Contains(err.Error(), "another") {
		t.Errorf("one other key for both: %v", err)
	}
}

func newKeys(t *testing.T, kid string) *keys.Set {
	t.Helper()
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
	return set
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
		set := newKeys(t, kid)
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
