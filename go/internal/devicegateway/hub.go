package devicegateway

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"
	"github.com/golang-jwt/jwt/v5"
	"github.com/redis/go-redis/v9"

	"github.com/lobehub/lobehub/go/internal/agentruntime/state"
	"github.com/lobehub/lobehub/go/internal/redisdb"
	"github.com/lobehub/lobehub/go/pkg/verify"
)

const (
	lease             = 120 * time.Second
	maxSessions       = 32768
	maxUserSessions   = 512 // far more devices than one person has
	maxLinksPerDevice = 16  // desktop stable + canary + CLI links on one machine
	maxPending        = 4096
)

type Config struct {
	RouteVersion uint64
	Cluster      *ClusterConfig
	// Keys check the tickets of devices and terminals.
	Keys                                                                *verify.Verifier
	CheckpointRedisURL, DeploymentID, HostURL, ReceiptToken, GrantToken string
	AllowedOrigins                                                      []string
}

type Stats struct{ Devices, Terminals, Dispatches, Receipts, Pending, Unheard uint64 }

type Hub struct {
	draining             atomic.Bool
	replicas             *replicas
	routes               map[string]*session
	cfg                  Config
	db                   *redis.Client
	turns                *state.Ledger
	http                 *http.Client
	ctx                  context.Context
	cancel               context.CancelFunc
	wg                   sync.WaitGroup
	mu                   sync.Mutex
	online               connections
	native               map[string]*session
	pending              map[pendingDispatch]*dispatchWait
	late                 chan struct{}
	terminals            map[string]*terminal
	dispatches, receipts atomic.Uint64
	// Devices that connect wait apart from the requests of those that did. Anyone
	// can open a socket, which must not keep a result from getting here.
	handshakes, requests entry
}

// Different devices may legitimately contain equal dispatch IDs.
// Route synchronous results with the authenticated socket's full identity.
type pendingDispatch struct {
	Target
	Epoch uint64
	ID    string
}

// A cancel can race the first socket write after the journal reservation.
// Serialize just that write against stop, without holding the hub lock.
type dispatchWait struct {
	sendMu  sync.Mutex
	stopped bool
	result  chan Result
}

func (w *dispatchWait) deliver(send func() bool) bool {
	w.sendMu.Lock()
	defer w.sendMu.Unlock()
	return !w.stopped && send()
}

func (w *dispatchWait) finish(result Result) {
	select {
	case w.result <- result:
	default:
	}
}

func (w *dispatchWait) stop(result Result) {
	w.sendMu.Lock()
	w.stopped = true
	w.sendMu.Unlock()
	w.finish(result)
}

type session struct {
	Info
	ownerKey  string
	pty       ptySessions
	link      link
	id        string
	ctx       context.Context
	cancel    context.CancelFunc
	socket    *websocket.Conn
	until     time.Time
	queue     []task
	serial    uint64
	signal    chan struct{}
	listening bool
}

type claims struct {
	jwt.RegisteredClaims
	DeviceID            string `json:"device_id"`
	OwnerKey            string `json:"owner_key"`
	WorkspaceID         string `json:"device_workspace_id"`
	TerminalID          string `json:"terminal_id"`
	Access              string `json:"access"`
	DeviceGrantRevision string `json:"device_grant_revision"`
	DeviceOwnerID       string `json:"device_owner_id"`
	BodyDigest          string `json:"body_digest"`
	deviceOwner         string
	canonical           bool
}

func (c claims) target() Target {
	if c.canonical {
		return CanonicalTarget(c.DeviceID)
	}
	subject := c.Subject
	if c.deviceOwner != "" {
		subject = c.deviceOwner
	}
	return Target{UserID: subject, DeviceID: c.DeviceID, WorkspaceID: c.WorkspaceID}
}

func (c claims) ownerKey() string {
	if c.OwnerKey != "" {
		return c.OwnerKey
	}
	return "user:" + c.target().UserID
}

func (c claims) matchesTarget(t Target) bool {
	return t == c.target() || t == CanonicalTarget(c.DeviceID)
}

