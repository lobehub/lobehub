package bridge

import (
	"strings"
	"testing"
)

func TestSecret(t *testing.T) {
	for raw, want := range map[string]string{"": "", " \n": "", "edge-secret\n": "edge-secret", "a!~": "a!~"} {
		if got, err := Secret(raw); err != nil || got != want {
			t.Errorf("%q: %q %v", raw, got, err)
		}
	}
	for _, raw := range []string{"edge-\nsecret", "edge secret", "edge-sécret", "edge\x7f"} {
		if _, err := Secret(raw); err == nil || strings.Contains(err.Error(), "edge") {
			t.Errorf("%q: %v", raw, err)
		}
	}
}

func TestHeaders(t *testing.T) {
	marked := Headers("service", "mark")
	if marked.Get("Authorization") != "Bearer service" || marked.Get("x-lobe-gateway-secret") != "mark" {
		t.Error(marked)
	}
	if plain := Headers("service", ""); len(plain) != 1 {
		t.Error(plain)
	}
}
