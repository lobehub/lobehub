package server

import (
	"errors"
	"fmt"

	"github.com/lobehub/lobehub/go/caller"
)

// Config is read from the environment.
type Config struct {
	// Addr is where the internal port listens. Only LobeHub's own services may
	// reach it.
	Addr        string
	Credentials caller.Credentials
	DatabaseURL string
}

// ConfigFromEnv reads the configuration through getenv, usually os.Getenv.
func ConfigFromEnv(getenv func(string) string) (Config, error) {
	first := func(values ...string) string {
		for _, it := range values {
			if it != "" {
				return it
			}
		}
		return ""
	}
	c := Config{
		Addr:        first(getenv("HELLO_INTERNAL_ADDR"), "127.0.0.1:3311"),
		DatabaseURL: first(getenv("HELLO_DATABASE_URL"), getenv("DATABASE_URL")),
	}
	if c.DatabaseURL == "" {
		return Config{}, errors.New("set HELLO_DATABASE_URL or DATABASE_URL")
	}
	var err error
	if c.Credentials, err = caller.ParseCredentials(getenv("HELLO_SERVICE_TOKENS")); err != nil {
		return Config{}, fmt.Errorf("HELLO_SERVICE_TOKENS: %w", err)
	}
	return c, nil
}
