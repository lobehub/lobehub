package devicegateway

import (
	"bytes"
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strings"
	"sync/atomic"
	"time"

	"github.com/redis/go-redis/v9"

	"github.com/lobehub/lobehub/go/pkg/verify"
)

const peerPath = "/internal/v1/device-peer"
const peerHeader = "X-Agent-Runtime-Gateway-Peer"
const peerSet = "X-Agent-Runtime-Gateway-Deployment"
const routeTimeout = 2 * time.Second

var (
	errRouting      = errors.New("device route unavailable")
	errSessionLimit = errors.New("session limit")
)

// Member addresses are static, independently authenticated and never learned
// from Redis, incoming headers, a device or tool arguments.
type ClusterConfig struct {
	DB                                *redis.Client
	Deployment, InstanceID, PeerToken string
	Peers                             map[string]string
}

type replicas struct {
	cfg       ClusterConfig
	members   map[string]*url.URL
	identity  string
	transport *http.Transport
	cleanup   chan cleanup
	// unheard counts the gateways that could not be told of a device that moved.
	unheard atomic.Uint64
}

// cleanup removes a value of Redis that is still ours. With a field it is one of
// the connections of a device.
type cleanup struct{ key, field, value string }

func newReplicas(config *ClusterConfig) (*replicas, error) {
	if config == nil {
		return nil, nil
	}
	cfg := *config
	if !validID(cfg.InstanceID) || cfg.Peers[cfg.InstanceID] == "" || len(cfg.Peers) > 64 ||
		len(cfg.PeerToken) < 32 || strings.TrimSpace(cfg.PeerToken) != cfg.PeerToken || cfg.DB == nil || cfg.Deployment == "" {
		return nil, errors.New("device replicas require authenticated peers and Redis")
	}
	members := make(map[string]*url.URL, len(cfg.Peers))
	unique := make(map[string]bool)
	for id, raw := range cfg.Peers {
		u, err := url.Parse(raw)
		if err != nil || !validID(id) || strings.Contains(id, "|") || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || u.Path != "" ||
			u.Scheme != "https" && (u.Scheme != "http" || u.Hostname() != "localhost" && !net.ParseIP(u.Hostname()).IsLoopback()) ||
			unique[u.Host] {
			return nil, errors.New("each device replica needs a distinct HTTPS origin or loopback URL")
		}
		unique[u.Host] = true
		members[id] = u
	}
	set, _ := json.Marshal(cfg.Peers)
	cluster := &replicas{cfg: cfg, members: members, identity: digest(append([]byte(cfg.Deployment), set...)), cleanup: make(chan cleanup, 1024)}
	cluster.transport = &http.Transport{
		DialContext:         (&net.Dialer{Timeout: routeTimeout, KeepAlive: 30 * time.Second}).DialContext,
		TLSHandshakeTimeout: routeTimeout, ResponseHeaderTimeout: callTimeout + handshakeTimeout,
		MaxIdleConns: 64, MaxIdleConnsPerHost: 8, MaxConnsPerHost: 256, IdleConnTimeout: 15 * time.Second,
	}
	return cluster, nil
}

func (c *replicas) headers(header http.Header) {
	header.Set(peerHeader, c.cfg.PeerToken)
	header.Set(peerSet, c.identity)
}

func (c *replicas) trusted(r *http.Request) bool {
	return subtle.ConstantTimeCompare([]byte(r.Header.Get(peerHeader)), []byte(c.cfg.PeerToken)) == 1 &&
		r.Header.Get(peerSet) == c.identity
}

type peerRequest struct {
	Method string `json:"method"`
	Packet packet `json:"packet"`
}
type peerReply struct {
	Response response `json:"response"`
}

