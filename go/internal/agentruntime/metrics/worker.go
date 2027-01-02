package metrics

import (
	"context"
	"errors"
	"net"
	"time"

	"connectrpc.com/connect"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/redis/go-redis/v9"
)

// Metrics are those of a worker or a watchdog. A nil *Metrics counts nothing.
type Metrics struct {
	runs *runs

	waits                                    *prometheus.HistogramVec
	starts, renewals, breaks, events, traces *prometheus.CounterVec
	lease                                    prometheus.Histogram
	redis, database, calls, stored, checks   *prometheus.HistogramVec
	comparisons                              *prometheus.CounterVec
	gaps, moves                              prometheus.Counter
}

var (
	quick = []float64{.0005, .001, .0025, .005, .01, .025, .05, .1, .25, .5, 1, 2.5, 5}
	slow  = []float64{.005, .01, .025, .05, .1, .25, .5, 1, 2.5, 5, 10, 30, 60, 300, 1800}
	waits = []float64{.01, .05, .1, .25, .5, 1, 2, 5, 10, 30, 60, 120, 300, 900}
)

// New registers what a worker counts.
func New(to prometheus.Registerer) *Metrics { return build(to, to, "agent_runtime_worker_") }

// NewWatchdog registers the part that a watchdog has too: it ends runs that
// lost their workers, and uses the same stores.
func NewWatchdog(to prometheus.Registerer) *Metrics {
	return build(to, prometheus.NewRegistry(), "agent_runtime_watchdog_")
}

func build(to, worker prometheus.Registerer, prefix string) *Metrics {
	counter := func(to prometheus.Registerer, name, help string, labels ...string) *prometheus.CounterVec {
		c := prometheus.NewCounterVec(prometheus.CounterOpts{Name: prefix + name, Help: help}, labels)
		to.MustRegister(c)
		return c
	}
	histogram := func(to prometheus.Registerer, name, help string, buckets []float64, labels ...string) *prometheus.HistogramVec {
		h := prometheus.NewHistogramVec(prometheus.HistogramOpts{Name: prefix + name, Help: help, Buckets: buckets}, labels)
		to.MustRegister(h)
		return h
	}
	m := &Metrics{
		runs:     newRuns(to),
		waits:    histogram(worker, "turn_wait_seconds", "How long a turn was due before a worker had it. Reason is start, wake (it waited for something), takeover (its worker was lost) or handover.", waits, "reason"),
		starts:   counter(worker, "starts_total", "Requests to start a turn: accepted, duplicate, full, refused or failed.", "outcome"),
		renewals: counter(worker, "lease_renewals_total", "Attempts to keep a turn: ok, error or lost.", "outcome"),
		breaks:   counter(worker, "break_offs_total", "Turns that this process stopped working on before a stop: lost (another worker has it), error, panic, shutdown or unreadable (its state is out of reach for now).", "cause"),
		events:   counter(worker, "events_total", "Deliveries of events to LobeHub Server: delivered, retried, refused (never sent again) or dropped (too old to matter).", "kind", "outcome"),
		traces:   counter(worker, "traces_total", "Work on traces: upload to the bucket of running turns, final to the lasting one.", "work", "outcome"),
		redis:    histogram(to, "redis_seconds", "Commands and pipelines sent to Redis.", quick, "outcome"),
		database: histogram(to, "database_seconds", "Statements sent to PostgreSQL.", quick, "outcome"),
		calls:    histogram(worker, "host_rpc_seconds", "Calls to LobeHub Server, by method and code of ConnectRPC. A tool call lasts as long as its tool, and a relayed model call as long as its answer.", slow, "method", "code"),
		checks:   histogram(worker, "source_check_seconds", "How long a turn waited to know what of its context it may still read. Question is revoked, held or deleted. By is host (LobeHub Server), engine (this process, from the database) or both (the engine left some of it to the host).", quick, "question", "by"),
		stored:   histogram(worker, "trace_seconds", "How long successful work on a trace took.", slow, "work"),
	}
	m.comparisons = counter(worker, "source_comparisons_total", "Answers of LobeHub Server about sources that the engine compared with its own: same, settled (they only differed for a moment), different, unanswered (one of both did not answer), nothing (the engine has no rule for any of them) or skipped (too many at once).", "question", "outcome")
	m.lease = prometheus.NewHistogram(prometheus.HistogramOpts{
		Name: "agent_runtime_worker_lease_interval_seconds", Help: "Time between two renewals of a lease that succeeded. It runs out after 20 seconds.",
		Buckets: []float64{1, 4, 5, 5.5, 6, 8, 10, 15, 20},
	})
	m.gaps = prometheus.NewCounter(prometheus.CounterOpts{
		Name: "agent_runtime_worker_trace_gaps_total", Help: "Saves whose part of the trace was left out because Redis had no room for it.",
	})
	m.moves = prometheus.NewCounter(prometheus.CounterOpts{
		Name: "agent_runtime_worker_turns_moved_total", Help: "Turns that had to leave because this process took too much memory.",
	})
	worker.MustRegister(m.lease, m.gaps, m.moves)
	// Rates and alerts need the zero before the first one.
	for _, outcome := range []string{"ok", "error", "lost"} {
		m.renewals.WithLabelValues(outcome)
	}
	for _, cause := range []string{"lost", "error", "panic", "shutdown", "unreadable"} {
		m.breaks.WithLabelValues(cause)
	}
	for _, outcome := range []string{"accepted", "duplicate", "full", "refused", "failed"} {
		m.starts.WithLabelValues(outcome)
	}
	for _, work := range []string{"upload", "final", "clean"} {
		for _, outcome := range []string{"ok", "error"} {
			m.traces.WithLabelValues(work, outcome)
		}
	}
	for _, question := range []string{"revoked", "held", "deleted"} {
		for _, outcome := range []string{"same", "settled", "different", "unanswered", "nothing", "skipped"} {
			m.comparisons.WithLabelValues(question, outcome)
		}
	}
	for _, outcome := range []string{"ok", "error"} {
		m.redis.WithLabelValues(outcome)
		m.database.WithLabelValues(outcome)
	}
	return m
}

