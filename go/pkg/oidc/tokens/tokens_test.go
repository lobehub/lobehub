package tokens_test

import (
	"crypto/rand"
	"crypto/rsa"
	"encoding/json"
	"errors"
	"maps"
	"strings"
	"testing"
	"time"

	"github.com/go-jose/go-jose/v4"

	"github.com/lobehub/lobehub/go/pkg/oidc/business"
	"github.com/lobehub/lobehub/go/pkg/oidc/keys"
	"github.com/lobehub/lobehub/go/pkg/oidc/tokens"
	"github.com/lobehub/lobehub/go/pkg/verify"
)

type types = map[string]business.TokenType

func newKeys(t *testing.T, id string) *keys.Set {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(jose.JSONWebKeySet{Keys: []jose.JSONWebKey{{Key: key, KeyID: id, Algorithm: "RS256", Use: "sig"}}})
	if err != nil {
		t.Fatal(err)
	}
	set, err := keys.Parse(string(raw))
	if err != nil {
		t.Fatal(err)
	}
	return set
}

func registry(t *testing.T, change func(types)) (*tokens.Registry, error) {
	t.Helper()
	return tokens.New(business.Deployment{Keys: newKeys(t, "main")}, func(_ business.Deployment, all map[string]business.TokenType) error {
		if change != nil {
			change(all)
		}
		return nil
	})
}

