package verify

import (
	"context"
	"encoding/json"
	"errors"
	"testing"
	"time"

	oidcv1 "github.com/lobehub/lobehub/go/gen/lobehub/oidc/v1"
	"github.com/lobehub/lobehub/go/gen/lobehub/oidc/v1/oidcv1connect"
	"github.com/lobehub/lobehub/go/pkg/oidc/keys"
)

type issuers struct {
	oidcv1connect.TokenServiceClient
	keys map[string]*keys.Set
}

func (i *issuers) GetLoginKeys(context.Context, *oidcv1.GetLoginKeysRequest) (*oidcv1.GetLoginKeysResponse, error) {
	if i.keys == nil {
		return nil, errors.New("down")
	}
	out := &oidcv1.GetLoginKeysResponse{}
	for issuer, set := range i.keys {
		raw, err := json.Marshal(set.Public())
		if err != nil {
			return nil, err
		}
		out.Issuers = append(out.Issuers, &oidcv1.LoginIssuer{Issuer: issuer, Jwks: string(raw)})
	}
	return out, nil
}

func TestLogins(t *testing.T) {
	first, second := newKeys(t, "first"), newKeys(t, "second")
	service, now := &issuers{}, time.Now()
	logins := newLoginsAt(service, func() time.Time { return now })
	verify := func(issuer any, set *keys.Set) error {
		claims := map[string]any{"aud": "urn:a", "sub": "u", "exp": now.Add(time.Hour).Unix()}
		if issuer != nil {
			claims["iss"] = issuer
		}
		_, err := logins.Verify(t.Context(), sign(t, set, claims), Expect{Audience: "urn:a", Subject: true})
		return err
	}
	if err := verify("https://a.test", first); err == nil || errors.Is(err, ErrInvalid) {
		t.Errorf("without keys: %v", err)
	}

	service.keys = map[string]*keys.Set{"https://a.test": first, "https://b.test": second}
	now = now.Add(retryAfter)
	for issuer, set := range service.keys {
		if err := verify(issuer, set); err != nil {
			t.Errorf("%s: %v", issuer, err)
		}
	}
	for name, err := range map[string]error{
		"the key of another issuer": verify("https://a.test", second),
		"an unknown issuer":         verify("https://c.test", first),
		"no issuer":                 verify(nil, first),
		"an issuer that is no text": verify(1, first),
	} {
		if !errors.Is(err, ErrInvalid) {
			t.Errorf("%s: %v", name, err)
		}
	}
	if _, err := logins.Verify(t.Context(), "nonsense", Expect{}); !errors.Is(err, ErrInvalid) {
		t.Errorf("nonsense: %v", err)
	}
}
