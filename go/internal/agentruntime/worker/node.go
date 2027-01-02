// Package worker connects the parts of a worker: it runs turns and serves the
// RPCs that LobeHub Server calls.
package worker

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/redis/go-redis/v9"

	"github.com/lobehub/lobehub/go/internal/agentgateway"
	"github.com/lobehub/lobehub/go/internal/agentruntime/devicetool"
	"github.com/lobehub/lobehub/go/internal/agentruntime/engine"
	"github.com/lobehub/lobehub/go/internal/agentruntime/fleet"
	"github.com/lobehub/lobehub/go/internal/agentruntime/host"
	"github.com/lobehub/lobehub/go/internal/agentruntime/metrics"
	"github.com/lobehub/lobehub/go/internal/agentruntime/modelclient"
	"github.com/lobehub/lobehub/go/internal/agentruntime/rpc"
	"github.com/lobehub/lobehub/go/internal/agentruntime/state"
	"github.com/lobehub/lobehub/go/internal/agentruntime/store"
	"github.com/lobehub/lobehub/go/internal/agentruntime/stream"
	"github.com/lobehub/lobehub/go/internal/agentruntime/tracing"
	"github.com/lobehub/lobehub/go/internal/devicegateway"
	"github.com/lobehub/lobehub/go/internal/observe"
	"github.com/lobehub/lobehub/go/internal/procmem"
	"github.com/lobehub/lobehub/go/internal/redisdb"
	"github.com/lobehub/lobehub/go/pkg/access"
	"github.com/lobehub/lobehub/go/pkg/agentruntime"
	"github.com/lobehub/lobehub/go/pkg/caller"
	"github.com/lobehub/lobehub/go/pkg/mtls"
)

type Config struct {
	RedisURL, Deployment string
	// DatabaseURL is LobeHub's own database.
	DatabaseURL string
	// Certificate proves who this worker is to services whose address begins with
	// https://, and lets callers of Internal in. The rest has tokens.
	Certificate *mtls.Certificate
	// ServiceToken is what LobeHub Server shows to Handler, and this worker to the
	// model gateway at HostURL. Neither the token nor the address is needed with a
	// certificate: models are then asked for at RPCURL.
	HostURL, ServiceToken string
	// RPCURL is the port of LobeHub Server for internal calls, and RPCToken the
	// credential that is named "agent-runtime" there.
	RPCURL, RPCToken string
	// GatewayURL is where views go and devices are called. The host makes the
	// calls of devices when that gateway serves none.
	GatewayURL, GatewayToken string
	// RequestSecret is for the proxy in front of the gateways, see edge.Headers.
	RequestSecret string
	// Release is equal for all workers of one rollout.
	Release string
	// Version is that of LobeHub Server. Providers see it.
	Version string
	Log     *slog.Logger
	// Metrics is where the worker registers what it counts. It makes one of its
	// own unless it is set.
	Metrics *observe.Registry
	// Env looks up the settings that belong to a part, os.LookupEnv unless set.
	Env func(name string) (string, bool)
	// recheck replaces trace.Config.Recheck in tests.
	recheck time.Duration
}

func (c *Config) check() error {
	urls := map[string]string{"host RPC": c.RPCURL, "gateway": c.GatewayURL}
	toHost, toGateway := c.Certificate.ShownTo(c.RPCURL), c.Certificate.ShownTo(c.GatewayURL)
	if !toHost {
		urls["host"] = c.HostURL
	}
	for name, raw := range urls {
		u, err := url.Parse(raw)
		if err != nil || u.Hostname() == "" || u.Scheme != "http" && u.Scheme != "https" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
			return fmt.Errorf("invalid %s service URL", name)
		}
	}
	good := func(token string) bool { return len(token) >= 32 && strings.TrimSpace(token) == token }
	var tokens []string
	for _, it := range []struct {
		token    string
		instead  bool
		variable string
	}{
		{c.ServiceToken, toHost, "AGENT_RUNTIME_SERVICE_TOKEN"},
		{c.RPCToken, toHost, "AGENT_RUNTIME_HOST_RPC_TOKEN"},
		{c.GatewayToken, toGateway, "AGENT_RUNTIME_GATEWAY_SERVICE_TOKEN"},
	} {
		switch {
		case it.token == "" && it.instead:
		case !good(it.token):
			return fmt.Errorf("%s needs at least 32 bytes, unless a certificate replaces it", it.variable)
		case slices.Contains(tokens, it.token):
			return fmt.Errorf("%s is also the token for something else", it.variable)
		default:
			tokens = append(tokens, it.token)
		}
	}
	return fleet.ValidRelease(c.Release)
}

// Node is one worker process.
type Node struct {
	cfg     Config
	redis   *redis.Client
	sql     *pgxpool.Pool
	engine  *engine.Engine
	turns   *state.Ledger
	views   *stream.Hub
	peers   *rpc.Peers
	service *rpc.Service
	// tokens knows LobeHub Server by its token, and is nil when it has none.
	tokens   caller.Credentials
	requests *access.Requests
	// traces is nil when nothing is recorded.
	traces   *tracing.Service
	draining atomic.Bool
}

