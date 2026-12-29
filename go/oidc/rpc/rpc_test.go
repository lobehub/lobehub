package rpc

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"encoding/json"
	"errors"
	"testing"

	"connectrpc.com/connect"
	"github.com/go-jose/go-jose/v4"

	"github.com/lobehub/lobehub/go/business"
	oidcv1 "github.com/lobehub/lobehub/go/gen/lobehub/oidc/v1"
	"github.com/lobehub/lobehub/go/oidc/keys"
	"github.com/lobehub/lobehub/go/oidc/tokens"
)

// The server lets nobody call this yet.
func TestCheckToken(t *testing.T) {
	private, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(jose.JSONWebKeySet{Keys: []jose.JSONWebKey{{Key: private, KeyID: "k"}}})
	if err != nil {
		t.Fatal(err)
	}
	set, err := keys.Parse(string(raw))
	if err != nil {
		t.Fatal(err)
	}
	registry, err := tokens.New(business.Deployment{Keys: set}, func(business.Deployment, map[string]business.TokenType) error { return nil })
	if err != nil {
		t.Fatal(err)
	}
	token, _, err := registry.Issue(tokens.Request{
		Caller: "lobehub", Type: "device-exec", Subject: "user_a", Claims: map[string]any{"device_id": "device-1"},
	})
	if err != nil {
		t.Fatal(err)
	}
	s := &tokenService{registry: registry}
	for kind, want := range map[string]bool{"device-exec": true, "tunnel-access": false} {
		got, err := s.CheckToken(t.Context(), &oidcv1.CheckTokenRequest{Type: kind, Token: token})
		if err != nil || got.GetActive() != want || want != (got.GetClaims() != nil) {
			t.Errorf("%s: %v, %v", kind, got, err)
		}
	}
}

// A deployment's own code can ask other services, and pass on their errors.
func TestOnlyRefusalsAreWrittenForTheCaller(t *testing.T) {
	for _, test := range []struct {
		err     error
		code    connect.Code
		message string
	}{
		{notFound("app"), connect.CodeNotFound, "app not found"},
		{errors.New("dial tcp 10.0.0.1:5432"), connect.CodeUnavailable, "the service cannot answer right now"},
		{connect.NewError(connect.CodePermissionDenied, errors.New("dial tcp 10.0.0.1:80")), connect.CodeUnavailable, "the service cannot answer right now"},
	} {
		call := unexpected().WrapUnary(func(context.Context, connect.AnyRequest) (connect.AnyResponse, error) { return nil, test.err })
		_, err := call(t.Context(), connect.NewRequest(&struct{}{}))
		var got *connect.Error
		if !errors.As(err, &got) || got.Code() != test.code || got.Message() != test.message {
			t.Errorf("%v: got %v", test.err, err)
		}
	}
}