func (m *Metrics) Claimed(reason string, waited time.Duration) {
	if m != nil {
		m.waits.WithLabelValues(reason).Observe(max(0, waited.Seconds()))
	}
}

func (m *Metrics) Started(outcome string) {
	if m != nil {
		m.starts.WithLabelValues(outcome).Inc()
	}
}

// Renewed counts an attempt to keep a turn. Since is the time from the last
// success, or zero.
func (m *Metrics) Renewed(outcome string, since time.Duration) {
	if m == nil {
		return
	}
	m.renewals.WithLabelValues(outcome).Inc()
	if outcome == "ok" && since > 0 {
		m.lease.Observe(since.Seconds())
	}
}

func (m *Metrics) BrokeOff(cause string) {
	if m != nil {
		m.breaks.WithLabelValues(cause).Inc()
	}
}

func (m *Metrics) Event(kind, outcome string) {
	if m != nil {
		m.events.WithLabelValues(kind, outcome).Inc()
	}
}

// Moved counts a turn that leaves to free memory.
func (m *Metrics) Moved() {
	if m != nil {
		m.moves.Inc()
	}
}

func (m *Metrics) TraceGap() {
	if m != nil {
		m.gaps.Inc()
	}
}

// Trace counts work on a trace. It has the form that trace.Config wants.
func (m *Metrics) Trace(work string, took time.Duration, err error) {
	if m == nil {
		return
	}
	if err != nil {
		m.traces.WithLabelValues(work, "error").Inc()
		return
	}
	m.traces.WithLabelValues(work, "ok").Inc()
	m.stored.WithLabelValues(work).Observe(took.Seconds())
}

// Checked counts how long a turn waited for an answer about its sources.
func (m *Metrics) Checked(question, by string, took time.Duration) {
	if m != nil {
		m.checks.WithLabelValues(question, by).Observe(took.Seconds())
	}
}

// Compared counts an answer of LobeHub Server that the engine gave as well.
func (m *Metrics) Compared(question, outcome string) {
	if m != nil {
		m.comparisons.WithLabelValues(question, outcome).Inc()
	}
}

func result(failed bool) string {
	if failed {
		return "error"
	}
	return "ok"
}

// Redis returns the hook that times commands. A missing value is no error, and
// neither is a script that Redis has to be sent first.
func (m *Metrics) Redis() redis.Hook { return redisHook{m} }

type redisHook struct{ *Metrics }

func (h redisHook) DialHook(next redis.DialHook) redis.DialHook {
	return func(ctx context.Context, network, addr string) (net.Conn, error) {
		started := time.Now()
		conn, err := next(ctx, network, addr)
		if err != nil {
			h.done(ctx, started, err)
		}
		return conn, err
	}
}

func (h redisHook) ProcessHook(next redis.ProcessHook) redis.ProcessHook {
	return func(ctx context.Context, cmd redis.Cmder) error {
		started := time.Now()
		err := next(ctx, cmd)
		h.done(ctx, started, err)
		return err
	}
}