// New connects to Redis. The database may come up later.
func New(c Config) (*Node, error) {
	if c.Log == nil {
		c.Log = slog.Default()
	}
	if c.Env == nil {
		c.Env = os.LookupEnv
	}
	if err := c.check(); err != nil {
		return nil, err
	}
	if c.Metrics == nil {
		c.Metrics = observe.NewRegistry(observe.Info{Service: "worker", Deployment: c.Deployment, Release: c.Release, Version: c.Version})
	}
	counted := metrics.New(c.Metrics.Registerer())
	recordings, finished, err := tracing.FromEnv(func(name string) string { value, _ := c.Env(name); return value })
	if err != nil {
		return nil, err
	}
	pool, err := OpenDatabase(c.DatabaseURL, databaseConnections, counted)
	if err != nil {
		return nil, err
	}
	db := store.New(pool)
	billed := modelclient.Config{Version: c.Version, HostURL: c.HostURL, ServiceToken: c.ServiceToken, Vaults: db, Log: c.Log, Env: c.Env}
	if c.Certificate.ShownTo(c.RPCURL) {
		billed.HostURL, billed.Certificate = c.RPCURL, c.Certificate
	}
	models, err := modelclient.New(billed)
	if err != nil {
		pool.Close()
		return nil, err
	}
	shared, err := redisdb.Open(c.RedisURL, c.Deployment, redisConnections)
	if err != nil {
		pool.Close()
		return nil, err
	}
	shared.AddHook(counted.Redis())
	shared.AddHook(observe.Notifications(c.Metrics.Registerer(), observe.NotifyTurn, observe.NotifyView))
	worker := rand.Text()
	kept := state.Config{Deployment: c.Deployment, Worker: worker, Release: c.Release, Log: c.Log}
	if recordings != nil {
		kept.Objects = tracing.Contents(*recordings)
	}
	turns := state.New(shared, kept)
	var shown http.RoundTripper
	if c.Certificate.ShownTo(c.GatewayURL) {
		c.GatewayToken, shown = "", c.Certificate.Transport()
	}
	gate := newGate(c.GatewayURL, c.GatewayToken, c.RequestSecret, shown)
	views := stream.New(stream.Config{Log: c.Log, Route: gate.route, Open: func(ctx context.Context, init agentgateway.Init) (stream.Conn, error) {
		conn, err := agentgateway.Open(ctx, c.GatewayURL, c.GatewayToken, c.RequestSecret, shown, init)
		if err != nil {
			return nil, err
		}
		return conn, nil
	}})
	server := host.New(c.RPCURL, c.RPCToken, c.Certificate)
	server.Called = counted.Called
	snapshots := rpc.NewSnapshots(shared, c.Deployment)
	peers := rpc.NewPeers(shared, c.Deployment, worker, views, c.Log)
	devices := devicetool.Config{
		Access: db, Host: server, Routes: devicetool.SharedRoutes{Redis: shared, Deployment: c.Deployment},
		Gateway: devicegateway.Client{BaseURL: c.GatewayURL, ServiceToken: c.GatewayToken, RequestSecret: c.RequestSecret, Transport: shown}, Absent: gate.noDevices,
	}
	runs := engine.Config{
		Slots: mostTurns, Memory: engine.Memory{Limit: procmem.Limit(), Used: procmem.Used, Collect: procmem.Collect},
		Store: db, Host: server, Device: devicetool.New(devices), Models: models, Access: db, Sources: db, Snapshots: snapshots, Viewer: views, Names: c.names(), Log: c.Log, Metrics: counted,
		LargeStates: LargeStates(),
	}
	calls := rpc.Config{Ledger: turns, Views: views, Peers: peers, Snapshots: snapshots, Log: c.Log, Metrics: counted}
	n := &Node{cfg: c, redis: shared, sql: pool, turns: turns, views: views, peers: peers, requests: access.NewRequests(c.Metrics.Registerer())}
	if c.ServiceToken != "" {
		if n.tokens, err = caller.ParseCredentials(caller.MainService + "=" + c.ServiceToken); err != nil {
			return nil, errors.Join(err, n.Close())
		}
	}
	if recordings != nil {
		if n.traces, err = tracing.New(tracing.Config{Redis: shared, Deployment: c.Deployment, Recordings: *recordings, Snapshots: *finished, Finished: db.TracePath, Log: c.Log, Worked: counted.Trace, Recheck: c.recheck}); err != nil {
			return nil, errors.Join(err, n.Close())
		}
		runs.Recorder, calls.Traces = n.traces, n.traces
	}
	n.engine = engine.New(turns, runs)
	calls.Engine = n.engine
	n.service = rpc.New(calls)
	n.measure(c.Metrics.Registerer())
	return n, nil
}

const (
	// mostTurns only stops a defect. How many turns run at once depends on the
	// memory they take.
	mostTurns = 512
	// The turns of a process share these connections. They use one for
	// milliseconds and wait for models and tools most of the time. Redis gets
	// four more.
	databaseConnections = 32
	redisConnections    = 60
)

