package server_test

import (
	"strings"
	"testing"
)

func TestConfigFromEnv(t *testing.T) {
	env := environment("shared")
	config, err := configure(env)
	if err != nil {
		t.Fatal(err)
	}
	if config.DatabaseURL != "shared" || !strings.HasPrefix(config.Addr, "127.0.0.1:") {
		t.Errorf("got %q on %q", config.DatabaseURL, config.Addr)
	}
	env["OIDC_DATABASE_URL"] = "own"
	if config, err = configure(env); err != nil || config.DatabaseURL != "own" {
		t.Errorf("got %q, %v", config.DatabaseURL, err)
	}

	for name := range environment("shared") {
		env := environment("shared")
		delete(env, name)
		if _, err := configure(env); err == nil || !strings.Contains(err.Error(), name) {
			t.Errorf("without %s: %v", name, err)
		}
	}

	env = environment("shared")
	env["OIDC_PUBLIC_ADDR"] = ":443"
	if _, err := configure(env); err == nil || !strings.Contains(err.Error(), "OIDC_PUBLIC_URL") {
		t.Errorf("a public port without its address: %v", err)
	}
}

// A value in the wrong variable must not end up in the log.
func TestConfigErrorsDoNotRepeatValues(t *testing.T) {
	const secret = "do not repeat this"
	for name := range environment("shared") {
		env := environment("shared")
		env[name] = secret
		if _, err := configure(env); err != nil && strings.Contains(err.Error(), secret) {
			t.Errorf("%s: %v", name, err)
		}
	}
}