// resolveLocalSession prefers a canonical single-connection session for c.DeviceID
// and falls back to the legacy (user, workspace, device) target when none is online.
func (h *Hub) resolveLocalSession(c claims, epoch uint64) *session {
	pick := func(t Target) *session {
		if epoch != 0 {
			if named := h.online.at(t, epoch); named != nil {
				return named
			}
		}
		return h.online.best(t)
	}
	if s := pick(CanonicalTarget(c.DeviceID)); s != nil {
		return s
	}
	return pick(c.target())
}

// verify returns what a ticket of this kind says. Only verify.ErrInvalid is about
// the ticket: without the public keys nothing is known about it.
func (h *Hub) verify(ctx context.Context, token string, kind verify.Expect) (claims, error) {
	var c claims
	if len(token) == 0 || len(token) > 4096 {
		return c, verify.ErrInvalid
	}
	found, err := h.cfg.Keys.Verify(ctx, token, kind)
	if err != nil {
		return c, err
	}
	if err := found.Decode(&c); err != nil {
		return claims{}, err
	}
	if kind.Purpose == verify.CanonicalDeviceTicket.Purpose {
		c.canonical = true
		if c.WorkspaceID != "" || c.DeviceOwnerID != "" || c.BodyDigest != "" ||
			c.DeviceGrantRevision != "" || c.TerminalID != "" || c.Access != "" ||
			!c.target().valid() {
			return claims{}, verify.ErrInvalid
		}
		return c, nil
	}
	rpc := kind.Purpose == verify.TerminalRPCTicket.Purpose || kind.Purpose == verify.FileVersionTicket.Purpose
	if c.OwnerKey != "" ||
		!rpc && (c.DeviceOwnerID != "" || c.BodyDigest != "") ||
		c.DeviceGrantRevision != "" && (!rpc && kind.Purpose != verify.TerminalTicket.Purpose || c.WorkspaceID == "" || len(c.DeviceGrantRevision) != 64 || h.cfg.GrantToken == "") ||
		!c.target().valid() {
		return claims{}, verify.ErrInvalid
	}
	return c, nil
}

