// Package node connects the parts of a worker: it runs turns and serves the
// RPCs that LobeHub Server calls.
package node

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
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
	"github.com/redis/go-redis/v9"

	"github.com/lobehub/lobehub/go/agent/device"
	"github.com/lobehub/lobehub/go/agent/durable"
	"github.com/lobehub/lobehub/go/agent/fleet"
	"github.com/lobehub/lobehub/go/agent/ledger"
	"github.com/lobehub/lobehub/go/caller"
	"github.com/lobehub/lobehub/go/gateway"
	"github.com/lobehub/lobehub/go/loop/devicetool"
	"github.com/lobehub/lobehub/go/loop/engine"
	"github.com/lobehub/lobehub/go/loop/host"
	"github.com/lobehub/lobehub/go/loop/rules"
	"github.com/lobehub/lobehub/go/loop/service"
	"github.com/lobehub/lobehub/go/loop/store"
	"github.com/lobehub/lobehub/go/loop/trace"
	"github.com/lobehub/lobehub/go/loop/upstream"
	"github.com/lobehub/lobehub/go/loop/view"
)

type Config struct {
	RedisURL, Deployment string
	// DatabaseURL is LobeHub's own database.
	DatabaseURL string
	// HostURL is LobeHub Server, whose model gateway takes ServiceToken, as this
	// worker does from the server.
	HostURL, ServiceToken string
	// RPCURL is the port of LobeHub Server for internal calls, and RPCToken the
	// credential that is named "loop" there.
	RPCURL, RPCToken         string
	GatewayURL, GatewayToken string
	// RequestSecret is for the proxy in front of the gateways, see edge.Headers.
	RequestSecret string
	// DeviceURL is the gateway of the devices, which takes the same token. The
	// host makes the calls of devices when it is empty.
	DeviceURL    string
	MetricsToken string
	// Release is equal for all workers of one rollout.
	Release string
	// Version is that of LobeHub Server. Providers see it.
	Version string
	// Hosted marks a deployment for strangers.
	Hosted bool
	// Slots is how many turns run at once.
	Slots int
	Log   *slog.Logger
	// Env looks up the settings that belong to a part, os.LookupEnv unless set.
	Env func(name string) (string, bool)
	// recheck replaces trace.Config.Recheck in tests.
	recheck time.Duration
}

func (c *Config) check() error {
	urls := map[string]string{"host": c.HostURL, "host RPC": c.RPCURL, "gateway": c.GatewayURL}
	if c.DeviceURL != "" {
		urls["device gateway"] = c.DeviceURL
	}
	for name, raw := range urls {
		u, err := url.Parse(raw)
		if err != nil || u.Hostname() == "" || u.Scheme != "http" && u.Scheme != "https" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
			return fmt.Errorf("invalid %s service URL", name)
		}
	}
	good := func(token string) bool { return len(token) >= 32 && strings.TrimSpace(token) == token }
	secrets := []string{c.ServiceToken, c.RPCToken, c.GatewayToken}
	for i, token := range secrets {
		if !good(token) || slices.Contains(secrets[:i], token) {
			return errors.New("distinct service, host and gateway tokens of at least 32 bytes required")
		}
	}
	if c.MetricsToken != "" && (!good(c.MetricsToken) || slices.Contains(secrets, c.MetricsToken)) {
		return errors.New("metrics requires a separate read-only token of at least 32 bytes")
	}
	if c.Slots < 1 || c.Slots > 4096 {
		return errors.New("invalid number of slots")
	}
	return fleet.ValidRelease(c.Release)
}

// Node is one worker process.
type Node struct {
	cfg     Config
	redis   *redis.Client
	sql     *pgxpool.Pool
	engine  *engine.Engine
	views   *view.Hub
	peers   *service.Peers
	service *service.Service
	// traces is nil when nothing is recorded.
	traces   *trace.Service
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
	recordings, finished, err := trace.FromEnv(func(name string) string { value, _ := c.Env(name); return value })
	if err != nil {
		return nil, err
	}
	pool, err := OpenDatabase(c.DatabaseURL, c.Slots)
	if err != nil {
		return nil, err
	}
	db := store.New(pool)
	models, err := upstream.New(upstream.Config{
		Version: c.Version, Hosted: c.Hosted, HostURL: c.HostURL, ServiceToken: c.ServiceToken, Vaults: db, Log: c.Log, Env: c.Env,
	})
	if err != nil {
		pool.Close()
		return nil, err
	}
	shared, err := durable.Open(c.RedisURL, c.Deployment, c.Slots)
	if err != nil {
		pool.Close()
		return nil, err
	}
	worker := rand.Text()
	turns := ledger.New(shared, ledger.Config{Deployment: c.Deployment, Worker: worker, Release: c.Release})
	gate := newGate(c.GatewayURL, c.GatewayToken, c.RequestSecret)
	views := view.New(view.Config{Log: c.Log, Route: gate.route, Open: func(ctx context.Context, init gateway.Init) (view.Conn, error) {
		conn, err := gateway.Open(ctx, c.GatewayURL, c.GatewayToken, c.RequestSecret, init)
		if err != nil {
			return nil, err
		}
		return conn, nil
	}})
	callers, err := caller.ParseCredentials("lobehub=" + c.ServiceToken)
	if err != nil {
		return nil, err
	}
	server := host.New(c.RPCURL, c.RPCToken)
	snapshots := service.NewSnapshots(shared, c.Deployment)
	peers := service.NewPeers(shared, c.Deployment, worker, views, c.Log)
	devices := devicetool.Config{Access: db, Host: server, Routes: devicetool.SharedRoutes{Redis: shared, Deployment: c.Deployment}}
	if c.DeviceURL != "" {
		devices.Gateway = device.Client{BaseURL: c.DeviceURL, ServiceToken: c.GatewayToken, RequestSecret: c.RequestSecret}
	}
	runs := engine.Config{
		Slots: c.Slots, Store: db, Host: server, Device: devicetool.New(devices), Models: models, Access: db, Snapshots: snapshots, Viewer: views, Names: c.names(), Log: c.Log,
	}
	calls := service.Config{Ledger: turns, Views: views, Peers: peers, Snapshots: snapshots, Callers: callers, Log: c.Log}
	n := &Node{cfg: c, redis: shared, sql: pool, views: views, peers: peers}
	if recordings != nil {
		if n.traces, err = trace.New(trace.Config{Redis: shared, Deployment: c.Deployment, Recordings: *recordings, Snapshots: *finished, Finished: db.TracePath, Log: c.Log, Recheck: c.recheck}); err != nil {
			return nil, errors.Join(err, n.Close())
		}
		runs.Recorder, calls.Traces = n.traces, n.traces
	}
	n.engine = engine.New(turns, runs)
	calls.Engine = n.engine
	n.service = service.New(calls)
	return n, nil
}

