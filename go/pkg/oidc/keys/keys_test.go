package keys_test

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/rsa"
	"encoding/json"
	"testing"

	"github.com/go-jose/go-jose/v4"

	"github.com/lobehub/lobehub/go/pkg/oidc/keys"
)

func setOf(t *testing.T, list ...jose.JSONWebKey) string {
	t.Helper()
	set, err := json.Marshal(jose.JSONWebKeySet{Keys: list})
	if err != nil {
		t.Fatal(err)
	}
	return string(set)
}

// A set can hold keys for other purposes, and "alg" is optional.
func TestTheFirstKeyThatFitsSigns(t *testing.T) {
	curve, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	other, fits := jose.JSONWebKey{Key: curve, KeyID: "other"}, jose.JSONWebKey{KeyID: "fits"}
	if fits.Key, err = rsa.GenerateKey(rand.Reader, 2048); err != nil {
		t.Fatal(err)
	}

	set, err := keys.Parse(setOf(t, other, fits))
	if err != nil {
		t.Fatal(err)
	}
	token, err := set.Sign("", map[string]string{"sub": "user_a"})
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := set.Verify(token); err != nil {
		t.Error(err)
	}
	if got := set.Public().Keys; len(got) != 1 || got[0].KeyID != "fits" {
		t.Errorf("published %d keys", len(got))
	}

	if _, err := keys.Parse(setOf(t, other)); err == nil {
		t.Error("a set that cannot sign was accepted")
	}
}

func TestOneIDCannotNameTwoKeys(t *testing.T) {
	public := func(id string) jose.JSONWebKeySet {
		key, err := rsa.GenerateKey(rand.Reader, 2048)
		if err != nil {
			t.Fatal(err)
		}
		return jose.JSONWebKeySet{Keys: []jose.JSONWebKey{{Key: &key.PublicKey, KeyID: id}}}
	}
	one, two := public("one"), public("two")
	if merged, err := keys.Merge(one, two, one); err != nil || len(merged.Keys) != 2 {
		t.Errorf("got %d keys, %v", len(merged.Keys), err)
	}
	if _, err := keys.Merge(one, public("one")); err == nil {
		t.Error("accepted another key with the same id")
	}
}
