package server

import (
	"context"
	"net/http"
	"time"

	"connectrpc.com/connect"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/collectors"
	"github.com/prometheus/client_golang/prometheus/promhttp"
)

const namespace = "lobehub_api"

// Metrics count what the service does, for Prometheus. As an interceptor it
// only sees methods that exist, so a client cannot make up a label.
type Metrics struct {
	registry *prometheus.Registry
	calls    *prometheus.HistogramVec
}

func newMetrics(pool *pgxpool.Pool) *Metrics {
	m := &Metrics{
		registry: prometheus.NewRegistry(),
		calls: prometheus.NewHistogramVec(prometheus.HistogramOpts{
			Namespace: namespace, Name: "rpc_duration_seconds",
			Help:    "How long calls took, by method, protocol and code.",
			Buckets: []float64{.005, .01, .025, .05, .1, .25, .5, 1, 2.5, 5, 10, 30, 60},
		}, []string{"method", "protocol", "code"}),
	}
	gauge := func(name, help string, value func(*pgxpool.Stat) int32) prometheus.Collector {
		return prometheus.NewGaugeFunc(prometheus.GaugeOpts{Namespace: namespace, Name: name, Help: help},
			func() float64 { return float64(value(pool.Stat())) })
	}
	m.registry.MustRegister(
		collectors.NewGoCollector(), collectors.NewProcessCollector(collectors.ProcessCollectorOpts{}), m.calls,
		gauge("db_connections_max", "Connections that the pool may open.", (*pgxpool.Stat).MaxConns),
		gauge("db_connections_open", "Connections that are open or being opened.", (*pgxpool.Stat).TotalConns),
		gauge("db_connections_in_use", "Connections that a request is using.", (*pgxpool.Stat).AcquiredConns),
		prometheus.NewCounterFunc(prometheus.CounterOpts{
			Namespace: namespace, Name: "db_acquire_wait_seconds_total", Help: "How long requests have waited for a connection.",
		}, func() float64 { return pool.Stat().EmptyAcquireWaitTime().Seconds() }),
	)
	return m
}

func (m *Metrics) handler() http.Handler {
	return promhttp.HandlerFor(m.registry, promhttp.HandlerOpts{})
}

func (m *Metrics) observe(started time.Time, spec connect.Spec, peer connect.Peer, err error) {
	code := "ok"
	if err != nil {
		code = connect.CodeOf(err).String()
	}
	m.calls.WithLabelValues(spec.Procedure[1:], peer.Protocol, code).Observe(time.Since(started).Seconds())
}

func (m *Metrics) WrapUnary(next connect.UnaryFunc) connect.UnaryFunc {
	return func(ctx context.Context, r connect.AnyRequest) (connect.AnyResponse, error) {
		started := time.Now()
		answer, err := next(ctx, r)
		m.observe(started, r.Spec(), r.Peer(), err)
		return answer, err
	}
}

func (m *Metrics) WrapStreamingClient(next connect.StreamingClientFunc) connect.StreamingClientFunc {
	return next
}

func (m *Metrics) WrapStreamingHandler(next connect.StreamingHandlerFunc) connect.StreamingHandlerFunc {
	return func(ctx context.Context, conn connect.StreamingHandlerConn) error {
		started := time.Now()
		err := next(ctx, conn)
		m.observe(started, conn.Spec(), conn.Peer(), err)
		return err
	}
}
