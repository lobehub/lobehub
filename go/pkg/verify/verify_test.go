package verify

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"encoding/json"
	"errors"
	"testing"
	"time"

	"github.com/go-jose/go-jose/v4"

	"github.com/lobehub/lobehub/go/pkg/oidc/keys"
)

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

func sign(t *testing.T, set *keys.Set, claims map[string]any) string {
	t.Helper()
	token, err := set.Sign("", claims)
	if err != nil {
		t.Fatal(err)
	}
	return token
}

func TestToken(t *testing.T) {
	set, now := newKeys(t, "a"), time.Now()
	expect := Expect{Issuer: "urn:i", Audience: "urn:a", Purpose: "p", Subject: true, Claims: []string{"device_id"}}
	for name, it := range map[string]struct {
		change func(map[string]any)
		ok     bool
	}{
		"valid":              {func(map[string]any) {}, true},
		"a list of one":      {func(c map[string]any) { c["aud"] = []string{"urn:a"} }, true},
		"two audiences":      {func(c map[string]any) { c["aud"] = []string{"urn:a", "urn:b"} }, false},
		"another issuer":     {func(c map[string]any) { c["iss"] = "urn:j" }, false},
		"no issuer":          {func(c map[string]any) { delete(c, "iss") }, false},
		"another purpose":    {func(c map[string]any) { c["purpose"] = "q" }, false},
		"no subject":         {func(c map[string]any) { delete(c, "sub") }, false},
		"no device":          {func(c map[string]any) { c["device_id"] = "" }, false},
		"expired":            {func(c map[string]any) { c["exp"] = now.Unix() }, false},
		"without an end":     {func(c map[string]any) { delete(c, "exp") }, false},
		"not valid for now":  {func(c map[string]any) { c["nbf"] = now.Add(time.Minute).Unix() }, false},
		"an end that is odd": {func(c map[string]any) { c["exp"] = "tomorrow" }, false},
	} {
		claims := map[string]any{
			"iss": "urn:i", "aud": "urn:a", "purpose": "p", "sub": "u", "device_id": "d",
			"exp": now.Add(time.Minute).Unix(),
		}
		it.change(claims)
		_, err := Token(set.Public(), sign(t, set, claims), now, expect)
		if it.ok != (err == nil) || err != nil && !errors.Is(err, ErrInvalid) {
			t.Errorf("%s: %v", name, err)
		}
	}

	old := sign(t, set, map[string]any{"purpose": "p", "sub": "u", "exp": now.Add(time.Minute).Unix()})
	if _, err := Token(set.Public(), old, now, expect, Expect{Purpose: "p", Subject: true}); err != nil {
		t.Errorf("one of two kinds: %v", err)
	}
	if _, err := Token(set.Public(), old, now, Expect{Subject: true}); err == nil {
		t.Error("a token with a purpose passed as one without")
	}
	if _, err := Token(newKeys(t, "a").Public(), old, now, Expect{Purpose: "p"}); !errors.Is(err, ErrInvalid) {
		t.Errorf("a key of somebody else: %v", err)
	}
}

func TestShortLivedToken(t *testing.T) {
	set, now := newKeys(t, "a"), time.Now()
	expect := Expect{Purpose: "p", MaxTTL: time.Minute, Skew: 10 * time.Second, Check: func(c Claims) error {
		if c.String("access") == "" {
			return errors.New("the access is missing")
		}
		return nil
	}}
	for name, it := range map[string]struct {
		change func(map[string]any)
		ok     bool
	}{
		"valid":                   {func(map[string]any) {}, true},
		"a clock that is ahead":   {func(c map[string]any) { c["iat"], c["exp"] = now.Unix()+9, now.Unix()+69 }, true},
		"from the future":         {func(c map[string]any) { c["iat"], c["exp"] = now.Unix()+12, now.Unix()+60 }, false},
		"too long":                {func(c map[string]any) { c["exp"] = now.Unix() + 62 }, false},
		"without a start":         {func(c map[string]any) { delete(c, "iat") }, false},
		"an end before the start": {func(c map[string]any) { c["iat"], c["exp"] = now.Unix()+9, now.Unix()+5 }, false},
		// A clock that is behind does not make a token last longer.
		"expired":         {func(c map[string]any) { c["iat"], c["exp"] = now.Unix()-60, now.Unix() }, false},
		"a contradiction": {func(c map[string]any) { delete(c, "access") }, false},
	} {
		claims := map[string]any{"purpose": "p", "access": "read", "iat": now.Unix(), "exp": now.Unix() + 60}
		it.change(claims)
		_, err := Token(set.Public(), sign(t, set, claims), now, expect)
		if it.ok != (err == nil) || err != nil && !errors.Is(err, ErrInvalid) {
			t.Errorf("%s: %v", name, err)
		}
	}
}

