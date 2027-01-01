package server

import (
	"errors"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// Config is read from the environment.
type Config struct {
	// Addr is where clients are answered. A gateway and the main server send
	// their requests here.
	Addr string
	// MetricsAddr is where Prometheus reads /metrics, without a credential. Empty
	// for none.
	MetricsAddr string
	DatabaseURL string
	// OIDCURL and OIDCToken reach the internal port of the OIDC service, which
	// has the keys that tokens are checked with, and knows the website's sessions.
	OIDCURL   string
	OIDCToken string
	// KeepAlive is how long a connection may wait for its next request.
	KeepAlive time.Duration
}

// ConfigFromEnv reads the configuration through getenv, usually os.Getenv. An
// error names the variable and never repeats its value.
func ConfigFromEnv(getenv func(string) string) (Config, error) {
	var problems []error
	first := func(values ...string) string {
		for _, it := range values {
			if it = strings.TrimSpace(it); it != "" {
				return it
			}
		}
		return ""
	}
	c := Config{
		Addr:        first(getenv("API_ADDR"), "127.0.0.1:3314"),
		MetricsAddr: first(getenv("API_METRICS_ADDR")),
		DatabaseURL: first(getenv("API_DATABASE_URL"), getenv("DATABASE_URL")),
		OIDCURL:     strings.TrimSuffix(first(getenv("OIDC_SERVICE_URL")), "/"),
		OIDCToken:   first(getenv("OIDC_SERVICE_TOKEN")),
		KeepAlive:   defaultTimeouts.idle,
	}
	if c.DatabaseURL == "" {
		problems = append(problems, errors.New("set API_DATABASE_URL or DATABASE_URL"))
	}
	if c.OIDCToken == "" {
		problems = append(problems, errors.New("set OIDC_SERVICE_TOKEN"))
	}
	if c.OIDCURL == "" {
		problems = append(problems, errors.New("set OIDC_SERVICE_URL"))
	} else if parsed, err := url.Parse(c.OIDCURL); err != nil || parsed.Host == "" || parsed.Scheme != "http" && parsed.Scheme != "https" {
		problems = append(problems, errors.New("OIDC_SERVICE_URL is not an http address"))
	}
	if value := first(getenv("KEEP_ALIVE_TIMEOUT")); value != "" {
		ms, err := strconv.ParseInt(value, 10, 32)
		if err != nil || ms <= 0 {
			problems = append(problems, errors.New("KEEP_ALIVE_TIMEOUT is not a number of milliseconds"))
		}
		c.KeepAlive = time.Duration(ms) * time.Millisecond
	}
	return c, errors.Join(problems...)
}
