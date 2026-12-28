package gateway

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"sort"
	"strconv"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

// The admin API observes the gateway's bounded cache. It cannot settle or
// interrupt a turn. An absent operation must be looked up with the host.
type opInfo struct {
	OperationID string `json:"operationId"`
	UserID      string `json:"userId"`
	TopicID     string `json:"topicId"`
	AgentID     string `json:"agentId"`
	Status      string `json:"status"`
	Epoch       uint64 `json:"epoch"`
	LastEventID string `json:"lastEventId"`
	Subscribers int    `json:"subscribers"`
	Publishing  bool   `json:"publishing"`
}

func (s *Server) wireAdmin() {
	if s.cfg.AdminToken == "" {
		return
	}
	admin := http.NewServeMux()
	admin.HandleFunc("GET /stats", func(w http.ResponseWriter, r *http.Request) {
		values, err := s.adminStats(r.Context())
		if err != nil {
			http.Error(w, "gateway unavailable", 503)
			return
		}
		agent, devices := "local", "disabled"
		if s.agentPeer != nil {
			agent = "edge"
		} else if s.cluster != nil {
			agent = "cluster"
		}
		if s.devicePeer != nil {
			devices = "edge"
		} else if s.devices != nil {
			devices = "local"
			if s.cluster != nil {
				devices = "replica"
			}
		}
		response := map[string]any{"engine": "go-v1", "startedAt": s.startedAt, "agentAuthority": agent, "deviceAuthority": devices}
		for k, v := range values {
			response[k] = v
		}
		reply(w, response)
	})
	admin.HandleFunc("GET /metrics", func(w http.ResponseWriter, r *http.Request) {
		values, err := s.adminStats(r.Context())
		if err != nil {
			http.Error(w, "gateway unavailable", 503)
			return
		}
		for _, k := range []string{"users", "connections", "subscriptions", "running", "retained", "publishers", "devices", "terminals", "dispatches", "receipts", "device_redis_connections", "device_redis_idle_connections", "bridges", "forwarded", "tail_reads", "tail_repairs", "dropped_notices", "rejected", "slow_windows", "device_pending", "draining", "active_publish_streams", "active_rpc"} {
			typ, suffix := "gauge", ""
			if k == "dispatches" || k == "receipts" || k == "forwarded" || k == "tail_reads" || k == "tail_repairs" || k == "dropped_notices" || k == "rejected" || k == "slow_windows" {
				typ, suffix = "counter", "_total"
			}
			fmt.Fprintf(w, "# TYPE agent_runtime_gateway_%s%s %s\nagent_runtime_gateway_%s%s %d\n", k, suffix, typ, k, suffix, values[k])
		}
		writeBridgeMetrics(w, values)
	})
	admin.HandleFunc("GET /operations", s.operations)
	admin.HandleFunc("GET /operations/{id}", s.operations)
	admin.HandleFunc("GET /operations/{id}/events", s.events)
	admin.HandleFunc("POST /operations/{id}/ticket", s.issueObserver)
	admin.HandleFunc("GET /devices", func(w http.ResponseWriter, _ *http.Request) {
		if s.devices == nil {
			http.Error(w, "device gateway disabled", http.StatusServiceUnavailable)
			return
		}
		reply(w, map[string]any{"devices": s.devices.Devices()})
	})
	const prefix = "/internal/v1/admin"
	handler := http.StripPrefix(prefix, admin)
	s.mux.HandleFunc(prefix+"/", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Origin") != "" || subtle.ConstantTimeCompare([]byte("Bearer "+s.cfg.AdminToken), []byte(r.Header.Get("Authorization"))) != 1 {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		handler.ServeHTTP(w, r)
	})
}

// The gateway signs the tickets of observers itself, for the operators that have
// its admin token. No other service knows them, so they have no type there.
const (
	observerIssuer   = "urn:lobehub:agent-runtime"
	observerAudience = "urn:lobehub:agent-runtime:gateway:observer"
)

