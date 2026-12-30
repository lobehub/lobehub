package devicegateway

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/coder/websocket"

	"github.com/lobehub/lobehub/go/pkg/verify"
)

// maxScreen bounds a frame of a terminal, and the output that is kept.
const maxScreen = 1 << 20

// maxReaders bounds those that watch one terminal. A read ticket is good for
// any number of connections while it lasts.
const maxReaders = 16

// maxTerminals bounds the terminals of a gateway, and maxUserTerminals those one
// user has among them. A terminal counts from its ticket on.
const maxTerminals, maxUserTerminals = 1024, 64

// The existing CLI speaks a binary exec protocol and authenticates the
// executor independently. Binary inputs are never stored or retried. Only
// authorized, read-only attachments can replay the bounded output suffix.
type terminal struct {
	grant                        terminalGrant
	id, deviceToken, clientToken string
	binding                      string
	device                       *session
	ctx                          context.Context
	cancel                       context.CancelFunc
	until                        time.Time
	sockets                      [2]*websocket.Conn
	ready                        chan struct{}
	changed                      chan struct{}
	inputSeq, outputSeq          uint64
	history                      [][]byte
	bytes                        int
	readers                      int
}

func (h *Hub) endTerminal(t *terminal) {
	if h.terminals[t.id] != t {
		return
	}
	delete(h.terminals, t.id)
	if h.replicas != nil && t.binding != "" {
		h.replicas.discard(h.replicas.alias("terminal", t.id), t.binding)
	}
	t.cancel()
}

func (h *Hub) openTerminal(w http.ResponseWriter, r *http.Request) {
	c, err := h.terminalClaims(r.Context(), bearer(r))
	if err != nil {
		refuse(w, r, err)
		return
	}
	if c.Access != "write" || !validID(c.TerminalID) || strings.ContainsAny(c.TerminalID, "/?#%") || c.TerminalID == "." || c.TerminalID == ".." {
		http.Error(w, "unauthorized", 401)
		return
	}
	var body struct {
		DeviceID    string `json:"deviceId"`
		WorkspaceID string `json:"workspaceId"`
	}
	if json.NewDecoder(r.Body).Decode(&body) != nil || body.DeviceID != c.DeviceID || body.WorkspaceID != c.WorkspaceID {
		http.Error(w, "invalid target", 403)
		return
	}
	h.mu.Lock()
	held := 0
	for _, t := range h.terminals {
		if t.grant.actor == c.Subject {
			held++
		}
	}
	if held >= maxUserTerminals {
		h.mu.Unlock()
		http.Error(w, "too many terminals", http.StatusTooManyRequests)
		return
	}
	s := h.resolveLocalSession(c, 0)
	if s == nil || s.socket == nil || h.terminals[c.TerminalID] != nil || len(h.terminals) >= maxTerminals {
		h.mu.Unlock()
		http.Error(w, "terminal unavailable", 409)
		return
	}
	ctx, cancel := context.WithTimeout(s.ctx, time.Hour)
	t := &terminal{grant: terminalGrant{actor: c.Subject, revision: c.DeviceGrantRevision, workspaceID: c.WorkspaceID, expectedOwner: c.deviceOwner}, id: c.TerminalID, device: s, ctx: ctx, cancel: cancel, deviceToken: rand.Text(), clientToken: rand.Text(), ready: make(chan struct{}), changed: make(chan struct{}), until: time.Now().Add(30 * time.Second)}
	h.terminals[t.id] = t
	h.mu.Unlock()
	if fresh, err := h.spendTicket(ctx, c); err != nil || !fresh {
		h.mu.Lock()
		h.endTerminal(t)
		h.mu.Unlock()
		if err != nil {
			http.Error(w, "terminal unavailable", 503)
		} else {
			http.Error(w, "unauthorized", 401)
		}
		return
	}
	if peers := h.replicas; peers != nil {
		binding := peers.cfg.InstanceID + "|" + rand.Text()
		timeout, stop := context.WithTimeout(ctx, routeTimeout)
		created, err := peers.cfg.DB.SetNX(timeout, peers.alias("terminal", t.id), binding, time.Hour).Result()
		stop()
		current := err == nil && created && h.current(s, false)
		h.mu.Lock()
		if !current || h.terminals[t.id] != t {
			h.endTerminal(t)
			h.mu.Unlock()
			if created {
				peers.discard(peers.alias("terminal", t.id), binding)
			}
			http.Error(w, "terminal unavailable", 409)
			return
		}
		t.binding = binding
		h.mu.Unlock()
	}

	var key [32]byte
	rand.Read(key[:])
	sessionToken := hex.EncodeToString(key[:])
	path := "/agent-runtime/v1/terminals/" + t.id
	if send(ctx, s.socket, map[string]string{"type": "exec_session_open", "sessionId": t.id, "sessionToken": sessionToken, "deviceToken": t.deviceToken, "relayPath": path}) != nil {
		h.mu.Lock()
		h.endTerminal(t)
		h.mu.Unlock()
		http.Error(w, "device disconnected", 503)
		return
	}
	answer(w, 200, map[string]string{"sessionId": t.id, "sessionToken": sessionToken, "clientToken": t.clientToken, "relayPath": path})
}