func TestVerifierKeepsTheKeys(t *testing.T) {
	first, second := newKeys(t, "first"), newKeys(t, "second")
	now := time.Now()
	current, down, loads := first.Public(), false, 0
	v := New(func(context.Context) (jose.JSONWebKeySet, error) {
		loads++
		if down {
			return jose.JSONWebKeySet{}, errors.New("down")
		}
		return current, nil
	})
	v.now = func() time.Time { return now }
	check := func(set *keys.Set) error {
		_, err := v.Verify(t.Context(), sign(t, set, map[string]any{"exp": now.Add(time.Hour).Unix()}), Expect{})
		return err
	}
	want := func(step string, err error, valid bool, count int) {
		t.Helper()
		if (err == nil) != valid || loads != count {
			t.Errorf("%s: %v after %d loads", step, err, loads)
		}
	}

	down = true
	err := check(first)
	want("nothing is known", err, false, 1)
	if errors.Is(err, ErrInvalid) {
		t.Error("an outage passed as a wrong token")
	}
	down = false
	now = now.Add(retryAfter)
	want("loaded", check(first), true, 2)
	want("kept", check(first), true, 2)
	want("an unknown key does not load at once", check(second), false, 2)

	current = jose.JSONWebKeySet{Keys: append(second.Public().Keys, first.Public().Keys...)}
	now = now.Add(retryAfter)
	want("rotated", check(second), true, 3)

	down = true
	now = now.Add(refreshAfter)
	want("known keys outlive an outage", check(first), true, 4)

	down, current = false, second.Public()
	now = now.Add(retryAfter)
	want("withdrawn", check(first), false, 5)
}

// Anyone can send a token with an unknown key.
func TestAnUnknownKeyDoesNotHoldUpTheKnownOnes(t *testing.T) {
	known, unknown := newKeys(t, "known"), newKeys(t, "unknown")
	loading, answer := make(chan struct{}), make(chan struct{})
	first := true
	v := New(func(context.Context) (jose.JSONWebKeySet, error) {
		if !first {
			close(loading)
			<-answer
		}
		first = false
		return known.Public(), nil
	})
	now := time.Now()
	v.now = func() time.Time { return now }
	claims := map[string]any{"exp": now.Add(time.Hour).Unix()}
	good, bad := sign(t, known, claims), sign(t, unknown, claims)
	if _, err := v.Verify(t.Context(), good, Expect{}); err != nil {
		t.Fatal(err)
	}

	now = now.Add(retryAfter)
	refused := make(chan error)
	go func() {
		_, err := v.Verify(context.Background(), bad, Expect{})
		refused <- err
	}()
	<-loading
	verified := make(chan error, 1)
	go func() {
		_, err := v.Verify(context.Background(), good, Expect{})
		verified <- err
	}()
	select {
	case err := <-verified:
		if err != nil {
			t.Error(err)
		}
	case <-time.After(2 * time.Second):
		t.Error("it waits for the service")
	}
	close(answer)
	if err := <-refused; !errors.Is(err, ErrInvalid) {
		t.Errorf("got %v", err)
	}
}
