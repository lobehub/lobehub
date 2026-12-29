// Package agentgateway serves the operations subset of the Agent Gateway v2
// protocol. A single gateway uses a local replay cache; replicas share a bounded tail. Only
// TurnStore can commit a turn, revoke it or settle a charge.
package agentgateway

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"
	"github.com/golang-jwt/jwt/v5"

	"github.com/lobehub/lobehub/go/internal/bridge"
	"github.com/lobehub/lobehub/go/internal/devicegateway"
	"github.com/lobehub/lobehub/go/internal/observe"
	"github.com/lobehub/lobehub/go/pkg/access"
	"github.com/lobehub/lobehub/go/pkg/mtls"
	"github.com/lobehub/lobehub/go/pkg/verify"
)

const (
	browserPath = "/v2/ws"
	publishPath = "/internal/v1/publish"

	writeTimeout     = 10 * time.Second
	maxFrameSize     = 1 << 20
	maxPendingBytes  = 4 << 20
	maxReplayBytes   = 2 << 20
	maxReplayEvents  = 1024
	maxSubscriptions = 256
	maxOperations    = 4096
	// Retain compact operation identity and idempotency records across
	// replay eviction. This is independent of the concurrent writer limit.
	maxRetainedOperations = 1 << 16
	maxKeys               = 1 << 20
	maxCacheBytes         = 128 << 20
	browserIdle           = 180 * time.Second
	publisherIdle         = 15 * time.Minute
	retention             = 10 * time.Minute
)

type Config struct {
	AgentRouteVersion, DeviceRouteVersion uint64
	MaxWindows, MaxPublishers             int
	// How many windows one user may have open here, by default maxUserWindows.
	MaxUserWindows int
	Cluster        *ClusterConfig
	// Keys check the short-lived tickets of clients and devices. The gateway
	// cannot issue one.
	Keys *verify.Verifier
	// ServiceToken is what the Worker shows to ServeHTTP. It may be empty with a
	// Certificate, by which Internal knows its callers.
	ServiceToken string
	Certificate  *mtls.Certificate
	// Version is that of LobeHub Server.
	Version string
	// Absolute, exact HTTP(S) origins. Empty permits same-host clients only.
	AllowedOrigins []string
	// Optional. Public ingress must never expose the management routes.
	AdminToken                                                          string
	CheckpointRedisURL, DeploymentID, HostURL, ReceiptToken, GrantToken string
	AgentBridge, DeviceBridge                                           *bridge.Config
	// Metrics gets the numbers of this gateway. By default it has its own.
	Metrics *observe.Registry
}

type Server struct {
	shutdownOnce sync.Once
	shutdownErr  error
	gate         admission
	cluster      *cluster
	cfg          Config
	mux          *http.ServeMux
	internal     *services
	requests     *access.Requests
	ctx          context.Context
	cancel       context.CancelFunc
	// All state transitions, replay and non-blocking queue operations share
	// one order. Network I/O and ticket verification happen outside this lock.
	mu          sync.Mutex
	connections sync.WaitGroup
	users       map[string]map[*browser]struct{}
	windows     map[string]int
	// Includes subscriptions that race ahead of the Worker's open.
	subscribers           map[string]map[*browser]struct{}
	writers               map[string]writerSlot
	ops                   map[string]*operation
	totalKeys             int
	replay                cache
	startedAt             int64
	devices               *devicegateway.Hub
	agentPeer, devicePeer *bridge.Pool
}

