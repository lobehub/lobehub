package watchdog

import (
	"context"
	"fmt"
	"maps"
	"net/http"
	"slices"
	"strings"
	"time"
)

// Handler serves probes. A check that has not succeeded for a
// while makes the replica unready, which is the alert for the watchdog itself.
func (w *Watchdog) Handler() http.Handler {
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

// metrics are for the port of their own that they get. This one has none.
func (w *Watchdog) metrics() string {
	w.mu.Lock()
	defer w.mu.Unlock()
	var b strings.Builder
	write := func(kind string, values map[string]float64) {
		for _, name := range slices.Sorted(maps.Keys(values)) {
			fmt.Fprintf(&b, "# TYPE agent_runtime_watchdog_%s %s\nagent_runtime_watchdog_%s %g\n", name, kind, name, values[name])
		}
	}
	write("gauge", w.gauges)
	write("counter", w.counters)
	b.WriteString("# TYPE agent_runtime_watchdog_alerts gauge\n")
	for _, c := range w.checks {
		fmt.Fprintf(&b, "agent_runtime_watchdog_alerts{check=%q} %d\n", c.Name, len(c.active))
	}
	return b.String()
}
