package server

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/lobehub/lobehub/go/pkg/shutdown"
)

func TestConfigFromEnv(t *testing.T) {
	valid := map[string]string{
		"API_HOST_TOKEN": token, "API_HOST_URL": "http://lobehub:3313", "DATABASE_URL": "postgres://db",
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
	if err != nil || config.Addr != "127.0.0.1:3314" || config.DatabaseURL != "postgres://db" || config.KeepAlive != 2*time.Minute {
		t.Errorf("got %+v, %v", config, err)
	}
	config, err = read(map[string]string{"API_DATABASE_URL": "postgres://own", "KEEP_ALIVE_TIMEOUT": "5000"})
	if err != nil || config.DatabaseURL != "postgres://own" || config.KeepAlive != 5*time.Second {
		t.Errorf("got %+v, %v", config, err)
	}
	for name, value := range map[string]string{
		"API_HOST_TOKEN": "", "API_HOST_URL": "secret", "DATABASE_URL": "", "KEEP_ALIVE_TIMEOUT": "secret",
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
	health := untilTold(stop, unused(t))
	status := func(path string) int {
		w := httptest.NewRecorder()
		health.ServeHTTP(w, httptest.NewRequestWithContext(t.Context(), http.MethodGet, path, nil))
		return w.Code
	}
	// There is no database.
	if got := status("/readyz"); got != http.StatusServiceUnavailable {
		t.Errorf("got %d", got)
	}
	tell()
	<-stop.Told().Done()
	if got := status("/healthz"); got != http.StatusOK {
		t.Errorf("got %d", got)
	}
}