func (s *Server) adminStats(ctx context.Context) (map[string]uint64, error) {
	n := s.stats()
	if s.cluster != nil && s.agentPeer == nil {
		retained, running, err := s.cluster.counts(ctx)
		if err != nil {
			return nil, err
		}
		n["retained"], n["running"] = retained, running
	}
	return n, nil
}

func (s *Server) issueObserver(w http.ResponseWriter, r *http.Request) {
	var request struct {
		ActorID string `json:"actorId"`
		UserID  string `json:"userId"`
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&request) != nil || !validID(request.ActorID) || !validID(request.UserID) {
		http.Error(w, "invalid request", 400)
		return
	}
	id := r.PathValue("id")
	if !validID(id) {
		http.NotFound(w, r)
		return
	}
	secret := s.cfg.AdminToken
	var match bool
	if s.agentPeer != nil {
		// Edge sessions are deliberately absent from the local replay cache.
		// Ask only the operation's authority and reuse its existing peer socket.
		ctx, cancel := context.WithTimeout(r.Context(), writeTimeout)
		defer cancel()
		stream, err := s.agentPeer.Acquire(id, request.UserID, rand.Text(), 1)
		if err == nil {
			defer stream.Close()
			var decision struct {
				Allowed bool `json:"allowed"`
			}
			err = stream.Call(ctx, "observe", map[string]string{"operationId": id, "actorId": request.ActorID}, &decision)
			match = decision.Allowed
		}
		if err != nil {
			http.Error(w, "gateway unavailable", 503)
			return
		}
		// The edge checks it with the token of the bridge, which nobody else has.
		// The observer audience cannot act as a normal user or join a user hub.
		secret = s.cfg.AgentBridge.Token
	} else if s.cluster != nil {
		snap, err := s.cluster.read(r.Context(), id, "owner", 1<<53-1, nil)
		if err != nil {
			http.Error(w, "gateway unavailable", 503)
			return
		}
		match = snap != nil && snap.Scope != "visitor" && snap.UserID == request.UserID
	} else {
		s.mu.Lock()
		op := s.ops[id]
		match = op != nil && op.Scope != "visitor" && op.UserID == request.UserID
		s.mu.Unlock()
	}
	if !match {
		http.NotFound(w, r)
		return
	}
	now := time.Now()
	auth := userClaims{RegisteredClaims: jwt.RegisteredClaims{Issuer: observerIssuer, Audience: jwt.ClaimStrings{observerAudience}, Subject: request.UserID, IssuedAt: jwt.NewNumericDate(now), ExpiresAt: jwt.NewNumericDate(now.Add(5 * time.Minute))}, OperationID: id}
	token, err := jwt.NewWithClaims(jwt.SigningMethodHS256, auth).SignedString([]byte(secret))
	if err != nil {
		http.Error(w, "cannot issue ticket", 500)
		return
	}
	slog.Info("operation observation authorized", "operation", id, "actor", request.ActorID)
	reply(w, map[string]any{"token": token, "expiresAt": auth.ExpiresAt.UnixMilli()})
}

func (s *Server) observer(raw string) (userClaims, bool) {
	var c userClaims
	if raw == "" || len(raw) > 4096 || s.cfg.AdminToken == "" {
		return c, false
	}
	_, err := jwt.ParseWithClaims(raw, &c, func(*jwt.Token) (any, error) { return []byte(s.cfg.AdminToken), nil },
		jwt.WithValidMethods([]string{"HS256"}), jwt.WithIssuer(observerIssuer), jwt.WithAudience(observerAudience), jwt.WithExpirationRequired(), jwt.WithIssuedAt())
	return c, err == nil && c.IssuedAt != nil && c.ExpiresAt.After(c.IssuedAt.Time) && c.ExpiresAt.Sub(c.IssuedAt.Time) <= 5*time.Minute &&
		c.Scope == "" && validID(c.Subject) && validID(c.OperationID)
}

func reply(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(v)
}

