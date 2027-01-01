// Package testticket signs tickets for the gateway in tests, as the OIDC service
// does.
package testticket

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"encoding/json"
	"testing"
	"time"

	"github.com/go-jose/go-jose/v4"

	"github.com/lobehub/lobehub/go/pkg/oidc/keys"
	"github.com/lobehub/lobehub/go/pkg/verify"
)

// Key signs tickets.
type Key struct {
	*keys.Set
	// JWKS is the value of JWKS_KEY.
	JWKS string
}

func newKey(id string) (Key, error) {
	private, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		return Key{}, err
	}
	raw, err := json.Marshal(jose.JSONWebKeySet{Keys: []jose.JSONWebKey{{Key: private, KeyID: id, Algorithm: "RS256", Use: "sig"}}})
	if err != nil {
		return Key{}, err
	}
	set, err := keys.Parse(string(raw))
	return Key{set, string(raw)}, err
}

func NewKey(t testing.TB, id string) Key {
	t.Helper()
	key, err := newKey(id)
	if err != nil {
		t.Fatal(err)
	}
	return key
}

// Default signs for every gateway with Keys. Making a key takes long.
var Default = func() Key {
	key, err := newKey("test")
	if err != nil {
		panic(err)
	}
	return key
}()

// Keys are what a gateway checks the tickets of Default with.
func Keys() *verify.Verifier {
	return verify.New(func(context.Context) (jose.JSONWebKeySet, error) { return Default.Public(), nil })
}

// Sign makes a ticket that is good for as long as its kind may be. Claims are
// added to it or replace its own, and one that is nil is left out.
func (k Key) Sign(t testing.TB, kind verify.Expect, subject string, claims map[string]any) string {
	t.Helper()
	now := time.Now()
	all := map[string]any{
		"iss": kind.Issuer, "aud": kind.Audience, "purpose": kind.Purpose, "sub": subject, "jti": rand.Text(),
		"iat": now.Unix(), "exp": now.Add(kind.MaxTTL).Unix(),
	}
	for name, value := range claims {
		if all[name] = value; value == nil {
			delete(all, name)
		}
	}
	token, err := k.Set.Sign("", all)
	if err != nil {
		t.Fatal(err)
	}
	return token
}

// Sign makes a ticket with the default key.
func Sign(t testing.TB, kind verify.Expect, subject string, claims map[string]any) string {
	t.Helper()
	return Default.Sign(t, kind, subject, claims)
}

// Browser is a ticket for all that a user sees of the own runs.
func Browser(t testing.TB, user string) string {
	t.Helper()
	return Sign(t, verify.BrowserTicket, user, map[string]any{"view": "owner"})
}

// Device is a ticket to connect a device of a user.
func Device(t testing.TB, user, device string) string {
	t.Helper()
	return Sign(t, verify.DeviceTicket, user, map[string]any{"device_id": device})
}
