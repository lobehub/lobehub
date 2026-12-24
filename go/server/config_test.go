package server_test

import (
	"strings"
	"testing"

	"github.com/lobehub/lobehub/go/server"
)

func TestConfigFromEnv(t *testing.T) {
	tokens := "lobehub-server=" + token
	read := func(env map[string]string) (server.Config, error) {
		return server.ConfigFromEnv(func(name string) string { return env[name] })
	}

	config, err := read(map[string]string{"DATABASE_URL": "shared", "HELLO_SERVICE_TOKENS": tokens})
	if err != nil {
		t.Fatal(err)
	}
	if config.DatabaseURL != "shared" || !strings.HasPrefix(config.Addr, "127.0.0.1:") {
		t.Errorf("got %q on %q", config.DatabaseURL, config.Addr)
	}
	config, err = read(map[string]string{"DATABASE_URL": "shared", "HELLO_DATABASE_URL": "own", "HELLO_SERVICE_TOKENS": tokens})
	if err != nil || config.DatabaseURL != "own" {
		t.Errorf("got %q, %v", config.DatabaseURL, err)
	}

	for missing, env := range map[string]map[string]string{
		"DATABASE_URL":         {"HELLO_SERVICE_TOKENS": tokens},
		"HELLO_SERVICE_TOKENS": {"DATABASE_URL": "shared"},
	} {
		if _, err := read(env); err == nil || !strings.Contains(err.Error(), missing) {
			t.Errorf("without %s: %v", missing, err)
		}
	}
}
