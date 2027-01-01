package server

import (
	"errors"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/redis/go-redis/v9"

	"github.com/lobehub/lobehub/go/pkg/api/identity"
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
	// Redis is where DeviceKeyService keeps its data. Nil for none, and then the
	// service does not offer it.
	Redis *redis.Options
	// OIDCURL and OIDCToken reach the internal port of the OIDC service, which
	// has the keys that tokens are checked with.
	OIDCURL   string
	OIDCToken string
	// Website is how browsers show who has signed in.
	Website identity.Website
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
		Website: identity.Website{
			Secret: getenv("AUTH_SECRET"),
			Prefix: getenv("AUTH_COOKIE_PREFIX"),
			Secure: strings.HasPrefix(getenv("APP_URL"), "https://"),
		},
		KeepAlive: defaultTimeouts.idle,
	}
	// Without them it would sign out everybody who uses a browser.
	for _, name := range []string{"APP_URL", "AUTH_SECRET"} {
		if first(getenv(name)) == "" {
			problems = append(problems, errors.New("set "+name+" as in the main server"))
		}
	}
	if c.DatabaseURL == "" {
		problems = append(problems, errors.New("set API_DATABASE_URL or DATABASE_URL"))
	}
	// INTERNAL_REDIS_URL is the former name, which the main server still reads too.
	if value := first(getenv("CONFIG_REDIS_URL"), getenv("INTERNAL_REDIS_URL")); value != "" {
		var err error
		if c.Redis, err = redis.ParseURL(value); err != nil {
			// The cause can repeat the password.
			problems = append(problems, errors.New("CONFIG_REDIS_URL is not a redis or rediss address"))
		}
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
