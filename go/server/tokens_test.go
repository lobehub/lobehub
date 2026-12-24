package server_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"
	"time"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/types/known/structpb"

	"github.com/lobehub/lobehub/go/business"
	oidcv1 "github.com/lobehub/lobehub/go/gen/lobehub/oidc/v1"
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
		{Verifier: "trpc", Issuer: "https://lobehub.test/oidc", Audiences: []string{"urn:lobehub:chat"}, ClientId: "lobehub-cli", Count: 3},
		{Verifier: "trpc", Purpose: "cli-sandbox", Count: 2},
		{Verifier: "trpc"},
	}}); err != nil {
		t.Fatal(err)
	}
	if want := []business.Usage{
		{Kind: "internal-token", TokenType: "device-exec", Count: 1},
		{Kind: "token-check", Verifier: "trpc", ClientID: "lobehub-cli", Issuer: "https://lobehub.test/oidc", Audience: "urn:lobehub:chat", Count: 3},
		{Kind: "token-check", Verifier: "trpc", Purpose: "cli-sandbox", Problem: "issuer-missing", Count: 2},
	}; !slices.Equal(usages, want) {
		t.Errorf("got %+v", usages)
	}
}
