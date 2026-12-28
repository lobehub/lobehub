// Package gateway serves the operations subset of the Agent Gateway v2
// protocol. A single gateway uses a local replay cache; replicas share a bounded tail. Only
// TurnStore can commit a turn, revoke it or settle a charge.
package gateway

import (
	"context"
	"crypto/subtle"
	"errors"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"
	"github.com/golang-jwt/jwt/v5"

	"github.com/lobehub/lobehub/go/agent/bridge"
	"github.com/lobehub/lobehub/go/agent/device"
	"github.com/lobehub/lobehub/go/observe"
)

const (
	browserPath    = "/v2/ws"
	publishPath    = "/internal/v1/publish"
	ticketIssuer   = "urn:lobehub:loop"
	ticketAudience = "urn:lobehub:loop:gateway"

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
	// Empty infers standalone or hybrid from explicitly configured bridges.
	Mode                                  string
	AgentRouteVersion, DeviceRouteVersion uint64
	MaxWindows, MaxPublishers             int
	// How many windows one user may have open here, by default maxUserWindows.
	MaxUserWindows int
	Cluster        *ClusterConfig
	// The Worker authenticates with a separate bearer credential. Only the
	// host issuing short-lived browser tickets shares JWTSecret.
	ServiceToken string
	JWTSecret    string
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
	ctx          context.Context
	cancel       context.CancelFunc
	// All state transitions, replay and non-blocking queue operations share
	// one order. Network I/O and ticket verification happen outside this lock.
	mu          sync.Mutex
	connections sync.WaitGroup
	users       map[string]map[*browser]struct{}
	windows     map[windowOwner]int
	// Includes subscriptions that race ahead of the Worker's open.
	subscribers           map[string]map[*browser]struct{}
	writers               map[string]writerSlot
	ops                   map[string]*operation
	totalKeys             int
	replay                cache
	startedAt             int64
	devices               *device.Hub
	agentPeer, devicePeer *bridge.Pool
}

