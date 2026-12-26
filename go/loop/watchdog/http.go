package watchdog

import (
	"context"
	"crypto/subtle"
	"fmt"
	"maps"
	"net/http"
	"slices"
	"strings"
	"time"
)

// Handler serves probes and metrics. A check that has not succeeded for a
// while makes the replica unready, which is the alert for the watchdog itself.
func (w *Watchdog) Handler(metricsToken string) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(out http.ResponseWriter, _ *http.Request) { out.WriteHeader(http.StatusOK) })
	mux.HandleFunc("GET /readyz", func(out http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()
		if w.Ledger.Ping(ctx) != nil || len(w.stale()) > 0 {
			http.Error(out, "not ready", http.StatusServiceUnavailable)
			return
		}
		out.WriteHeader(http.StatusOK)
	})
	if metricsToken != "" {
		mux.HandleFunc("GET /internal/v1/metrics", func(out http.ResponseWriter, r *http.Request) {
			if subtle.ConstantTimeCompare([]byte("Bearer "+metricsToken), []byte(r.Header.Get("Authorization"))) != 1 {
				http.Error(out, "unauthenticated", http.StatusUnauthorized)
				return
			}
			out.Header().Set("Content-Type", "text/plain; version=0.0.4")
			_, _ = out.Write([]byte(w.metrics()))
		})
	}
	return mux
}

func (w *Watchdog) stale() (names []string) {
	w.mu.Lock()
	defer w.mu.Unlock()
	for _, c := range w.checks {
		if time.Since(c.healthy) > max(time.Minute, 3*c.Every) {
			names = append(names, c.Name)
		}
	}
	return names
}

func (w *Watchdog) metrics() string {
	w.mu.Lock()
	defer w.mu.Unlock()
	var b strings.Builder
	write := func(kind string, values map[string]float64) {
		for _, name := range slices.Sorted(maps.Keys(values)) {
			fmt.Fprintf(&b, "# TYPE loop_watchdog_%s %s\nloop_watchdog_%s %g\n", name, kind, name, values[name])
		}
	}
	write("gauge", w.gauges)
	write("counter", w.counters)
	b.WriteString("# TYPE loop_watchdog_alerts gauge\n")
	for _, c := range w.checks {
		fmt.Fprintf(&b, "loop_watchdog_alerts{check=%q} %d\n", c.Name, len(c.active))
	}
	return b.String()
}