func (s *Server) stats() map[string]uint64 {
	n := map[string]uint64{"connections": 0, "subscriptions": 0, "running": 0, "publishers": 0, "devices": 0, "terminals": 0, "dispatches": 0, "receipts": 0, "bridges": 0, "forwarded": 0}
	s.mu.Lock()
	n["rejected"] = s.gate.overload.Load()
	n["slow_windows"] = s.gate.slowWindows.Load()
	n["active_publish_streams"] = uint64(s.gate.publishers.Load())
	n["active_rpc"] = uint64(s.gate.activeRPC.Load())
	if s.gate.draining.Load() {
		n["draining"] = 1
	}
	n["users"] = uint64(len(s.users))
	n["retained"] = uint64(len(s.ops))
	for _, bs := range s.users {
		n["connections"] += uint64(len(bs))
	}
	for _, subs := range s.subscribers {
		n["subscriptions"] += uint64(len(subs))
	}
	for _, op := range s.ops {
		if op.status == "running" {
			n["running"]++
		}
		if op.publisher != nil {
			n["publishers"]++
		}
	}
	s.mu.Unlock()
	if s.cluster != nil && s.agentPeer == nil {
		n["publishers"] = uint64(s.cluster.publishers.Load())
		n["tail_reads"] = s.cluster.reads.Load()
		n["tail_repairs"] = s.cluster.repairs.Load()
		n["dropped_notices"] = s.cluster.dropped.Load()
	}
	if s.devices != nil {
		stats := s.devices.Stats()
		n["device_redis_connections"], n["device_redis_idle_connections"] = s.devices.RedisConnections()
		n["device_pending"] = stats.Pending
		n["devices"], n["terminals"], n["dispatches"], n["receipts"] = stats.Devices, stats.Terminals, stats.Dispatches, stats.Receipts
		n["dropped_notices"] += stats.Unheard
	}
	s.bridgeStats(n)
	return n
}

func (s *Server) info(op *operation) opInfo {
	return opInfo{op.OperationID, op.UserID, op.TopicID, op.AgentID, op.status, op.Epoch, strconv.FormatUint(op.seq, 10), len(s.subscribers[op.OperationID]), op.publisher != nil}
}

func (s *Server) operations(w http.ResponseWriter, r *http.Request) {
	if s.cluster != nil && s.agentPeer == nil {
		id := r.PathValue("id")
		ops, err := s.clusterOperations(r.Context(), id)
		switch {
		case err != nil:
			http.Error(w, "gateway unavailable", 503)
		case id == "":
			reply(w, map[string]any{"operations": ops})
		case len(ops) == 0:
			http.NotFound(w, r)
		default:
			reply(w, ops[0])
		}
		return
	}
	s.mu.Lock()
	if id := r.PathValue("id"); id != "" {
		op := s.ops[id]
		if op == nil {
			s.mu.Unlock()
			http.NotFound(w, r)
			return
		}
		info := s.info(op)
		s.mu.Unlock()
		reply(w, info)
		return
	}
	ops := make([]opInfo, 0, len(s.ops))
	for _, op := range s.ops {
		ops = append(ops, s.info(op))
	}
	s.mu.Unlock()
	sort.Slice(ops, func(i, j int) bool { return ops[i].OperationID < ops[j].OperationID })
	reply(w, map[string]any{"operations": ops})
}

func (s *Server) events(w http.ResponseWriter, r *http.Request) {
	var cursor uint64
	if raw := r.URL.Query().Get("after"); raw != "" {
		var err error
		cursor, err = strconv.ParseUint(raw, 10, 53)
		if err != nil {
			http.Error(w, "invalid cursor", http.StatusBadRequest)
			return
		}
	}
	if s.cluster != nil && s.agentPeer == nil {
		s.clusterEvents(w, r, cursor)
		return
	}
	s.mu.Lock()
	op := s.ops[r.PathValue("id")]
	if op == nil {
		s.mu.Unlock()
		http.NotFound(w, r)
		return
	}
	frames, gap := op.since(cursor)
	projected := make([]json.RawMessage, len(frames))
	for i := range frames {
		projected[i] = frames[i]
	}
	result := map[string]any{"events": projected, "gap": gap, "lastEventId": strconv.FormatUint(op.seq, 10), "status": op.status}
	s.mu.Unlock()
	reply(w, result)
}