func (c *replicas) request(parent context.Context, id string, input peerRequest) (peerReply, error) {
	var out peerReply
	addr := c.members[id]
	if addr == nil || id == c.cfg.InstanceID {
		return out, errRouting
	}
	timeout := handshakeTimeout
	if input.Method == "route" {
		timeout += callTimeout
	}
	ctx, stop := context.WithTimeout(parent, timeout)
	defer stop()
	raw, err := json.Marshal(input)
	if err != nil || len(raw) > 2*maxWire {
		return out, errConflict
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, addr.String()+peerPath, bytes.NewReader(raw))
	if err != nil {
		return out, errRouting
	}
	req.Header.Set("Content-Type", "application/json")
	c.headers(req.Header)
	// RoundTrip forbids redirects and does not replay a non-idempotent POST.
	res, err := c.transport.RoundTrip(req)
	if err != nil {
		return out, errRouting
	}
	defer res.Body.Close()
	switch res.StatusCode {
	case 404:
		return out, errMissing
	case 409:
		return out, errConflict
	case 200:
		if json.NewDecoder(io.LimitReader(res.Body, 2*maxWire)).Decode(&out) == nil {
			return out, nil
		}
	}
	return out, errRouting
}

func (h *Hub) peer(w http.ResponseWriter, r *http.Request) {
	c := h.replicas
	if c == nil || r.Header.Get("Origin") != "" || !c.trusted(r) {
		http.Error(w, "denied", 401)
		return
	}
	var msg peerRequest
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 2*maxWire)).Decode(&msg) != nil ||
		!msg.Packet.Request.Target.valid() {
		http.Error(w, "invalid", 400)
		return
	}
	if msg.Method == "route" {
		answer(w, 200, peerReply{Response: h.local(r.Context(), msg.Packet)})
		return
	}
	http.Error(w, "unsupported peer request", 400)
}

func (h *Hub) handle(ctx context.Context, p packet) response {
	epoch := p.Request.SessionEpoch
	// Without a session a cancellation is for the call wherever it went, and
	// names no route either.
	open := p.Type == "cancel" && epoch == 0
	if p.Request.Authority != "" && p.Request.Authority != "go" || !open && p.Type != "probe" && p.Type != "lookup" && max(1, p.Request.RouteVersion) != h.cfg.RouteVersion {
		return response{Error: "stale_route"}
	}
	if h.replicas == nil || p.Type == "probe" || !p.Request.Target.valid() {
		return h.local(ctx, p)
	}
	c := h.replicas
	if open {
		// Only the journal knows which connection got the call.
		rec, err := h.find(p.Request.Target, p.Request.DispatchID, p.Request.OperationID, p.Request.ToolCallID)
		if err != nil && !errors.Is(err, errMissing) {
			return response{Error: "journal_unavailable"}
		}
		epoch = rec.SessionEpoch
	}
	route, err := c.resolve(ctx, p.Request.Target, epoch, p.Request.ClientKinds...)
	if err != nil {
		return response{Error: "route_unavailable"}
	}
	if open && route.Epoch != epoch {
		// The connection is gone. The journal still has to know.
		return h.local(ctx, p)
	}
	if !open && route.Hub != "" && route.Version != h.cfg.RouteVersion {
		return response{Error: "stale_route"}
	}
	if route.Hub == "" {
		switch p.Type {
		case "lookup":
			return response{Info: Info{Target: p.Request.Target, Authority: "go", RouteVersion: h.cfg.RouteVersion}}
		case "cancel":
			return h.local(ctx, p)
		case "dispatch":
			return response{Result: Result{Status: "offline"}}
		default:
			return response{Error: "unsupported"}
		}
	}
	if route.Hub == c.cfg.InstanceID {
		return h.local(ctx, p)
	}
	out, err := c.request(ctx, route.Hub, peerRequest{Method: "route", Packet: p})
	if err != nil {
		return response{Error: "route_unavailable"}
	}
	return out.Response
}