func New(cfg Config) (*Server, error) {
	for target, bridgeConfig := range map[*uint64]*bridge.Config{&cfg.AgentRouteVersion: cfg.AgentBridge, &cfg.DeviceRouteVersion: cfg.DeviceBridge} {
		if *target == 0 {
			*target = 1
			if bridgeConfig != nil {
				*target = bridgeConfig.Version
			}
		}
		if *target == 0 || *target > 1<<53-1 || bridgeConfig != nil && bridgeConfig.Version != *target {
			return nil, errors.New("gateway route version mismatch")
		}
	}
	if cfg.MaxWindows == 0 {
		cfg.MaxWindows = 32768
	}
	if cfg.MaxPublishers == 0 {
		cfg.MaxPublishers = maxOperations
	}
	if cfg.MaxUserWindows == 0 {
		cfg.MaxUserWindows = maxUserWindows
	}
	if cfg.MaxWindows < 1 || cfg.MaxPublishers < 1 || cfg.MaxUserWindows < 1 {
		return nil, errors.New("gateway admission limits must be positive")
	}
	if cfg.Keys == nil {
		return nil, errors.New("the gateway has no keys to check tickets with")
	}
	if err := cfg.checkSecrets(); err != nil {
		return nil, err
	}
	cfg.AllowedOrigins = append([]string(nil), cfg.AllowedOrigins...)
	for i, origin := range cfg.AllowedOrigins {
		origin = strings.TrimSuffix(strings.TrimSpace(origin), "/")
		u, err := url.Parse(origin)
		if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" ||
			u.User != nil || strings.HasSuffix(u.Host, ":") ||
			origin != u.Scheme+"://"+u.Host || strings.ContainsAny(u.Host, "*?\\") {
			return nil, errors.New("each gateway origin must be an exact HTTP(S) origin")
		}
		cfg.AllowedOrigins[i] = origin
	}
	if cfg.Metrics == nil {
		cfg.Metrics = observe.NewRegistry(observe.Info{Service: "gateway"})
	}
	ctx, cancel := context.WithCancel(context.Background())
	s := &Server{
		cfg: cfg, mux: http.NewServeMux(), internal: newServices(), ctx: ctx, cancel: cancel,
		ops:         make(map[string]*operation),
		users:       make(map[string]map[*browser]struct{}),
		windows:     make(map[string]int),
		subscribers: make(map[string]map[*browser]struct{}),
		startedAt:   time.Now().UnixMilli(),
	}
	if err := s.configurePeers(); err != nil {
		_ = s.Close()
		return nil, err
	}
	notifications := observe.Notifications(cfg.Metrics.Registerer(), observe.NotifyRun, observe.NotifyDevice, observe.NotifyTurn)
	if cfg.Cluster != nil {
		var err error
		if s.cluster, err = newCluster(*cfg.Cluster); err != nil {
			_ = s.Close()
			return nil, err
		}
		s.cluster.db.AddHook(notifications)
	}
	if cfg.ReceiptToken != "" || cfg.GrantToken != "" {
		var err error
		var peers *devicegateway.ClusterConfig
		if cfg.Cluster != nil {
			peers = &devicegateway.ClusterConfig{DB: s.cluster.db, Deployment: cfg.Cluster.DeploymentID, Peers: cfg.Cluster.Peers, InstanceID: cfg.Cluster.InstanceID, PeerToken: cfg.Cluster.PeerToken}
		}
		s.devices, err = devicegateway.New(devicegateway.Config{RouteVersion: cfg.DeviceRouteVersion, Cluster: peers, CheckpointRedisURL: cfg.CheckpointRedisURL, DeploymentID: cfg.DeploymentID, HostURL: cfg.HostURL, ReceiptToken: cfg.ReceiptToken, GrantToken: cfg.GrantToken, Keys: cfg.Keys, AllowedOrigins: cfg.AllowedOrigins})
		if err != nil {
			_ = s.Close()
			return nil, err
		}
		s.devices.Register(s.mux, s.internal)
	}
	if s.devices != nil {
		s.devices.CountNotifications(notifications)
	}
	s.startReaders()
	s.wireAdmin()
	if s.agentPeer == nil {
		s.mux.HandleFunc("GET "+browserPath, s.acceptBrowser)
	}
	s.internal.HandleFunc("GET "+publishPath, s.acceptPublisher)
	s.internal.HandleFunc("GET "+routePath, s.describeRoute)
	s.internal.HandleFunc("POST "+revokePath, s.revoke)
	observe.Probes(s.mux, s.Ready)
	about := access.Service{Name: "agent-runtime-gateway", Version: cfg.Version}
	if cfg.Certificate != nil {
		about.Environment = cfg.Certificate.Identity().Environment
	}
	s.internal.describe(about)
	s.requests = access.NewRequests(cfg.Metrics.Registerer())
	if cfg.ServiceToken != "" {
		tokens := s.behind("token", cfg.credentials().Sender)
		for route := range s.internal.table {
			if route == access.GetAccessTable {
				route = "/" + route
			}
			s.mux.Handle(route, tokens)
		}
	}
	if err := s.cfg.Metrics.Registerer().Register(numbers{s}); err != nil {
		_ = s.Close()
		return nil, err
	}
	s.connections.Add(1)
	go s.reapLoop()
	return s, nil
}

// bodyTimeout is how long the body of a request may take to arrive.
const bodyTimeout = 8 * time.Second

// expectBody also ends the wait for a body that nobody reads. The time does not
// count any more once all of it is here.
func expectBody(w http.ResponseWriter, r *http.Request) {
	if r.ContentLength != 0 {
		_ = http.NewResponseController(w).SetReadDeadline(time.Now().Add(bodyTimeout))
	}
}

// publicRoutes are what clients and devices connect to.
var publicRoutes = []string{
	"GET " + browserPath,
	"GET /ws",
	"POST /agent-runtime/v1/devices/{id}/sessions",
	"GET /agent-runtime/v1/devices/{id}/tasks",
	"POST /agent-runtime/v1/devices/{id}/heartbeat",
	"POST /agent-runtime/v1/devices/{id}/progress",
	"POST /agent-runtime/v1/devices/{id}/receipt",
	"POST /api/exec/open",
	"GET /agent-runtime/v1/terminals/{id}",
}

// Public serves only what clients and devices need, for the address that is open
// to the internet. What it does not name is not there, also what comes later.
func (s *Server) Public() http.Handler {
	routes := http.NewServeMux()
	for _, route := range publicRoutes {
		routes.Handle(route, s)
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		expectBody(w, r)
		routes.ServeHTTP(w, r)
	})
}

// ServeHTTP serves everything, including what is for LobeHub's own services when
// they have a token.
func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	s.admitted(s.mux).ServeHTTP(w, r)
}

