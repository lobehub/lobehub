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
	// HostURL and HostToken reach HostService in the main server.
	HostURL   string
	HostToken string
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
		HostURL:     first(getenv("API_HOST_URL")),
		HostToken:   first(getenv("API_HOST_TOKEN")),
		KeepAlive:   defaultTimeouts.idle,
	}
	if c.DatabaseURL == "" {
		problems = append(problems, errors.New("set API_DATABASE_URL or DATABASE_URL"))
	}
	if c.HostToken == "" {
		problems = append(problems, errors.New("set API_HOST_TOKEN"))
	}
	if c.HostURL == "" {
		problems = append(problems, errors.New("set API_HOST_URL"))
	} else if parsed, err := url.Parse(c.HostURL); err != nil || parsed.Host == "" || parsed.Scheme != "http" && parsed.Scheme != "https" {
		problems = append(problems, errors.New("API_HOST_URL is not an http address"))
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