// Long-lived traffic can arrive on any gateway. The owner still verifies the
// original ticket or role token. A stale mapping can never forward a second hop.
func (h *Hub) forward(w http.ResponseWriter, r *http.Request) bool {
	c := h.replicas
	if c == nil {
		return false
	}
	if r.Header.Get(peerHeader) != "" || r.Header.Get(peerSet) != "" {
		if !c.trusted(r) {
			http.Error(w, "denied", 401)
			return true
		}
		return false
	}
	var owner string
	var err error
	ctx, stop := context.WithTimeout(r.Context(), routeTimeout)
	defer stop()
	switch {
	case r.URL.Path == "/api/exec/open" || r.URL.Path == ptyPath || r.URL.Path == fileVersionPath:
		var claims claims
		if r.URL.Path != "/api/exec/open" {
			claims, err = h.rpcClaims(ctx, bearer(r), r.URL.Path)
		} else if claims, err = h.terminalClaims(ctx, bearer(r)); err == nil && claims.Access != "write" {
			err = verify.ErrInvalid
		}
		if err != nil {
			refuse(w, r, err)
			return true
		}
		// An open terminal is with the program that opened it.
		var terminal ptyCall
		if r.URL.Path == ptyPath {
			raw, failed := signedBody(w, r, mostPTY)
			if failed != nil {
				http.Error(w, "unbound request", 403)
				return true
			}
			terminal, _ = parsePTY(raw)
		}
		var route location
		route, err = c.resolve(ctx, CanonicalTarget(claims.DeviceID), terminal.session())
		if err == nil && route.Hub == "" {
			route, err = c.resolve(ctx, claims.target(), terminal.session())
		}
		if err == nil && route.Hub == "" && r.URL.Path != "/api/exec/open" {
			http.Error(w, "device unavailable", http.StatusPreconditionFailed)
			return true
		}
		if err == nil && route.Hub != "" && route.Version != h.cfg.RouteVersion {
			http.Error(w, "stale terminal route", http.StatusConflict)
			return true
		}
		owner = route.Hub
	case strings.HasPrefix(r.URL.Path, "/agent-runtime/v1/terminals/"):
		owner, err = c.cfg.DB.Get(ctx, c.alias("terminal", r.PathValue("id"))).Result()
		owner, _, _ = strings.Cut(owner, "|")
	case strings.HasPrefix(r.URL.Path, "/agent-runtime/v1/devices/") && !strings.HasSuffix(r.URL.Path, "/sessions"):
		if bearer(r) == "" {
			http.Error(w, "denied", 401)
			return true
		}
		owner, err = c.cfg.DB.Get(ctx, c.alias("session", bearer(r))).Result()
	default:
		return false
	}
	if errors.Is(err, redis.Nil) || err == nil && owner == "" {
		http.Error(w, "stale session", 401)
		return true
	}
	if err != nil || c.members[owner] == nil {
		http.Error(w, "route unavailable", 503)
		return true
	}
	if owner == c.cfg.InstanceID {
		return false
	}
	proxy := &httputil.ReverseProxy{
		Transport: c.transport,
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.SetURL(c.members[owner])
			// An Upgrade must retain its original two role credentials. Never
			// propagate client cookies or arbitrary forwarding headers internally.
			for name := range pr.Out.Header {
				switch strings.ToLower(name) {
				case "authorization", "content-type", "origin", "x-session-epoch", "connection", "upgrade", "sec-websocket-key", "sec-websocket-version", "sec-websocket-extensions", "sec-websocket-protocol":
				default:
					pr.Out.Header.Del(name)
				}
			}
			c.headers(pr.Out.Header)
		},
		ErrorHandler: func(w http.ResponseWriter, _ *http.Request, _ error) { http.Error(w, "route unavailable", 503) },
	}
	forward, cancel := context.WithCancel(r.Context())
	end := context.AfterFunc(h.ctx, cancel)
	defer end()
	defer cancel()
	proxy.ServeHTTP(w, r.WithContext(forward))
	return true
}