func New(cfg Config) (*Server, error) {
	hybrid := cfg.AgentBridge != nil || cfg.DeviceBridge != nil
	if cfg.Mode != "" && (cfg.Mode != "standalone" && cfg.Mode != "hybrid" || (cfg.Mode == "hybrid") != hybrid) {
		return nil, errors.New("go-v1 requires a standalone Go Gateway or an explicit hybrid bridge")
	}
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
	if len(cfg.JWTSecret) < 32 || len(cfg.ServiceToken) < 32 || cfg.JWTSecret == cfg.ServiceToken ||
		strings.TrimSpace(cfg.JWTSecret) != cfg.JWTSecret || strings.TrimSpace(cfg.ServiceToken) != cfg.ServiceToken {
		return nil, errors.New("configure distinct gateway ticket and service secrets of at least 32 bytes")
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
	if cfg.AdminToken != "" && (len(cfg.AdminToken) < 32 || cfg.AdminToken == cfg.ServiceToken || cfg.AdminToken == cfg.JWTSecret || cfg.AdminToken == cfg.ReceiptToken || cfg.AdminToken == cfg.GrantToken) {
		return nil, errors.New("configure a separate admin token of at least 32 bytes")
	}
	if cfg.Metrics == nil {
		cfg.Metrics = observe.NewRegistry(observe.Info{Service: "gateway"})
	}
	ctx, cancel := context.WithCancel(context.Background())
	s := &Server{
		cfg: cfg, mux: http.NewServeMux(), ctx: ctx, cancel: cancel,
		ops:         make(map[string]*operation),
		users:       make(map[string]map[*browser]struct{}),
		windows:     make(map[windowOwner]int),
		subscribers: make(map[string]map[*browser]struct{}),
		startedAt:   time.Now().UnixMilli(),
	}
	if err := s.configurePeers(); err != nil {
		_ = s.Close()
		return nil, err
	}
	if cfg.Cluster != nil {
		var err error
		if s.cluster, err = newCluster(*cfg.Cluster); err != nil {
			_ = s.Close()
			return nil, err
		}
	}
	if cfg.ReceiptToken != "" || cfg.GrantToken != "" {
		var err error
		var peers *device.ClusterConfig
		if cfg.Cluster != nil {
			if slices.Contains([]string{cfg.ServiceToken, cfg.AdminToken, cfg.JWTSecret, cfg.ReceiptToken, cfg.GrantToken}, cfg.Cluster.PeerToken) || cfg.AgentBridge != nil && cfg.Cluster.PeerToken == cfg.AgentBridge.Token {
				_ = s.Close()
				return nil, errors.New("dedicated peer identity required")
			}
			peers = &device.ClusterConfig{DB: s.cluster.db, Namespace: s.cluster.prefix, Peers: cfg.Cluster.Peers, InstanceID: cfg.Cluster.InstanceID, PeerToken: cfg.Cluster.PeerToken}
		}
		s.devices, err = device.New(device.Config{RouteVersion: cfg.DeviceRouteVersion, Cluster: peers, CheckpointRedisURL: cfg.CheckpointRedisURL, DeploymentID: cfg.DeploymentID, HostURL: cfg.HostURL, ReceiptToken: cfg.ReceiptToken, GrantToken: cfg.GrantToken, ServiceToken: cfg.ServiceToken, JWTSecret: cfg.JWTSecret, AllowedOrigins: cfg.AllowedOrigins})
		if err != nil {
			_ = s.Close()
			return nil, err
		}
		s.devices.Register(s.mux)
	}
	s.startReaders()
	s.wireAdmin()
	if s.agentPeer == nil {
		s.mux.HandleFunc("GET "+browserPath, s.acceptBrowser)
	}
	s.mux.HandleFunc("GET "+publishPath, s.acceptPublisher)
	s.mux.HandleFunc("GET /internal/v1/route", s.describeRoute)
	s.mux.HandleFunc("POST /internal/v1/revoke", s.revoke)
	s.mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusOK) })
	s.mux.HandleFunc("GET /readyz", func(w http.ResponseWriter, _ *http.Request) {
		if !s.ready() {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		w.WriteHeader(http.StatusOK)
	})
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

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	// It also ends the wait for a body that nobody reads. The time does not
	// count any more once all of it is here.
	if r.ContentLength != 0 {
		_ = http.NewResponseController(w).SetReadDeadline(time.Now().Add(bodyTimeout))
	}
	release, ok := s.admit(r, w)
	if !ok {
		return
	}
	if release != nil {
		defer release()
	}
	s.mux.ServeHTTP(w, r)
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
		principal, ok := s.authClaims(token)
		if !ok && s.cfg.AdminToken != "" {
			principal, ok = s.observer(token)
		}
		if !ok {
			_ = ws.Close(4401, "auth_failed")
			return
		}
		s.runBrowser(ctx, ws, principal)
	})
}

func (s *Server) authUser(token string) (string, bool) {
	c, ok := s.authClaims(token)
	return c.Subject, ok
}

type userClaims struct {
	jwt.RegisteredClaims
	Scope       string `json:"scope,omitempty"`
	OperationID string `json:"operationId,omitempty"`
}

func (s *Server) authClaims(token string) (userClaims, bool) {
	if token == "" || len(token) > 4096 {
		return userClaims{}, false
	}
	claims := &userClaims{}
	_, err := jwt.ParseWithClaims(token, claims, func(*jwt.Token) (any, error) { return []byte(s.cfg.JWTSecret), nil },
		jwt.WithValidMethods([]string{"HS256"}), jwt.WithIssuer(ticketIssuer), jwt.WithAudience(ticketAudience),
		jwt.WithExpirationRequired(), jwt.WithIssuedAt())
	if err != nil || claims.IssuedAt == nil || !claims.ExpiresAt.After(claims.IssuedAt.Time) ||
		claims.ExpiresAt.Sub(claims.IssuedAt.Time) > 5*time.Minute || !validID(claims.Subject) {
		return userClaims{}, false
	}
	if len(claims.Audience) != 1 || (claims.Scope != "" || claims.OperationID != "") && (!validID(claims.Scope) || !validID(claims.OperationID)) {
		return userClaims{}, false
	}
	return *claims, true
}

func (s *Server) acceptPublisher(w http.ResponseWriter, r *http.Request) {
	expected := "Bearer " + s.cfg.ServiceToken
	if r.Header.Get("Origin") != "" || subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), []byte(expected)) != 1 {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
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