func TestCliSandboxDeviceExecContext(t *testing.T) {
	r, err := registry(t, nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, scope := range []string{"personal", "ws-1"} {
		token, _, err := r.Issue(tokens.Request{
			Caller: "lobehub", Type: "cli-sandbox", Subject: "user_a",
			Claims: map[string]any{"device_exec_operation_id": "op-1", "device_exec_workspace_id": scope},
		})
		if err != nil {
			t.Fatal(err)
		}
		claims, err := r.Check("cli-sandbox", token)
		if err != nil || claims.String("device_exec_operation_id") != "op-1" || claims.String("device_exec_workspace_id") != scope {
			t.Errorf("context claims: %v, %v", claims, err)
		}
	}
	token, _, err := r.Issue(tokens.Request{Caller: "lobehub", Type: "cli-sandbox", Subject: "user_a"})
	if err != nil {
		t.Fatal(err)
	}
	claims, err := r.Check("cli-sandbox", token)
	if err != nil || claims.String("device_exec_operation_id") != "" {
		t.Errorf("ordinary sandbox changed: %v, %v", claims, err)
	}
}

func TestIssue(t *testing.T) {
	r, err := registry(t, nil)
	if err != nil {
		t.Fatal(err)
	}
	valid := func() tokens.Request {
		return tokens.Request{
			Caller: "lobehub", Type: "device-exec", Subject: "user_a",
			Claims: map[string]any{"device_id": "device-1"},
		}
	}
	q := valid()
	q.Claims["single_use"] = true
	q.Claims["device_owner_id"] = "owner-1"
	token, expires, err := r.Issue(q)
	if err != nil {
		t.Fatal(err)
	}
	if left := time.Until(expires); left < 4*time.Minute || left > 5*time.Minute {
		t.Errorf("expires in %s", left)
	}
	claims, err := r.Check("device-exec", token)
	if err != nil || claims.String("device_id") != "device-1" || claims.String("device_owner_id") != "owner-1" || claims.String("sub") != "user_a" || claims["single_use"] != true || claims.String("jti") == "" {
		t.Errorf("got %v, %v", claims, err)
	}
	tunnelToken, _, err := r.Issue(tokens.Request{
		Caller: "lobehub", Type: "tunnel-access", Subject: "user_a",
		Claims: map[string]any{"device_id": "device-1", "device_owner_id": "owner-1", "workspace_id": "ws-1"},
	})
	if err != nil {
		t.Fatal(err)
	}
	tunnelClaims, err := r.Check("tunnel-access", tunnelToken)
	if err != nil || tunnelClaims.String("device_id") != "device-1" || tunnelClaims.String("device_owner_id") != "owner-1" || tunnelClaims.String("workspace_id") != "ws-1" {
		t.Errorf("tunnel claims: %v, %v", tunnelClaims, err)
	}
	if _, err := r.Check("managed-device", token); !errors.Is(err, verify.ErrInvalid) {
		t.Errorf("as another type: %v", err)
	}

	long, none := time.Hour, time.Duration(0)
	for name, change := range map[string]func(*tokens.Request){
		"may not ask":       func(q *tokens.Request) { q.Caller = "market" },
		"no such":           func(q *tokens.Request) { q.Type = "unknown" },
		"subject":           func(q *tokens.Request) { q.Subject = "" },
		"device_id":         func(q *tokens.Request) { q.Claims = nil },
		`no claim "admin"`:  func(q *tokens.Request) { q.Claims["admin"] = true },
		`no claim "sub"`:    func(q *tokens.Request) { q.Claims["sub"] = "user_b" },
		"at most 5m":        func(q *tokens.Request) { q.TTL = &long },
		"positive":          func(q *tokens.Request) { q.TTL = &none },
		"not the workspace": func(q *tokens.Request) { q.Type, q.Claims["workspace_id"] = "managed-device", "workspace" },
		"another user": func(q *tokens.Request) {
			q.Type, q.Claims = "mcp-device-callback", map[string]any{"grant": map[string]any{"userId": "user_b"}}
		},
		"audience": func(q *tokens.Request) {
			q.Type, q.Claims = "acceptance-review", map[string]any{"aud": "urn:lobehub:chat"}
		},
	} {
		q := valid()
		q.Claims = maps.Clone(q.Claims)
		change(&q)
		if _, _, err := r.Issue(q); err == nil || !strings.Contains(err.Error(), name) {
			t.Errorf("%s: %v", name, err)
		}
	}
}

// INTERNAL_JWT_EXPIRATION sets it, and self-hosted servers may use hours.
func TestInternalCallsMayLastADay(t *testing.T) {
	r, err := registry(t, nil)
	if err != nil {
		t.Fatal(err)
	}
	day := 24 * time.Hour
	if _, _, err := r.Issue(tokens.Request{Caller: "lobehub", Type: "lobe-internal-call", TTL: &day}); err != nil {
		t.Error(err)
	}
}

func TestReviewTokensAreForOneAcceptance(t *testing.T) {
	r, err := registry(t, nil)
	if err != nil {
		t.Fatal(err)
	}
	token, _, err := r.Issue(tokens.Request{
		Caller: "lobehub", Type: "acceptance-review", Subject: "user_a",
		Claims: map[string]any{"aud": "urn:lobehub:acceptance:acc_1"},
	})
	if err != nil {
		t.Fatal(err)
	}
	claims, err := r.Check("acceptance-review", token)
	if err != nil || claims.String("aud") != "urn:lobehub:acceptance:acc_1" || claims.String("scope") != "acceptance:review" {
		t.Errorf("got %v, %v", claims, err)
	}
}

// gatewayTickets are one valid request for each ticket of the gateway of Agent Runtime.
func gatewayTickets() map[string]struct {
	expect verify.Expect
	claims map[string]any
} {
	digest := strings.Repeat("a", 64)
	return map[string]struct {
		expect verify.Expect
		claims map[string]any
	}{
		"agent-runtime-browser":      {verify.BrowserTicket, map[string]any{"view": "visitor", "operation_id": "op_1"}},
		"agent-runtime-device":       {verify.DeviceTicket, map[string]any{"device_id": "device-1"}},
		"agent-runtime-terminal":     {verify.TerminalTicket, map[string]any{"device_id": "device-1", "terminal_id": "t", "access": "read"}},
		"agent-runtime-terminal-rpc": {verify.TerminalRPCTicket, map[string]any{"device_id": "device-1", "body_digest": digest}},
		"agent-runtime-file-version": {verify.FileVersionTicket, map[string]any{"device_id": "device-1", "body_digest": digest}},
	}
}

// The gateway uses the same definitions, so no ticket is good for another one.
func TestATicketOfTheGatewayIsForOneUse(t *testing.T) {
	set := newKeys(t, "main")
	r, err := tokens.New(business.Deployment{Keys: set}, func(business.Deployment, map[string]business.TokenType) error { return nil })
	if err != nil {
		t.Fatal(err)
	}
	for name, it := range gatewayTickets() {
		token, expires, err := r.Issue(tokens.Request{Caller: "lobehub", Type: name, Subject: "user_a", Claims: it.claims})
		if err != nil {
			t.Errorf("%s: %v", name, err)
			continue
		}
		if left := time.Until(expires); left > it.expect.MaxTTL || left < it.expect.MaxTTL-5*time.Second {
			t.Errorf("%s expires in %s", name, left)
		}
		for other, that := range gatewayTickets() {
			claims, err := verify.Token(set.Public(), token, time.Now(), that.expect)
			if (err == nil) != (name == other) {
				t.Errorf("%s as %s: %v", name, other, err)
			}
			if err == nil && (claims.String("iss") != tokens.InternalIssuer || claims.String("sub") != "user_a" || claims.String("jti") == "") {
				t.Errorf("%s says %v", name, claims)
			}
		}
		long := it.expect.MaxTTL + time.Second
		if _, _, err := r.Issue(tokens.Request{Caller: "lobehub", Type: name, Subject: "user_a", Claims: it.claims, TTL: &long}); err == nil {
			t.Errorf("%s lasts longer than %s", name, it.expect.MaxTTL)
		}
		if _, _, err := r.Issue(tokens.Request{Caller: "lobehub", Type: name, Claims: it.claims}); err == nil {
			t.Errorf("%s is for nobody", name)
		}
	}
}

func TestTicketsOfTheGatewayRefuseContradictions(t *testing.T) {
	r, err := registry(t, nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, it := range []struct {
		name   string
		claims map[string]any
		ok     bool
	}{
		{"agent-runtime-browser", map[string]any{"view": "owner"}, true},
		{"agent-runtime-browser", map[string]any{"view": "owner", "operation_id": "op_1"}, true},
		{"agent-runtime-browser", map[string]any{"view": "workspace", "operation_id": "op_1"}, true},
		// A visitor sees one run and never the rest of an account.
		{"agent-runtime-browser", map[string]any{"view": "visitor"}, false},
		{"agent-runtime-browser", map[string]any{"view": "workspace"}, false},
		{"agent-runtime-browser", map[string]any{"view": "everyone", "operation_id": "op_1"}, false},
		{"agent-runtime-browser", map[string]any{"view": "owner", "operation_id": 1}, false},
		{"agent-runtime-browser", map[string]any{"operation_id": "op_1"}, false},
		{"agent-runtime-browser", map[string]any{"view": "visitor", "operation_id": "op_1", "owner_id": "user_b"}, false},
		{"agent-runtime-terminal", map[string]any{"device_id": "d", "terminal_id": "t", "access": "admin"}, false},
	} {
		if _, _, err := r.Issue(tokens.Request{Caller: "lobehub", Type: it.name, Subject: "user_a", Claims: it.claims}); (err == nil) != it.ok {
			t.Errorf("%s with %v: %v", it.name, it.claims, err)
		}
	}
}

func TestADeploymentMovesATypeToItsOwnKey(t *testing.T) {
	internal := newKeys(t, "internal")
	r, err := registry(t, func(all types) {
		it := all["device-exec"]
		it.Issuer, it.Audience, it.ID, it.Keys = tokens.InternalIssuer, "urn:lobehub:device-gateway", true, internal
		all["device-exec"] = it
	})
	if err != nil {
		t.Fatal(err)
	}
	token, _, err := r.Issue(tokens.Request{
		Caller: "lobehub", Type: "device-exec", Subject: "user_a", Claims: map[string]any{"device_id": "d"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := verify.Token(internal.Public(), token, time.Now(), verify.Expect{
		Issuer: tokens.InternalIssuer, Audience: "urn:lobehub:device-gateway", Purpose: "device-exec",
		Subject: true, Claims: []string{"device_id", "jti"},
	}); err != nil {
		t.Error(err)
	}
	if public := r.Keys(); len(public.Keys) != 2 || !public.Keys[0].IsPublic() || !public.Keys[1].IsPublic() {
		t.Errorf("got %d keys", len(public.Keys))
	}
}

func TestATypeMovesToStricterRulesAndBack(t *testing.T) {
	next, moved := newKeys(t, "next"), false
	r, err := registry(t, func(all types) {
		it := all["device-exec"]
		stricter := it
		stricter.Keys, stricter.Issuer, stricter.Audience, stricter.ID = next, tokens.InternalIssuer, "urn:lobehub:device-exec", true
		it.Next, it.UseNext = &stricter, func() bool { return moved }
		all["device-exec"] = it
	})
	if err != nil {
		t.Fatal(err)
	}
	if public := r.Keys(); len(public.Keys) != 2 {
		t.Errorf("services have to know both keys before the move, got %d", len(public.Keys))
	}
	var issued []string
	for _, moved = range []bool{false, true, false} {
		token, _, err := r.Issue(tokens.Request{
			Caller: "lobehub", Type: "device-exec", Subject: "user_a", Claims: map[string]any{"device_id": "d"},
		})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := verify.Token(next.Public(), token, time.Now(), verify.Expect{
			Issuer: tokens.InternalIssuer, Audience: "urn:lobehub:device-exec", Purpose: "device-exec",
			Subject: true, Claims: []string{"device_id", "jti"},
		}); (err == nil) != moved {
			t.Errorf("moved %t: %v", moved, err)
		}
		issued = append(issued, token)
	}
	for i, token := range issued {
		if _, err := r.Check("device-exec", token); err != nil {
			t.Errorf("token %d: %v", i, err)
		}
	}
	// A key says which rules a token follows.
	loose, err := next.Sign("", map[string]any{
		"purpose": "device-exec", "sub": "user_a", "device_id": "d", "exp": time.Now().Add(time.Minute).Unix(),
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := r.Check("device-exec", loose); !errors.Is(err, verify.ErrInvalid) {
		t.Errorf("the stricter key with the old claims: %v", err)
	}
	for _, it := range []struct {
		accepted tokens.Accepted
		want     string
	}{
		{tokens.Accepted{Purpose: "device-exec"}, "issuer-missing"},
		{tokens.Accepted{Purpose: "device-exec", Issuer: tokens.InternalIssuer, Audiences: []string{"urn:lobehub:device-exec"}}, ""},
	} {
		if got := r.Problem(it.accepted, nil, nil); got != it.want {
			t.Errorf("%+v: got %q, want %q", it.accepted, got, it.want)
		}
	}
}

// A deployment can write the claims in any Go type. They come back as JSON.
func TestFixedClaimsOfEveryKind(t *testing.T) {
	shared := newKeys(t, "shared")
	with := func(value any) (*tokens.Registry, error) {
		return registry(t, func(all types) {
			it := all["device-exec"]
			it.Issuer, it.Keys, it.Fixed = tokens.InternalIssuer, shared, map[string]any{"extra": value}
			all["device-exec"] = it
		})
	}
	other, err := with([]any{"another one"})
	if err != nil {
		t.Fatal(err)
	}
	for _, value := range []any{1, 1.5, true, "a", []string{"a", "b"}, map[string]any{"b": 1, "a": []any{nil}}} {
		r, err := with(value)
		if err != nil {
			t.Fatal(err)
		}
		token, _, err := r.Issue(tokens.Request{
			Caller: "lobehub", Type: "device-exec", Subject: "user_a", Claims: map[string]any{"device_id": "device-1"},
		})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := r.Check("device-exec", token); err != nil {
			t.Errorf("%v: %v", value, err)
		}
		if _, err := other.Check("device-exec", token); !errors.Is(err, verify.ErrInvalid) {
			t.Errorf("%v is not another claim: %v", value, err)
		}
	}
	if _, err := with(func() {}); err == nil {
		t.Error("a claim that is not JSON was registered")
	}
}

func TestAWrongRegistrationStopsTheStart(t *testing.T) {
	own := newKeys(t, "own")
	for want, change := range map[string]func(*business.TokenType){
		"no keys":         func(it *business.TokenType) { it.Keys = nil },
		"belong together": func(it *business.TokenType) { it.Next = &business.TokenType{} },
		"next: it has no k": func(it *business.TokenType) {
			it.Next, it.UseNext = &business.TokenType{}, func() bool { return false }
		},
		"nobody":        func(it *business.TokenType) { it.Callers = nil },
		"lifetime":      func(it *business.TokenType) { it.MaxTTL = time.Second },
		"sub is set by": func(it *business.TokenType) { it.Optional = []string{"sub"} },
		"listed twice":  func(it *business.TokenType) { it.Optional = it.Required },
		// The main service only trusts such a key for tokens that say what they are.
		"needs the issuer": func(it *business.TokenType) { it.Keys = own },
		"and a purpose": func(it *business.TokenType) {
			it.Keys, it.Issuer, it.Purpose = own, tokens.InternalIssuer, ""
		},
		"needs the issuer urn": func(it *business.TokenType) {
			next := *it
			next.Keys = own
			it.Next, it.UseNext = &next, func() bool { return false }
		},
		"named by the calle": func(it *business.TokenType) { it.Audiences = func(string) bool { return true } },
	} {
		_, err := registry(t, func(all types) {
			it := all["device-exec"]
			change(&it)
			all["device-exec"] = it
		})
		if err == nil || !strings.Contains(err.Error(), want) || !strings.Contains(err.Error(), "device-exec") {
			t.Errorf("%s: %v", want, err)
		}
	}
}

func TestProblem(t *testing.T) {
	r, err := registry(t, nil)
	if err != nil {
		t.Fatal(err)
	}
	const issuer, api = "https://app.test/oidc", "urn:lobehub:chat"
	for _, it := range []struct {
		accepted tokens.Accepted
		want     string
	}{
		{tokens.Accepted{Issuer: issuer, Audiences: []string{api}}, ""},
		{tokens.Accepted{Audiences: []string{api}}, "issuer-missing"},
		{tokens.Accepted{Issuer: "https://other.test", Audiences: []string{api}}, "issuer-unknown"},
		{tokens.Accepted{Issuer: issuer}, "audience-missing"},
		{tokens.Accepted{Issuer: issuer, Audiences: []string{"lobehub-cli"}}, "audience-unknown"},
		{tokens.Accepted{Issuer: tokens.InternalIssuer, Audiences: []string{"urn:lobehub:hetero-operation"}, Purpose: "hetero-operation"}, ""},
		{tokens.Accepted{Issuer: issuer, Audiences: []string{api}, Purpose: "hetero-operation"}, "issuer-unknown"},
		{tokens.Accepted{Purpose: "cli-sandbox"}, "issuer-missing"},
		{tokens.Accepted{Purpose: "other"}, "purpose-unknown"},
	} {
		if got := r.Problem(it.accepted, []string{issuer}, []string{api}); got != it.want {
			t.Errorf("%+v: got %q, want %q", it.accepted, got, it.want)
		}
	}
}
