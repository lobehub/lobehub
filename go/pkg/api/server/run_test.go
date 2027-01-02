package server

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/lobehub/lobehub/go/pkg/api/identity"
	"github.com/lobehub/lobehub/go/pkg/shutdown"
)

func TestConfigFromEnv(t *testing.T) {
	valid := map[string]string{
		"OIDC_SERVICE_TOKEN": "token", "OIDC_SERVICE_URL": "http://oidc:3311/", "DATABASE_URL": "postgres://db",
		"APP_URL": "https://lobehub.test", "AUTH_SECRET": "of the website",
	}
	read := func(change map[string]string) (Config, error) {
		return ConfigFromEnv(func(name string) string {
			if value, changed := change[name]; changed {
				return value
			}
			return valid[name]
		})
	}
	config, err := read(nil)
	if err != nil || config.Addr != "127.0.0.1:3314" || config.DatabaseURL != "postgres://db" || config.OIDCURL != "http://oidc:3311" || config.KeepAlive != 2*time.Minute {
		t.Errorf("got %+v, %v", config, err)
	}
	if want := (identity.Website{Secret: "of the website", Secure: true}); config.Website != want {
		t.Errorf("got %+v", config.Website)
	}
	config, err = read(map[string]string{"APP_URL": "http://localhost:3010", "AUTH_COOKIE_PREFIX": "cloud"})
	if want := (identity.Website{Secret: "of the website", Prefix: "cloud"}); err != nil || config.Website != want {
		t.Errorf("got %+v, %v", config.Website, err)
	}
	config, err = read(map[string]string{"API_DATABASE_URL": "postgres://own", "KEEP_ALIVE_TIMEOUT": "5000"})
	if err != nil || config.DatabaseURL != "postgres://own" || config.KeepAlive != 5*time.Second {
		t.Errorf("got %+v, %v", config, err)
	}
	if config.Redis != nil {
		t.Errorf("got %+v", config.Redis)
	}
	for _, name := range []string{"CONFIG_REDIS_URL", "INTERNAL_REDIS_URL"} {
		config, err = read(map[string]string{name: "rediss://:password@redis.test:6380"})
		if err != nil || config.Redis == nil || config.Redis.Addr != "redis.test:6380" || config.Redis.Password != "password" || config.Redis.TLSConfig == nil {
			t.Errorf("%s: got %+v, %v", name, config.Redis, err)
		}
	}
	for name, value := range map[string]string{
		"CONFIG_REDIS_URL": "secret", "APP_URL": "", "AUTH_SECRET": "", "DATABASE_URL": "", "OIDC_SERVICE_TOKEN": "", "OIDC_SERVICE_URL": "secret", "KEEP_ALIVE_TIMEOUT": "secret",
	} {
		if _, err := read(map[string]string{name: value}); err == nil || !strings.Contains(err.Error(), name) || strings.Contains(err.Error(), "secret") {
			t.Errorf("%s=%s: got %v", name, value, err)
		}
	}
}

func TestReadyUntilTold(t *testing.T) {
	ctx, tell := context.WithCancel(t.Context())
	defer tell()
	stop := shutdown.New(ctx, shutdown.Plan{Notice: time.Minute})
	var missing error
	health := untilTold(stop, map[string]check{"something": func(context.Context) error { return missing }})
	status := func(path string) int {
		w := httptest.NewRecorder()
		health.ServeHTTP(w, httptest.NewRequestWithContext(t.Context(), http.MethodGet, path, nil))
		return w.Code
	}
	if got := status("/readyz"); got != http.StatusOK {
		t.Errorf("got %d", got)
	}
	missing = errors.New("it is down")
	if got := status("/readyz"); got != http.StatusServiceUnavailable {
		t.Errorf("got %d", got)
	}
	missing = nil
	tell()
	<-stop.Told().Done()
	if got := status("/readyz"); got != http.StatusServiceUnavailable {
		t.Errorf("got %d", got)
	}
	if got := status("/healthz"); got != http.StatusOK {
		t.Errorf("got %d", got)
	}
}
