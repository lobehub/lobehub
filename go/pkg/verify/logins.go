package verify

import (
	"context"
	"encoding/json"
	"sync/atomic"
	"time"

	"github.com/go-jose/go-jose/v4"

	oidcv1 "github.com/lobehub/lobehub/go/gen/lobehub/oidc/v1"
	"github.com/lobehub/lobehub/go/gen/lobehub/oidc/v1/oidcv1connect"
)

// Logins checks the access tokens that people's apps get from the OIDC service.
// It can have several issuers, and a key is only good for its own one.
type Logins struct {
	verifier *Verifier
	issuers  atomic.Pointer[map[string]jose.JSONWebKeySet]
}

// NewLogins takes the issuers and their keys from the OIDC service.
func NewLogins(service oidcv1connect.TokenServiceClient) *Logins {
	return newLoginsAt(service, time.Now)
}

func newLoginsAt(service oidcv1connect.TokenServiceClient, now func() time.Time) *Logins {
	l := &Logins{}
	l.verifier = NewAt(func(ctx context.Context) (all jose.JSONWebKeySet, err error) {
		answer, err := service.GetLoginKeys(ctx, &oidcv1.GetLoginKeysRequest{})
		if err != nil {
			return all, err
		}
		issuers := map[string]jose.JSONWebKeySet{}
		for _, it := range answer.GetIssuers() {
			var set jose.JSONWebKeySet
			if err := json.Unmarshal([]byte(it.GetJwks()), &set); err != nil {
				return all, err
			}
			issuers[it.GetIssuer()] = set
			all.Keys = append(all.Keys, set.Keys...)
		}
		l.issuers.Store(&issuers)
		return all, nil
	}, now)
	return l
}

// Load is that of Verifier.
func (l *Logins) Load(ctx context.Context) error { return l.verifier.Load(ctx) }

// Verify returns the claims of a token of one of the issuers. The Issuer of
// expect does not matter.
func (l *Logins) Verify(ctx context.Context, token string, expect Expect) (Claims, error) {
	parsed, err := jose.ParseSignedCompact(token, algorithms)
	if err != nil {
		return nil, invalid("it is not a signed token")
	}
	if _, err := l.verifier.keys(ctx, parsed.Signatures[0].Protected.KeyID); err != nil {
		return nil, err
	}
	expect.Issuer = UnverifiedIssuer(token)
	set, known := (*l.issuers.Load())[expect.Issuer]
	if !known || expect.Issuer == "" {
		return nil, invalid("iss is another one")
	}
	return Token(set, token, l.verifier.now(), expect)
}

// UnverifiedIssuer is what the token says about itself, to choose how to check
// it. It is empty when the token says nothing.
func UnverifiedIssuer(token string) string {
	parsed, err := jose.ParseSignedCompact(token, algorithms)
	if err != nil {
		return ""
	}
	var claims Claims
	if json.Unmarshal(parsed.UnsafePayloadWithoutVerification(), &claims) != nil {
		return ""
	}
	return claims.String("iss")
}