// refuse answers a request whose ticket is no good. It can be repeated with the
// same ticket when the gateway has no keys to check it.
func refuse(w http.ResponseWriter, r *http.Request, err error) {
	if errors.Is(err, verify.ErrInvalid) {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	Refuse(w, r)
}

func New(cfg Config) (*Hub, error) {
	if cfg.RouteVersion == 0 {
		cfg.RouteVersion = 1
	}
	if cfg.RouteVersion > 1<<53-1 {
		return nil, errors.New("invalid device route version")
	}
	u, err := url.Parse(cfg.HostURL)
	if err != nil || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || (u.Scheme != "http" && u.Scheme != "https") {
		return nil, errors.New("device host base URL required")
	}
	if cfg.Keys == nil {
		return nil, errors.New("the device gateway has no keys to check tickets with")
	}
	keys := []string{cfg.ReceiptToken}
	if cfg.GrantToken != "" {
		keys = append(keys, cfg.GrantToken)
	}
	for i, key := range keys {
		if len(key) < 32 || strings.TrimSpace(key) != key || slices.Contains(keys[:i], key) {
			return nil, errors.New("configure distinct device receipt and grant secrets of at least 32 bytes")
		}
	}
	peers, err := newReplicas(cfg.Cluster)
	if err != nil {
		return nil, err
	}
	db, err := redisdb.Open(cfg.CheckpointRedisURL, cfg.DeploymentID, 32)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithCancel(context.Background())
	h := &Hub{cfg: cfg, db: db, replicas: peers, routes: make(map[string]*session), ctx: ctx, cancel: cancel, http: &http.Client{CheckRedirect: noRedirect, Timeout: handshakeTimeout,
		Transport: &http.Transport{MaxConnsPerHost: 32, MaxIdleConns: 8, MaxIdleConnsPerHost: 8, IdleConnTimeout: 15 * time.Second, TLSHandshakeTimeout: handshakeTimeout}},
		online: make(connections), native: make(map[string]*session), pending: make(map[pendingDispatch]*dispatchWait), terminals: make(map[string]*terminal)}
	h.turns = state.New(db, state.Config{Deployment: cfg.DeploymentID})
	h.startRoutes()
	h.late = make(chan struct{}, 1)
	h.wg.Go(h.deliverLate)
	h.wg.Go(h.reap)
	return h, nil
}

// Routes takes handlers, as http.ServeMux does.
type Routes interface {
	HandleFunc(route string, handler func(http.ResponseWriter, *http.Request))
}

// Register adds what devices and terminals connect to. What LobeHub's other
// services call goes to internal, which has to know who they are.
func (h *Hub) Register(m, internal Routes) {
	routes := map[string]http.HandlerFunc{
		"GET /ws":            h.connect,
		"GET " + WorkerPath:  h.serveWorker,
		"POST " + OnlinePath: h.presence,
		"POST /agent-runtime/v1/devices/{id}/sessions":  h.newSession,
		"GET /agent-runtime/v1/devices/{id}/tasks":      h.nativeTasks,
		"POST /agent-runtime/v1/devices/{id}/heartbeat": h.nativeHeartbeat,
		"POST /agent-runtime/v1/devices/{id}/progress":  h.nativeProgress,
		"POST /agent-runtime/v1/devices/{id}/receipt":   h.nativeReceipt,
		"POST /api/exec/open":                           h.openTerminal,
		"POST " + ptyPath:                               h.signedRPC,
		"POST " + fileVersionPath:                       h.signedRPC,
		"GET /agent-runtime/v1/terminals/{id}":          h.attachTerminal,
	}
	if h.replicas != nil {
		routes["POST "+peerPath] = h.peer
	}
	for route, handler := range routes {
		waiting, to := &h.requests, m
		switch route {
		case "GET " + WorkerPath:
			to = internal
		case "POST " + OnlinePath:
			// Our own services, which must not wait behind devices.
			waiting, to = nil, internal
		case "POST " + peerPath:
			waiting = nil
		case "POST /agent-runtime/v1/devices/{id}/sessions":
			waiting = &h.handshakes
		}
		to.HandleFunc(route, func(w http.ResponseWriter, r *http.Request) {
			h.mu.Lock()
			if h.ctx.Err() != nil {
				h.mu.Unlock()
				http.Error(w, "draining", 503)
				return
			}
			h.wg.Add(1)
			h.mu.Unlock()
			defer h.wg.Done()
			w.Header().Set("Cache-Control", "no-store")
			if origin := r.Header.Get("Origin"); origin != "" && !slices.Contains(h.cfg.AllowedOrigins, origin) {
				http.Error(w, "forbidden", 403)
				return
			}
			if waiting != nil && r.ContentLength != 0 {
				leave, ok := waiting.enter(w, r)
				if !ok {
					return
				}
				defer leave()
				r.Body = arriving{r.Body, leave}
			}
			if r.URL.Path == peerPath {
				handler(w, r)
				return
			}
			r.Body = http.MaxBytesReader(w, r.Body, maxWire)
			if h.forward(w, r) {
				return
			}
			handler(w, r)
		})
	}
}

func (h *Hub) Drain() { h.draining.Store(true) }

func (h *Hub) Close() error {
	h.mu.Lock()
	h.cancel()
	h.mu.Unlock()
	h.wg.Wait()
	h.http.CloseIdleConnections()
	if h.replicas != nil {
		h.replicas.transport.CloseIdleConnections()
	}
	return h.db.Close()
}

func (h *Hub) RedisConnections() (total, idle uint64) {
	if h.db == nil {
		return 0, 0
	}
	p := h.db.PoolStats()
	return uint64(p.TotalConns + p.PubSubStats.Active), uint64(p.IdleConns)
}

// CountNotifications lets a hook see the calls to Redis, so that it can count the
// workers that could not be told of news.
func (h *Hub) CountNotifications(hook redis.Hook) { h.db.AddHook(hook) }

func (h *Hub) Stats() Stats {
	h.mu.Lock()
	defer h.mu.Unlock()
	stats := Stats{Devices: uint64(h.online.count()), Terminals: uint64(len(h.terminals)), Dispatches: h.dispatches.Load(), Receipts: h.receipts.Load(), Pending: uint64(len(h.pending))}
	if h.replicas != nil {
		stats.Unheard = h.replicas.unheard.Load()
	}
	return stats
}

func (h *Hub) Devices() []Info {
	h.mu.Lock()
	defer h.mu.Unlock()
	all := make([]Info, 0, len(h.online))
	for _, sessions := range h.online {
		for _, s := range sessions {
			item := s.Info
			item.Capabilities = nil
			all = append(all, item)
		}
	}
	return all
}

func (h *Hub) register(t Target, ws *websocket.Conn, platform string, capabilities json.RawMessage, from link) (*session, error) {
	return h.registerWithOwner(t, "", ws, platform, capabilities, from)
}

func (h *Hub) registerWithOwner(t Target, ownerKey string, ws *websocket.Conn, platform string, capabilities json.RawMessage, from link) (*session, error) {
	from = from.of(t)
	if ownerKey == "" && t.UserID != "" {
		ownerKey = "user:" + t.UserID
	}
	if len(capabilities) > 16384 || len(platform) > 64 {
		return nil, errors.New("oversize capabilities")
	}
	h.mu.Lock()
	full := h.online[t][from.ID] == nil && h.online.full(t, ownerKey)
	h.mu.Unlock()
	if full {
		return nil, errSessionLimit
	}
	if h.ctx.Err() != nil || h.draining.Load() {
		return nil, errRouting
	}
	epoch, err := h.sessionEpoch(t, from)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithCancel(h.ctx)
	s := &session{Info: Info{Target: t, RouteVersion: h.cfg.RouteVersion, Online: true, SessionEpoch: epoch, Platform: platform, ConnectedAt: time.Now().UnixMilli(), CapabilitiesHash: digest(capabilities), Capabilities: capabilities}, ownerKey: ownerKey, link: from,
		id: rand.Text(), ctx: ctx, cancel: cancel, socket: ws, until: time.Now().Add(lease)}
	if ws != nil && string(capabilityFields(capabilities)["terminalRpc"]) == "true" {
		s.Channel = ptyChannel(from.Channel)
	}
	if h.replicas != nil {
		if err := h.replicas.take(s); err != nil {
			cancel()
			return nil, err
		}
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	old := h.online[t][from.ID]
	full = old == nil && h.online.full(t, ownerKey)
	if full || h.ctx.Err() != nil || old != nil && old.SessionEpoch >= epoch {
		cancel()
		if h.replicas != nil {
			h.replicas.leave(s)
		}
		if full {
			return nil, errSessionLimit
		}
		return nil, errRouting
	}
	if old != nil {
		h.remove(old)
		if old.socket != nil {
			// The existing CLI treats this reason as a permanent takeover.
			h.wg.Go(func() { _ = old.socket.Close(websocket.StatusNormalClosure, "Replaced by new connection") })
		}
	}
	h.online.add(s)
	if h.replicas != nil {
		h.routes[h.replicas.kick(s)] = s
	}
	if ws == nil {
		h.native[s.id] = s
		s.signal = make(chan struct{}, 1)
	}
	return s, nil
}

func (h *Hub) remove(s *session) {
	if !h.online.has(s) {
		return
	}
	if c := h.replicas; c != nil {
		delete(h.routes, c.kick(s))
		c.leave(s)
		if s.socket == nil {
			c.discard(c.alias("session", s.id), c.cfg.InstanceID)
		}
	}
	h.online.remove(s)
	delete(h.native, s.id)
	s.cancel()
	for _, term := range h.terminals {
		if term.device == s {
			h.endTerminal(term)
		}
	}
}

func (h *Hub) reap() {
	tick := time.NewTicker(15 * time.Second)
	defer tick.Stop()
	for {
		select {
		case <-h.ctx.Done():
			return
		case now := <-tick.C:
			h.mu.Lock()
			for _, s := range h.native {
				if now.After(s.until) {
					h.remove(s)
				}
			}
			for _, t := range h.terminals {
				if now.After(t.until) {
					h.endTerminal(t)
				}
			}
			h.mu.Unlock()
			h.wakeLate()
		}
	}
}

func authenticated(r *http.Request, token string) bool {
	return token != "" && subtle.ConstantTimeCompare([]byte("Bearer "+token), []byte(r.Header.Get("Authorization"))) == 1
}

func bearer(r *http.Request) string {
	token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	if !ok {
		return ""
	}
	return token
}

func answer(w http.ResponseWriter, status int, data any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(data)
}
