package metrics_test

import (
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/lobehub/lobehub/go/pkg/oidc/internal/metrics"
)

// After a panic the client sees a broken connection, so it is no success. A hint
// is not the answer yet.
func TestStatusCodes(t *testing.T) {
	// It never connects.
	pool, err := pgxpool.New(t.Context(), "postgres://unused")
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	m := metrics.New(pool)
	s := httptest.NewUnstartedServer(m.Watch("public", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/hint" {
			w.WriteHeader(http.StatusEarlyHints)
			_, _ = w.Write([]byte("all"))
			return
		}
		if r.URL.Path == "/late" {
			_, _ = w.Write([]byte("some"))
		}
		panic("a bug")
	})))
	s.Config.ErrorLog = log.New(io.Discard, "", 0)
	s.Start()
	defer s.Close()
	for _, path := range []string{"/", "/late", "/hint"} {
		if answer, err := http.Get(s.URL + path); err == nil {
			_, _ = io.Copy(io.Discard, answer.Body)
			_ = answer.Body.Close()
		}
	}

	w := httptest.NewRecorder()
	m.Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/metrics", nil))
	for _, want := range []string{
		`lobehub_oidc_http_request_duration_seconds_count{code="500",port="public",route="other"} 2`,
		`lobehub_oidc_http_request_duration_seconds_count{code="200",port="public",route="other"} 1`,
		`lobehub_oidc_http_requests_in_flight{port="public"} 0`,
	} {
		if !strings.Contains(w.Body.String(), want+"\n") {
			t.Errorf("no %s", want)
		}
	}
}
