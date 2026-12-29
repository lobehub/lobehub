// Package metrics counts what the service does, for Prometheus.
package metrics

import (
	"context"
	"net/http"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/collectors"
	"github.com/prometheus/client_golang/prometheus/promhttp"

	"github.com/lobehub/lobehub/go/business"
)

const namespace = "lobehub_oidc"

// Metrics are those of one service. No label has a value that a client can make
// up, because every value is kept in memory.
type Metrics struct {
	registry *prometheus.Registry
	requests *prometheus.HistogramVec
	inFlight *prometheus.GaugeVec
	usage    *prometheus.CounterVec
}

func New(pool *pgxpool.Pool) *Metrics {
	m := &Metrics{
		registry: prometheus.NewRegistry(),
		requests: prometheus.NewHistogramVec(prometheus.HistogramOpts{
			Namespace: namespace, Name: "http_request_duration_seconds",
			Help:    "How long requests took, by port, route and status code.",
			Buckets: []float64{.0025, .005, .01, .025, .05, .1, .25, .5, 1, 2.5, 5, 10, 30},
		}, []string{"port", "route", "code"}),
		inFlight: prometheus.NewGaugeVec(prometheus.GaugeOpts{
			Namespace: namespace, Name: "http_requests_in_flight",
			Help: "Requests that are being answered.",
		}, []string{"port"}),
		usage: prometheus.NewCounterVec(prometheus.CounterOpts{
			Namespace: namespace, Name: "tokens_total",
			Help: "Logins, renewals and internal tokens that were issued, and tokens that the main service has accepted (token-check).",
		}, []string{"kind", "type"}),
	}
	m.registry.MustRegister(
		collectors.NewGoCollector(), collectors.NewProcessCollector(collectors.ProcessCollectorOpts{}),
		m.requests, m.inFlight, m.usage,
	)
	for _, it := range []struct {
		name, help string
		counter    bool
		value      func(*pgxpool.Stat) float64
	}{
		{"db_connections_max", "Connections that the pool may open.", false, func(s *pgxpool.Stat) float64 { return float64(s.MaxConns()) }},
		{"db_connections_open", "Connections that are open or being opened.", false, func(s *pgxpool.Stat) float64 { return float64(s.TotalConns()) }},
		{"db_connections_in_use", "Connections that a request is using.", false, func(s *pgxpool.Stat) float64 { return float64(s.AcquiredConns()) }},
		{"db_acquire_waits_total", "Times that a request had to wait for a connection.", true, func(s *pgxpool.Stat) float64 { return float64(s.EmptyAcquireCount()) }},
		{"db_acquire_wait_seconds_total", "How long requests have waited for a connection.", true, func(s *pgxpool.Stat) float64 { return s.EmptyAcquireWaitTime().Seconds() }},
		{"db_acquires_canceled_total", "Requests that gave up waiting for a connection.", true, func(s *pgxpool.Stat) float64 { return float64(s.CanceledAcquireCount()) }},
	} {
		read := func() float64 { return it.value(pool.Stat()) }
		if it.counter {
			m.registry.MustRegister(prometheus.NewCounterFunc(prometheus.CounterOpts{Namespace: namespace, Name: it.name, Help: it.help}, read))
		} else {
			m.registry.MustRegister(prometheus.NewGaugeFunc(prometheus.GaugeOpts{Namespace: namespace, Name: it.name, Help: it.help}, read))
		}
	}
	return m
}

// Registerer is for what another package counts.
func (m *Metrics) Registerer() prometheus.Registerer { return m.registry }

// Handler answers the scrape.
func (m *Metrics) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.Handle("GET /metrics", promhttp.HandlerFor(m.registry, promhttp.HandlerOpts{}))
	return mux
}

// Usage counts before it calls next, the slot of the deployment. The client is
// left out: anyone may register one.
func (m *Metrics) Usage(next func(context.Context, business.Usage)) func(context.Context, business.Usage) {
	return func(ctx context.Context, it business.Usage) {
		m.usage.WithLabelValues(it.Kind, it.TokenType).Add(float64(max(it.Count, 1)))
		next(ctx, it)
	}
}

type routeKey struct{}

// Route names the route of a request that Watch is measuring. The last name
// counts, so a handler that knows more can be more exact.
func Route(ctx context.Context, name string) {
	if route, ok := ctx.Value(routeKey{}).(*string); ok {
		*route = name
	}
}

// Watch measures the requests of a port. Those without a route are "other".
func (m *Metrics) Watch(port string, next http.Handler) http.Handler {
	inFlight := m.inFlight.WithLabelValues(port)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		started, route, answer := time.Now(), "other", &recorder{ResponseWriter: w, code: http.StatusOK}
		returned := false
		inFlight.Inc()
		defer func() {
			inFlight.Dec()
			if !returned {
				// A panic: the server closes the connection, whatever was written.
				answer.code = http.StatusInternalServerError
			}
			m.requests.WithLabelValues(port, route, strconv.Itoa(answer.code)).Observe(time.Since(started).Seconds())
		}()
		next.ServeHTTP(answer, r.WithContext(context.WithValue(r.Context(), routeKey{}, &route)))
		returned = true
	})
}

// Named names requests by the pattern of the mux that answers them.
func Named(mux *http.ServeMux) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if _, pattern := mux.Handler(r); pattern != "" && pattern != "/" {
			Route(r.Context(), pattern)
		}
		mux.ServeHTTP(w, r)
	})
}

// recorder remembers the status code.
type recorder struct {
	http.ResponseWriter
	code    int
	written bool
}

func (r *recorder) WriteHeader(code int) {
	// 1xx is followed by the real answer.
	if !r.written && code >= http.StatusOK {
		r.code, r.written = code, true
	}
	r.ResponseWriter.WriteHeader(code)
}

func (r *recorder) Write(data []byte) (int, error) {
	r.written = true
	return r.ResponseWriter.Write(data)
}

// Unwrap is for http.ResponseController.
func (r *recorder) Unwrap() http.ResponseWriter { return r.ResponseWriter }