// memoryPerByte is what a running turn takes for each byte of its state: the
// history as it came, and twice what a request makes of it.
const memoryPerByte = 4

// LargeStates is the room for the states of large turns. It is two thirds of
// what the process should stay below.
func LargeStates() int {
	return int(procmem.Limit() / 3 * 2 / memoryPerByte)
}

func (c *Config) names() agentruntime.ToolNames {
	setting, _ := c.Env("TOOL_NAME_MAX_LENGTH")
	return agentruntime.ParseToolNames(setting)
}

// OpenDatabase does not connect yet. The address may set pool_max_conns, and
// default_query_exec_mode for a pooler that knows no prepared statements.
func OpenDatabase(address string, connections int32, counted *metrics.Metrics) (*pgxpool.Pool, error) {
	c, err := pgxpool.ParseConfig(address)
	if address == "" || err != nil {
		// The cause may quote the password.
		return nil, errors.New("invalid database URL")
	}
	if !strings.Contains(address, "pool_max_conns") {
		c.MaxConns = connections
	}
	if c.ConnConfig.ConnectTimeout == 0 {
		c.ConnConfig.ConnectTimeout = 5 * time.Second
	}
	c.ConnConfig.Tracer = counted.Database()
	return pgxpool.NewWithConfig(context.Background(), c)
}

// Drain makes Run return once the work in hand is done.
func (n *Node) Drain() {
	n.draining.Store(true)
	n.engine.Drain()
}

// Run works on turns until Drain was called and everything in hand is done,
// however long that takes, or until ctx ends. Then it calls last, during which
// this worker still answers calls.
func (n *Node) Run(ctx context.Context, last func()) {
	helpers, stop := context.WithCancel(ctx)
	defer stop()
	var others sync.WaitGroup
	others.Go(func() { n.peers.Run(helpers) })
	if n.traces != nil {
		others.Go(func() { n.traces.Run(ctx) })
	}
	n.engine.Run(ctx)
	// What is left for the browsers should still arrive.
	shown, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	n.views.Close(shown)
	if n.traces != nil {
		// Another worker repeats what this one does not get done.
		upload, giveUp := context.WithTimeout(ctx, time.Minute)
		defer giveUp()
		n.traces.Drain(upload)
	}
	last()
	stop()
	others.Wait()
}

// Close comes after Run and the last request.
func (n *Node) Close() error {
	n.sql.Close()
	return n.redis.Close()
}

// Ready reports whether this worker takes turns.
func (n *Node) Ready(ctx context.Context) bool {
	return !n.draining.Load() && n.redis.Ping(ctx).Err() == nil
}

// Handler serves LobeHub Server by its token, and the probes.
func (n *Node) Handler() http.Handler {
	mux := http.NewServeMux()
	observe.Probes(mux, n.Ready)
	mux.Handle("/", n.behind("token", n.tokens.Sender))
	return mux
}

// Internal serves the same to callers that show a certificate. It is for a
// listener of that certificate.
func (n *Node) Internal() http.Handler { return n.behind("mtls", n.cfg.Certificate.Caller) }

func (n *Node) behind(transport string, caller func(*http.Request) string) http.Handler {
	mux := http.NewServeMux()
	n.service.Register(mux)
	about := access.Service{Name: "agent-runtime", Version: n.cfg.Version}
	if n.cfg.Certificate != nil {
		about.Environment = n.cfg.Certificate.Identity().Environment
	}
	mux.Handle(rpc.Access.Handler(about))
	return rpc.Access.Guard(access.Door{Transport: transport, Caller: caller}, n.requests, mux)
}

// measure registers what the parts of this process say about themselves.
func (n *Node) measure(to prometheus.Registerer) {
	gauge := func(name, help string, value func() float64) {
		metrics.Gauge(to, "agent_runtime_worker_"+name, help, value)
	}
	gauge("active_turns", "Turns that this process works on.", func() float64 { return float64(n.engine.Running()) })
	gauge("accepting", "1 while this process has room for another turn.", func() float64 {
		if n.engine.Accepts() {
			return 1
		}
		return 0
	})
	gauge("memory_used_bytes", "What this process takes, as Kubernetes counts it. It takes turns on until this is about 82% of memory_limit_bytes.", func() float64 { return float64(procmem.Used()) })
	gauge("memory_limit_bytes", "What this process should stay below: GOMEMLIMIT, or less in a container with too little for that.", func() float64 { return float64(procmem.Limit()) })
	gauge("draining", "1 while this process leaves.", func() float64 {
		if n.draining.Load() {
			return 1
		}
		return 0
	})
	gauge("redis_connections", "Connections to Redis.", func() float64 { return float64(n.redis.PoolStats().TotalConns) })
	// The name that the previous engine gives this number.
	metrics.Gauge(to, "lobehub_agent_runs_executing", "Runs that a process works on now.", func() float64 { return float64(n.engine.Running()) })
	metrics.Pool(to, "agent_runtime_worker", n.sql.Stat)
}