func (c *Config) names() rules.ToolNames {
	setting, _ := c.Env("TOOL_NAME_MAX_LENGTH")
	return rules.ParseToolNames(setting)
}

// OpenDatabase does not connect yet. The address may set pool_max_conns, and
// default_query_exec_mode for a pooler that knows no prepared statements.
func OpenDatabase(address string, users int) (*pgxpool.Pool, error) {
	c, err := pgxpool.ParseConfig(address)
	if address == "" || err != nil {
		// The cause may quote the password.
		return nil, errors.New("invalid database URL")
	}
	if !strings.Contains(address, "pool_max_conns") {
		c.MaxConns = int32(min(users, 28) + 4)
	}
	if c.ConnConfig.ConnectTimeout == 0 {
		c.ConnConfig.ConnectTimeout = 5 * time.Second
	}
	return pgxpool.NewWithConfig(context.Background(), c)
}

// Drain makes Run return once the work in hand is done.
func (n *Node) Drain() {
	n.draining.Store(true)
	n.engine.Drain()
}

// Run works on turns until Drain was called and everything in hand is done,
// however long that takes, or until ctx ends.
func (n *Node) Run(ctx context.Context) {
	helpers, stop := context.WithCancel(ctx)
	defer stop()
	var others sync.WaitGroup
	others.Go(func() { n.peers.Run(helpers) })
	if n.traces != nil {
		others.Go(func() { n.traces.Run(ctx) })
	}
	n.engine.Run(ctx)
	// What is left for the browsers should still arrive.
	last, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	n.views.Close(last)
	if n.traces != nil {
		// Another worker repeats what this one does not get done.
		upload, giveUp := context.WithTimeout(ctx, time.Minute)
		defer giveUp()
		n.traces.Drain(upload)
	}
	stop()
	others.Wait()
}

// Close comes after Run and the last request.
func (n *Node) Close() error {
	n.sql.Close()
	return n.redis.Close()
}

func (n *Node) Handler() http.Handler {
	mux := http.NewServeMux()
	n.service.Register(mux)
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusOK) })
	mux.HandleFunc("GET /readyz", func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()
		if n.draining.Load() || n.redis.Ping(ctx).Err() != nil {
			http.Error(w, "not ready", http.StatusServiceUnavailable)
			return
		}
		w.WriteHeader(http.StatusOK)
	})
	if n.cfg.MetricsToken != "" {
		want := []byte("Bearer " + n.cfg.MetricsToken)
		mux.HandleFunc("GET /internal/v1/metrics", func(w http.ResponseWriter, r *http.Request) {
			if subtle.ConstantTimeCompare(want, []byte(r.Header.Get("Authorization"))) != 1 {
				http.Error(w, "unauthenticated", http.StatusUnauthorized)
				return
			}
			w.Header().Set("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
			_, _ = w.Write([]byte(n.metrics()))
		})
	}
	return mux
}

func (n *Node) metrics() string {
	var b strings.Builder
	gauge := func(name string, value any) {
		fmt.Fprintf(&b, "# TYPE loop_worker_%s gauge\nloop_worker_%s %v\n", name, name, value)
	}
	draining := 0
	if n.draining.Load() {
		draining = 1
	}
	pool := n.sql.Stat()
	gauge("active_turns", n.engine.Running())
	gauge("slots", n.cfg.Slots)
	gauge("draining", draining)
	gauge("database_connections", pool.TotalConns())
	gauge("database_connections_busy", pool.AcquiredConns())
	gauge("redis_connections", n.redis.PoolStats().TotalConns)
	return b.String()
}
