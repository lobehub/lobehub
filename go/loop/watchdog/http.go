package watchdog

import (
	"context"
	"crypto/subtle"
	"net/http"
	"time"

	"github.com/prometheus/client_golang/prometheus"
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
			w.Metrics.Handler().ServeHTTP(out, r)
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

// Describe says nothing: which numbers there are depends on the checks.
func (w *Watchdog) Describe(chan<- *prometheus.Desc) {}

// Collect gives the numbers of the checks to the registry.
func (w *Watchdog) Collect(out chan<- prometheus.Metric) {
	w.mu.Lock()
	defer w.mu.Unlock()
	write := func(kind prometheus.ValueType, values map[string]float64) {
		for name, value := range values {
			out <- prometheus.MustNewConstMetric(prometheus.NewDesc("loop_watchdog_"+name, helps[name], nil, nil), kind, value)
		}
	}
	write(prometheus.GaugeValue, w.gauges)
	write(prometheus.CounterValue, w.counters)
	alerts := prometheus.NewDesc("loop_watchdog_alerts", "Conditions that need a person, by check. The log says more.", []string{"check"}, nil)
	fresh := prometheus.NewDesc("loop_watchdog_check_age_seconds", "Time since a check last succeeded.", []string{"check"}, nil)
	for _, c := range w.checks {
		out <- prometheus.MustNewConstMetric(alerts, prometheus.GaugeValue, float64(len(c.active)), c.Name)
		out <- prometheus.MustNewConstMetric(fresh, prometheus.GaugeValue, time.Since(c.healthy).Seconds(), c.Name)
	}
}

var helps = map[string]string{
	"workers_ready":                     "Workers that accept turns.",
	"workers_draining":                  "Workers that leave.",
	"workers_lost":                      "Workers that stopped reporting.",
	"slots_free":                        "Turns that the ready workers could take on now.",
	"queued_turns":                      "Turns that are due and that no worker has.",
	"queued_oldest_seconds":             "How long the first of them waits.",
	"unclaimed_turns":                   "Turns that are due for more than 30 seconds.",
	"oldest_wait_seconds":               "How long the first of those waits.",
	"unfinished_turns":                  "Turns that have an execution state: running, queued, waiting for something, or ended and not confirmed yet.",
	"unconfirmed_turns":                 "Turns with an event that LobeHub Server has not confirmed. An end is settled and shown when it is.",
	"undelivered_turns":                 "Those of them whose event failed at least 8 times, at the host or at the gateway.",
	"unstarted_turns_running":           "Turns that are recorded and never started.",
	"unstarted_turns_waiting_for_human": "Waiting turns without an execution state.",
	"traces_waiting":                    "Finished turns whose trace is not written yet.",
	"traces_overdue":                    "Those of them that wait for more than 5 minutes.",
	"receipts_waiting":                  "Late results of devices that LobeHub has not taken yet.",
	"receipts_undelivered":              "Those of them that were refused at least 8 times.",
	"redis_used_bytes":                  "Memory that Redis uses. Missing when Redis does not tell.",
	"redis_limit_bytes":                 "Memory that Redis may use. Missing when it has no limit, such as a serverless service. One that evicts nothing refuses every write once it is full.",
	"requeued_turns_total":              "Turns that nobody would have worked on and that were put back into the queue.",
	"abandoned_turns_total":             "Turns that were ended because they kept losing their worker.",
	"orphaned_turns_total":              "Waiting turns that were ended because their operation was over.",
	"lost_turns_total":                  "Turns that were ended because their execution state was gone.",
	"traces_requeued_total":             "Traces that nobody would have finished and that were taken up again.",
	"check_errors_total":                "Checks that failed.",
}
