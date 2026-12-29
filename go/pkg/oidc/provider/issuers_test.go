package provider

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"encoding/json"
	"errors"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/go-jose/go-jose/v4"

	"github.com/lobehub/lobehub/go/pkg/oidc/business"
	"github.com/lobehub/lobehub/go/pkg/oidc/clients"
	"github.com/lobehub/lobehub/go/pkg/oidc/keys"
	"github.com/lobehub/lobehub/go/pkg/oidc/store"
)

func signingKey(t *testing.T, id string) (jose.JSONWebKey, *keys.Set) {
	t.Helper()
	private, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	key := jose.JSONWebKey{Key: private, KeyID: id, Algorithm: "RS256", Use: "sig"}
	raw, err := json.Marshal(jose.JSONWebKeySet{Keys: []jose.JSONWebKey{key}})
	if err != nil {
		t.Fatal(err)
	}
	set, err := keys.Parse(string(raw))
	if err != nil {
		t.Fatal(err)
	}
	return key, set
}

// twoIssuers has one issuer in effect and another one that has issued before.
type twoIssuers struct{ now, before business.Rules }

func (p twoIssuers) ForNewGrant(context.Context, business.Entry, *clients.Client) (business.Rules, error) {
	return p.now, nil
}
func (p twoIssuers) ForRefresh(context.Context, *store.Grant) (business.Rules, error) {
	return p.now, nil
}
func (p twoIssuers) MayContinue(context.Context, business.Entry, *store.Grant) (bool, error) {
	return true, nil
}
func (p twoIssuers) Issuers() []business.Rules { return []business.Rules{p.now, p.before} }

// noRules is a deployment that cannot look its rules up.
type noRules struct{ twoIssuers }

func (noRules) ForNewGrant(context.Context, business.Entry, *clients.Client) (business.Rules, error) {
	return business.Rules{}, errors.New("no rules")
}

// Clients keep the metadata, so a wrong issuer would stay for long.
func TestTheMetadataDoesNotGuessTheIssuer(t *testing.T) {
	r := &request{Provider: &Provider{rules: noRules{}}, base: "https://id.test", r: httptest.NewRequest("GET", "/", nil), w: httptest.NewRecorder()}
	if err := r.discovery(); err == nil {
		t.Error("described an issuer")
	}
}

// Every login on the service's own domain adds a grant, so they are only read
// when one of them can help. There is no database here.
func TestGrantsAreNotReadWhenTheUserHasToAnswer(t *testing.T) {
	r := &request{
		Provider: &Provider{},
		account:  &Account{ID: "user_a"},
		client:   &clients.Client{ID: "app"},
		grant:    &store.Grant{},
		params:   Params{"prompt": "consent", "scope": "openid"},
		r:        httptest.NewRequest("GET", "/auth", nil),
		session:  &browserSession{Session: newSession(), temporary: true},
	}
	if allowed, err := r.allowedBefore(); err != nil || allowed {
		t.Errorf("got %v, %v", allowed, err)
	}
}

// A client goes on using what it knows, also when its next login has another
// issuer than the last one.
func TestWhatAClientKnowsFromItsOtherIssuer(t *testing.T) {
	_, one := signingKey(t, "one")
	_, two := signingKey(t, "two")
	_, foreign := signingKey(t, "foreign")
	appKey, _ := signingKey(t, "app")
	const now, before = "https://id.test", "https://lobehub.test/oidc"
	r := &request{
		Provider: &Provider{rules: twoIssuers{business.Rules{Issuer: now, Keys: one}, business.Rules{Issuer: before, Keys: two}}},
		base:     now,
		client:   &clients.Client{ID: "app"},
		r:        httptest.NewRequest("POST", now+"/token", nil),
	}

	for name, it := range map[string]struct {
		keys             *keys.Set
		issuer, audience string
		ok               bool
	}{
		"the issuer in effect":       {one, now, "app", true},
		"the other issuer":           {two, before, "app", true},
		"the key of another issuer":  {one, before, "app", false},
		"an issuer that is not ours": {two, "https://evil.test", "app", false},
		"a key that is not ours":     {foreign, now, "app", false},
		"another client":             {two, before, "other", false},
	} {
		token, err := it.keys.Sign("", map[string]any{"iss": it.issuer, "sub": "user", "aud": it.audience})
		if err != nil {
			t.Fatal(err)
		}
		if subject, err := r.hint(token); (err == nil) != it.ok || it.ok && subject != "user" {
			t.Errorf("id_token_hint of %s: %q, %v", name, subject, err)
		}
	}

	signer, err := jose.NewSigner(jose.SigningKey{Algorithm: jose.RS256, Key: appKey}, nil)
	if err != nil {
		t.Fatal(err)
	}
	for audience, ok := range map[string]bool{now: true, before: true, now + "/token": true, "https://evil.test": false} {
		claims, _ := json.Marshal(map[string]any{
			"iss": "app", "sub": "app", "aud": audience, "jti": "1", "exp": time.Now().Add(time.Minute).Unix(),
		})
		signed, err := signer.Sign(claims)
		if err != nil {
			t.Fatal(err)
		}
		assertion, _ := signed.CompactSerialize()
		err = r.checkAssertion(assertion, []jose.SignatureAlgorithm{jose.RS256}, jose.JSONWebKeySet{Keys: []jose.JSONWebKey{appKey.Public()}})
		if (err == nil) != ok {
			t.Errorf("an assertion for %s: %v", audience, err)
		}
	}
}