func (h *Hub) attachTerminal(w http.ResponseWriter, r *http.Request) {
	role := r.URL.Query().Get("role")
	if role == "reader" {
		h.readTerminal(w, r)
		return
	}
	index := 0
	if role == "client" {
		index = 1
	} else if role != "device" {
		http.Error(w, "invalid role", 400)
		return
	}
	h.mu.Lock()
	t := h.terminals[r.PathValue("id")]
	if t == nil || !h.online.has(t.device) || time.Now().After(t.until) || t.sockets[index] != nil ||
		!authenticated(r, []string{t.deviceToken, t.clientToken}[index]) {
		h.mu.Unlock()
		http.Error(w, "unauthorized", 401)
		return
	}
	// Consume the role credential before the upgrade to prevent two writers.
	if index == 1 {
		t.clientToken = ""
	} else {
		t.deviceToken = ""
	}
	h.mu.Unlock()
	defer func() { h.mu.Lock(); h.endTerminal(t); h.mu.Unlock() }()
	if !h.allowTerminal(t, true) {
		http.Error(w, "unauthorized", 401)
		return
	}
	ws, err := websocket.Accept(w, r, &websocket.AcceptOptions{OriginPatterns: h.cfg.AllowedOrigins})
	if err != nil {
		return
	}
	defer ws.CloseNow()
	ws.SetReadLimit(maxScreen)
	h.mu.Lock()
	t.sockets[index] = ws
	if t.sockets[1-index] != nil {
		t.until = time.Now().Add(5 * time.Minute)
		close(t.ready)
	}
	h.mu.Unlock()
	select {
	case <-t.ready:
	case <-t.ctx.Done():
		return
	case <-time.After(30 * time.Second):
		return
	}
	dest := t.sockets[1-index]
	for {
		kind, data, err := ws.Read(t.ctx)
		if err != nil || kind != websocket.MessageBinary || !h.allowTerminal(t, false) {
			return
		}
		h.mu.Lock()
		t.until = time.Now().Add(5 * time.Minute)
		if index == 1 {
			t.inputSeq++
		} else {
			t.outputSeq++
			t.history = append(t.history, data)
			t.bytes += len(data)
			for len(t.history) > 256 || t.bytes > maxScreen {
				t.bytes -= len(t.history[0])
				t.history[0] = nil
				t.history = t.history[1:]
			}
			close(t.changed)
			t.changed = make(chan struct{})
		}
		h.mu.Unlock()
		ctx, stop := context.WithTimeout(t.ctx, handshakeTimeout)
		err = dest.Write(ctx, kind, data)
		stop()
		if err != nil {
			return
		}
	}
}

func (h *Hub) readTerminal(w http.ResponseWriter, r *http.Request) {
	c, err := h.verify(r.Context(), bearer(r), verify.TerminalTicket)
	if err != nil {
		refuse(w, r, err)
		return
	}
	if c.Access != "read" || c.TerminalID != r.PathValue("id") {
		http.Error(w, "unauthorized", 401)
		return
	}
	var after uint64
	if value := r.URL.Query().Get("after"); value != "" {
		after, err = strconv.ParseUint(value, 10, 53)
		if err != nil {
			http.Error(w, "invalid cursor", 400)
			return
		}
	}
	h.mu.Lock()
	t := h.terminals[c.TerminalID]
	if t == nil || t.grant.actor != c.Subject || t.grant.revision != c.DeviceGrantRevision {
		h.mu.Unlock()
		http.Error(w, "not found", 404)
		return
	}
	if t.readers >= maxReaders {
		h.mu.Unlock()
		Refuse(w, r)
		return
	}
	// Taken before the grant is looked up and the socket opened: both hold a connection.
	t.readers++
	h.mu.Unlock()
	defer func() { h.mu.Lock(); t.readers--; h.mu.Unlock() }()
	if c, err = h.terminalClaims(r.Context(), bearer(r)); err != nil {
		refuse(w, r, err)
		return
	}
	h.mu.Lock()
	valid := h.terminals[t.id] == t && c.matchesTarget(t.device.Target) && h.online.has(t.device)
	h.mu.Unlock()
	if !valid {
		http.Error(w, "not found", 404)
		return
	}
	ws, err := websocket.Accept(w, r, &websocket.AcceptOptions{OriginPatterns: h.cfg.AllowedOrigins})
	if err != nil {
		return
	}
	defer ws.CloseNow()
	ctx, stop := context.WithDeadline(ws.CloseRead(t.ctx), c.ExpiresAt.Time)
	defer stop()
	for {
		h.mu.Lock()
		floor := t.outputSeq - uint64(len(t.history))
		if after < floor || after > t.outputSeq {
			h.mu.Unlock()
			_ = send(ctx, ws, map[string]any{"type": "gap", "after": floor})
			return
		}
		output := append([][]byte(nil), t.history[after-floor:]...)
		wait := t.changed
		h.mu.Unlock()
		for _, data := range output {
			after++
			if send(ctx, ws, map[string]any{"type": "output", "seq": after, "bytes": data}) != nil {
				return
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-wait:
		}
	}
}
