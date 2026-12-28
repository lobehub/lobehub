package verify

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/go-jose/go-jose/v4"
)

func TestPublishedKeys(t *testing.T) {
	set := newKeys(t, "a")
	raw, err := json.Marshal(set.Public())
	if err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/oidc/jwks", func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write(raw) })
	mux.HandleFunc("/empty", func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte(`{"keys":[]}`)) })
	mux.HandleFunc("/page", func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte(`<html>`)) })
	mux.HandleFunc("/moved", func(w http.ResponseWriter, r *http.Request) { http.Redirect(w, r, "/oidc/jwks", http.StatusFound) })
	server := httptest.NewServer(mux)
	defer server.Close()

	token := sign(t, set, map[string]any{"exp": time.Now().Add(time.Minute).Unix()})
	for path, ok := range map[string]bool{"/oidc/jwks": true, "/empty": false, "/page": false, "/moved": false, "/nothing": false} {
		fetch, err := PublishedKeys(server.Client(), server.URL+path)
		if err != nil {
			t.Fatal(err)
		}
		v := New(fetch)
		if err := v.Load(t.Context()); (err == nil) != ok {
			t.Errorf("%s: %v", path, err)
		}
		_, err = v.Verify(t.Context(), token, Expect{})
		if (err == nil) != ok || errors.Is(err, ErrInvalid) {
			t.Errorf("%s: %v", path, err)
		}
	}
	for _, address := range []string{"", "lobehub.test/oidc/jwks", "file:///keys", "https://user:password@lobehub.test/oidc/jwks"} {
		if _, err := PublishedKeys(server.Client(), address); err == nil {
			t.Errorf("accepted %q", address)
		}
	}
}

// A service that hangs is not down, but the known keys are as good.
func TestKnownKeysDoNotWaitForASilentService(t *testing.T) {
	set, silent := newKeys(t, "a"), false
	v := New(func(ctx context.Context) (jose.JSONWebKeySet, error) {
		if silent {
			<-ctx.Done()
			return jose.JSONWebKeySet{}, ctx.Err()
		}
		return set.Public(), nil
	})
	now := time.Now()
	v.now = func() time.Time { return now }
	if err := v.Load(t.Context()); err != nil {
		t.Fatal(err)
	}
	silent, now = true, now.Add(refreshAfter)
	ctx, stop := context.WithTimeout(t.Context(), 2*time.Second)
	defer stop()
	if _, err := v.Verify(ctx, sign(t, set, map[string]any{"exp": now.Add(time.Minute).Unix()}), Expect{}); err != nil {
		t.Error(err)
	}
}
