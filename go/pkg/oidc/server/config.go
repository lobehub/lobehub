package server

import (
	"errors"
	"fmt"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/lobehub/lobehub/go/pkg/caller"
	"github.com/lobehub/lobehub/go/pkg/oidc/business"
	"github.com/lobehub/lobehub/go/pkg/oidc/internal/website"
	"github.com/lobehub/lobehub/go/pkg/oidc/keys"
	"github.com/lobehub/lobehub/go/pkg/oidc/provider"
)

// Config is read from the environment.
type Config struct {
	// Addr is where the internal port listens. Only LobeHub's own services may
	// reach it.
	Addr string
	// PublicAddr is where the service's own domain is answered. Empty when it
	// has none.
	PublicAddr string
	// MetricsAddr is where Prometheus reads /metrics, without a credential. Empty
	// for none.
	MetricsAddr string
	Credentials caller.Credentials
	DatabaseURL string
	// HostURL and HostToken reach HostService in the main service.
	HostURL   string
	HostToken string
	// KeepAlive is how long a connection may wait for its next request.
	KeepAlive time.Duration
	Provider  provider.Config
	// Website checks who has signed in there. Its secret can be empty, and then
	// nobody can ask that.
	Website website.Cookie
}

// ConfigFromEnv reads the configuration through getenv, usually os.Getenv. An
// error names the variable and never repeats its value.
func ConfigFromEnv(getenv func(string) string) (Config, error) {
	var problems []error
	first := func(values ...string) string {
		for _, it := range values {
			if it != "" {
				return it
			}
		}
		return ""
	}
	need := func(name string) string {
		value := getenv(name)
		if strings.TrimSpace(value) == "" {
			problems = append(problems, fmt.Errorf("set %s", name))
		}
		return value
	}
	address := func(name, value string) *url.URL {
		if value == "" {
			return nil
		}
		parsed, err := url.Parse(value)
		if err != nil || parsed.Host == "" || parsed.Scheme != "http" && parsed.Scheme != "https" {
			problems = append(problems, fmt.Errorf("%s is not an http address", name))
			return nil
		}
		return parsed
	}
	on := func(name string) bool { return getenv(name) == "1" }

	c := Config{
		Addr:        first(getenv("OIDC_INTERNAL_ADDR"), "127.0.0.1:3311"),
		PublicAddr:  getenv("OIDC_PUBLIC_ADDR"),
		MetricsAddr: getenv("OIDC_METRICS_ADDR"),
		DatabaseURL: first(getenv("OIDC_DATABASE_URL"), getenv("DATABASE_URL")),
		HostURL:     need("OIDC_HOST_URL"),
		HostToken:   strings.TrimSpace(need("OIDC_HOST_TOKEN")),
		KeepAlive:   defaultTimeouts.idle,
	}
	if value := getenv("KEEP_ALIVE_TIMEOUT"); value != "" {
		ms, err := strconv.ParseInt(value, 10, 32)
		if err != nil || ms <= 0 {
			problems = append(problems, errors.New("KEEP_ALIVE_TIMEOUT is not a number of milliseconds"))
		}
		c.KeepAlive = time.Duration(ms) * time.Millisecond
	}
	address("OIDC_HOST_URL", c.HostURL)
	if c.DatabaseURL == "" {
		problems = append(problems, errors.New("set OIDC_DATABASE_URL or DATABASE_URL"))
	}
	var err error
	if c.Credentials, err = caller.ParseCredentials(getenv("OIDC_SERVICE_TOKENS")); err != nil {
		problems = append(problems, fmt.Errorf("OIDC_SERVICE_TOKENS: %w", err))
	}

	secret, fallback := need("KEY_VAULTS_SECRET"), getenv("KEY_VAULTS_FALLBACK_SECRET")
	c.Provider = provider.Config{
		Deployment: business.Deployment{
			AppURL:    address("APP_URL", need("APP_URL")),
			PublicURL: address("OIDC_PUBLIC_URL", getenv("OIDC_PUBLIC_URL")),
		},
		MarketURL: address("MARKET_BASE_URL", first(getenv("MARKET_BASE_URL"), "https://market.lobehub.com")),
		Cookies:   keys.Keygrip{secret},
		Flags: provider.Flags{
			APIScopes:            on("OIDC_ENABLE_API_SCOPES"),
			ClientCredentials:    on("OIDC_ENABLE_CLIENT_CREDENTIALS") && on("OIDC_ENABLE_API_SCOPES"),
			Registration:         on("OIDC_ENABLE_DYNAMIC_REGISTRATION"),
			RegistrationApproval: on("OIDC_DYNAMIC_REGISTRATION_REQUIRE_APPROVAL"),
		},
	}
	c.Website = website.Cookie{
		Secret: getenv("AUTH_SECRET"),
		Prefix: getenv("AUTH_COOKIE_PREFIX"),
		Secure: strings.HasPrefix(getenv("APP_URL"), "https://"),
	}
	if strings.TrimSpace(fallback) != "" {
		c.Provider.Cookies = append(c.Provider.Cookies, fallback)
	}
	if (c.PublicAddr == "") != (getenv("OIDC_PUBLIC_URL") == "") {
		problems = append(problems, errors.New("set both of OIDC_PUBLIC_ADDR and OIDC_PUBLIC_URL, or none"))
	}
	if secret != "" {
		if c.Provider.Vault, err = keys.NewVault(secret, fallback); err != nil {
			problems = append(problems, fmt.Errorf("KEY_VAULTS_SECRET: %w", err))
		}
	}
	if set := need("JWKS_KEY"); set != "" {
		if c.Provider.Deployment.Keys, err = keys.Parse(set); err != nil {
			problems = append(problems, fmt.Errorf("JWKS_KEY: %w", err))
		}
	}
	return c, errors.Join(problems...)
}