// admitted counts what is under way, which Drain waits for.
func (s *Server) admitted(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		expectBody(w, r)
		release, ok := s.admit(r, w)
		if !ok {
			return
		}
		if release != nil {
			defer release()
		}
		next.ServeHTTP(w, r)
	})
}

// Close includes hijacked WebSocket connections which net/http's Shutdown
// does not wait for. A canceled service never accepts additional connections.
func (s *Server) Close() error {
	s.shutdownOnce.Do(func() { s.shutdownErr = s.shutdown() })
	return s.shutdownErr
}

func (s *Server) shutdown() error {
	s.gate.draining.Store(true)
	s.mu.Lock()
	s.cancel()
	s.mu.Unlock()
	s.connections.Wait()
	if s.agentPeer != nil {
		s.agentPeer.Close()
	}
	if s.devicePeer != nil {
		s.devicePeer.Close()
	}
	var err error
	if s.devices != nil {
		err = s.devices.Close()
	}
	if s.cluster != nil {
		err = errors.Join(err, s.cluster.db.Close())
	}
	return err
}

func (s *Server) accept(w http.ResponseWriter, r *http.Request, handler func(context.Context, *websocket.Conn)) {
	s.mu.Lock()
	if s.ctx.Err() != nil {
		s.mu.Unlock()
		w.WriteHeader(http.StatusServiceUnavailable)
		return
	}
	s.connections.Add(1)
	s.mu.Unlock()
	defer s.connections.Done()

	ws, err := websocket.Accept(w, r, &websocket.AcceptOptions{OriginPatterns: s.cfg.AllowedOrigins})
	if err != nil {
		return
	}
	defer ws.CloseNow()
	handler(s.ctx, ws)
}

func (s *Server) acceptBrowser(w http.ResponseWriter, r *http.Request) {
	// Native clients may omit Origin. For browsers with an explicit allowlist,
	// compare the complete origin, even when Host matches a reverse proxy.
	if origin := r.Header.Get("Origin"); origin != "" && len(s.cfg.AllowedOrigins) > 0 &&
		!slices.ContainsFunc(s.cfg.AllowedOrigins, func(v string) bool { return strings.EqualFold(v, origin) }) {
		http.Error(w, "origin not permitted", http.StatusForbidden)
		return
	}
	token := r.URL.Query().Get("token")
	// Do not propagate the handshake credential to downstream code.
	r.URL.RawQuery = ""
	r.RequestURI = r.URL.Path
	s.accept(w, r, func(ctx context.Context, ws *websocket.Conn) {
		principal, ok := s.observer(token)
		if !ok {
			var err error
			if principal, err = s.authClaims(ctx, token); errors.Is(err, verify.ErrInvalid) {
				_ = ws.Close(4401, "auth_failed")
				return
			} else if err != nil {
				// The page tries again with the same ticket. It gives up after a few
				// of the other ones.
				_ = ws.Close(websocket.StatusTryAgainLater, "tickets_unavailable")
				return
			}
		}
		s.runBrowser(ctx, ws, principal)
	})
}

// userClaims are what a window may see: all runs of its subject, or only one of
// them. Scope is the view of a run, and empty for the owner.
type userClaims struct {
	jwt.RegisteredClaims
	Scope       string `json:"scope,omitempty"`
	OperationID string `json:"operationId,omitempty"`
}

// authClaims returns what a ticket says. Only verify.ErrInvalid is about the
// ticket: without the public keys nothing is known about it.
func (s *Server) authClaims(ctx context.Context, token string) (userClaims, error) {
	var c userClaims
	if token == "" || len(token) > 4096 {
		return c, verify.ErrInvalid
	}
	found, err := s.cfg.Keys.Verify(ctx, token, verify.BrowserTicket)
	if err != nil {
		return c, err
	}
	if err := found.Decode(&c.RegisteredClaims); err != nil {
		return c, err
	}
	c.OperationID, c.Scope = found.String("operation_id"), found.String("view")
	if !validID(c.Subject) || c.OperationID != "" && !validID(c.OperationID) {
		return userClaims{}, verify.ErrInvalid
	}
	if c.Scope == "owner" {
		c.Scope = ""
	}
	return c, nil
}

func (s *Server) acceptPublisher(w http.ResponseWriter, r *http.Request) {
	s.accept(w, r, s.runPublisher)
}

func validID(id string) bool {
	return id != "" && len(id) <= 256 && !strings.ContainsAny(id, " \n\t\r\x00")
}

func (s *Server) reapLoop() {
	defer s.connections.Done()
	ticker := time.NewTicker(time.Minute)
	defer ticker.Stop()
	for {
		select {
		case <-s.ctx.Done():
			return
		case t := <-ticker.C:
			s.reap(t)
		}
	}
}

func (s *Server) reap(now time.Time) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for id, op := range s.ops {
		if op.publisher != nil || now.Before(op.expires) {
			continue
		}
		s.lifecycle(op, "gone")
		for b := range s.subscribers[id] {
			s.unsub(b, id)
		}
		s.totalKeys -= len(op.seen)
		s.replay.discard(op)
		delete(s.ops, id)
	}
}