func (h redisHook) ProcessPipelineHook(next redis.ProcessPipelineHook) redis.ProcessPipelineHook {
	return func(ctx context.Context, cmds []redis.Cmder) error {
		started := time.Now()
		err := next(ctx, cmds)
		h.done(ctx, started, err)
		return err
	}
}

func (h redisHook) done(ctx context.Context, started time.Time, err error) {
	failed := err != nil && !errors.Is(err, redis.Nil) && !redis.HasErrorPrefix(err, "NOSCRIPT") && !errors.Is(ctx.Err(), context.Canceled)
	h.redis.WithLabelValues(result(failed)).Observe(time.Since(started).Seconds())
}

// Database returns the tracer that times statements. An error that PostgreSQL
// reports about the data is an answer. Only those about the server count: it is
// away, too busy, or not what the code expects.
func (m *Metrics) Database() pgx.QueryTracer { return databaseTracer{m} }

type databaseTracer struct{ *Metrics }

type queryStart struct{}

func (databaseTracer) TraceQueryStart(ctx context.Context, _ *pgx.Conn, _ pgx.TraceQueryStartData) context.Context {
	return context.WithValue(ctx, queryStart{}, time.Now())
}

func (t databaseTracer) TraceQueryEnd(ctx context.Context, _ *pgx.Conn, end pgx.TraceQueryEndData) {
	if started, ok := ctx.Value(queryStart{}).(time.Time); ok {
		t.database.WithLabelValues(result(serverFailed(ctx, end.Err))).Observe(time.Since(started).Seconds())
	}
}

func (databaseTracer) TraceConnectStart(ctx context.Context, _ pgx.TraceConnectStartData) context.Context {
	return context.WithValue(ctx, queryStart{}, time.Now())
}

func (t databaseTracer) TraceConnectEnd(ctx context.Context, end pgx.TraceConnectEndData) {
	started, ok := ctx.Value(queryStart{}).(time.Time)
	if ok && end.Err != nil && !errors.Is(ctx.Err(), context.Canceled) {
		t.database.WithLabelValues("error").Observe(time.Since(started).Seconds())
	}
}

func serverFailed(ctx context.Context, err error) bool {
	if err == nil || errors.Is(err, pgx.ErrNoRows) || errors.Is(ctx.Err(), context.Canceled) {
		return false
	}
	var reported *pgconn.PgError
	if errors.As(err, &reported) && len(reported.Code) == 5 {
		// 22 bad data, 23 a constraint, 40 a conflict that is tried again.
		class := reported.Code[:2]
		return class != "22" && class != "23" && class != "40"
	}
	return true
}

// Called times a call to LobeHub Server.
func (m *Metrics) Called(method string, took time.Duration, err error) {
	if m == nil {
		return
	}
	code := "ok"
	if err != nil {
		code = connect.CodeOf(err).String()
	}
	m.calls.WithLabelValues(method, code).Observe(took.Seconds())
}

// Pool registers the state of a connection pool to the database as
// <prefix>_database_*.
func Pool(to prometheus.Registerer, prefix string, stat func() *pgxpool.Stat) {
	gauge := func(name, help string, value func(*pgxpool.Stat) float64) {
		to.MustRegister(prometheus.NewGaugeFunc(prometheus.GaugeOpts{Name: prefix + "_database_" + name, Help: help}, func() float64 { return value(stat()) }))
	}
	counter := func(name, help string, value func(*pgxpool.Stat) float64) {
		to.MustRegister(prometheus.NewCounterFunc(prometheus.CounterOpts{Name: prefix + "_database_" + name, Help: help}, func() float64 { return value(stat()) }))
	}
	gauge("connections", "Connections that are open or being opened.", func(s *pgxpool.Stat) float64 { return float64(s.TotalConns()) })
	gauge("connections_busy", "Connections in use.", func(s *pgxpool.Stat) float64 { return float64(s.AcquiredConns()) })
	gauge("connections_max", "Connections that the pool may open.", func(s *pgxpool.Stat) float64 { return float64(s.MaxConns()) })
	counter("acquire_waits_total", "Times that something had to wait for a connection.", func(s *pgxpool.Stat) float64 { return float64(s.EmptyAcquireCount()) })
	counter("acquire_wait_seconds_total", "How long things have waited for a connection.", func(s *pgxpool.Stat) float64 { return s.EmptyAcquireWaitTime().Seconds() })
}

// Gauge registers a number that is read when somebody asks.
func Gauge(to prometheus.Registerer, name, help string, value func() float64) {
	to.MustRegister(prometheus.NewGaugeFunc(prometheus.GaugeOpts{Name: name, Help: help}, value))
}
