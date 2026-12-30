package devicegateway

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	ptyCreate = "createTerminalSession"
	ptyClose  = "closeTerminal"
	ptyWrite  = "writeTerminal"
	ptyRead   = "readTerminal"
	ptyResize = "resizeTerminal"
)

type ptyCall struct {
	method, client, id string
	params             map[string]any
}

// session is the epoch of the connection that opened the terminal, or 0. The
// handle carries it, so that every gateway finds the program with the shell.
func (q ptyCall) session() uint64 {
	epoch, _, _ := strings.Cut(strings.TrimPrefix(q.id, "pty_"), "_")
	n, _ := strconv.ParseUint(epoch, 10, 64)
	return n
}

// mostPTY is the largest request, which carries the input of a terminal.
const mostPTY = 80 << 10

// signedBody reads the body of a request and leaves it there for the next reader.
func signedBody(w http.ResponseWriter, r *http.Request, limit int64) ([]byte, error) {
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, limit))
	r.Body = io.NopCloser(bytes.NewReader(raw))
	return raw, err
}

func dimensions(n any) bool {
	x, ok := n.(float64)
	return ok && x >= 1 && x <= 1000 && x == float64(int(x))
}

// Only the five PTY operations exist here. Do not expose the general
// device-control dispatcher, arbitrary capabilities or timeout overrides.
func parsePTY(input []byte) (ptyCall, bool) {
	var body map[string]any
	if json.Unmarshal(input, &body) != nil {
		return ptyCall{}, false
	}
	var q ptyCall
	q.method, _ = body["method"].(string)
	q.params, _ = body["params"].(map[string]any)
	if q.params == nil || q.method == "" {
		return q, false
	}
	delete(body, "method")
	delete(body, "params")
	if v, exists := body["client"]; exists {
		if (v != "cli" && v != "desktop") || q.method == ptyCreate {
			return q, false
		}
		q.client = v.(string)
		delete(body, "client")
	}
	if len(body) != 0 {
		return q, false
	}
	p := q.params
	if q.method != ptyCreate {
		q.id, _ = p["id"].(string)
		if !validID(q.id) || !strings.HasPrefix(q.id, "pty_") {
			return q, false
		}
	}
	switch q.method {
	case ptyCreate:
		if !dimensions(p["cols"]) || !dimensions(p["rows"]) {
			return q, false
		}
		if len(p) == 2 {
			return q, true
		}
		cwd, ok := p["cwd"].(string)
		return q, len(p) == 3 && ok && len(cwd) <= 4096 && !strings.ContainsRune(cwd, 0)
	case ptyWrite:
		encoded, ok := p["data"].(string)
		if !ok || len(p) != 2 || len(encoded) > 65536 || strings.ContainsAny(encoded, "\n\r") {
			return q, false
		}
		_, err := base64.StdEncoding.Strict().DecodeString(encoded)
		return q, err == nil
	case ptyResize:
		return q, len(p) == 3 && dimensions(p["cols"]) && dimensions(p["rows"])
	case ptyRead:
		n, ok := p["cursor"].(float64)
		return q, len(p) == 2 && ok && n >= 0 && n <= 1<<53-1 && n == float64(int64(n))
	case ptyClose:
		return q, len(p) == 1
	}
	return q, false
}

type ptyBinding struct {
	actor, revision, client, id string
	last                        time.Time
	writing                     bool
}
type ptySessions struct {
	mu       sync.Mutex
	open     map[string]*ptyBinding
	pending  map[string]chan json.RawMessage
	creating int
}

func (p *ptySessions) used() bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return len(p.open)+len(p.pending)+p.creating > 0
}

// Browser-facing IDs are unpredictable handles valid only on this
// device connection and for the actor and grant which opened the PTY.
func (p *ptySessions) begin(q ptyCall, c claims, request string) (chan json.RawMessage, int) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.open == nil {
		p.open = map[string]*ptyBinding{}
		p.pending = map[string]chan json.RawMessage{}
	}
	if len(p.pending) >= 16 {
		return nil, 429
	}
	now := time.Now()
	if q.method == ptyCreate {
		for key, s := range p.open {
			if !s.writing && now.Sub(s.last) > 30*time.Minute {
				delete(p.open, key)
			}
		}
		if len(p.open)+p.creating >= 5 {
			return nil, 429
		}
		p.creating++
	} else if q.method != fileVersionMethod {
		s := p.open[q.id]
		if s == nil || s.actor != c.Subject || s.revision != c.DeviceGrantRevision || (q.client != "" && s.client != q.client) || now.Sub(s.last) > 30*time.Minute {
			return nil, 403
		}
		if q.method != ptyRead {
			if s.writing {
				return nil, 409
			}
			s.writing = true
		}
		q.params["id"] = s.id
		s.last = now
	}
	ch := make(chan json.RawMessage, 1)
	p.pending[request] = ch
	return ch, 0
}

func (p *ptySessions) end(q ptyCall, request string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	delete(p.pending, request)
	if q.method == ptyCreate {
		p.creating--
	} else if s := p.open[q.id]; s != nil && q.method != ptyRead {
		s.writing = false
	}
}

func (p *ptySessions) receive(m envelope) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if ch := p.pending[m.RequestID]; ch != nil {
		delete(p.pending, m.RequestID)
		ch <- m.Result
	}
}

type ptyResult struct {
	Success *bool           `json:"success"`
	Data    json.RawMessage `json:"data,omitempty"`
	Error   string          `json:"error,omitempty"`
}

func (p *ptySessions) finish(q ptyCall, c claims, s *session, raw json.RawMessage) (ptyResult, bool) {
	var result ptyResult
	if json.Unmarshal(raw, &result) != nil || result.Success == nil {
		return result, false
	}
	if !*result.Success {
		result.Data = nil
		return result, true
	}
	result.Error = ""
	p.mu.Lock()
	defer p.mu.Unlock()
	switch q.method {
	case ptyCreate:
		var d struct {
			ID     string `json:"id"`
			Client string `json:"client,omitempty"`
			Cwd    string `json:"cwd"`
			PID    int64  `json:"pid"`
			Shell  string `json:"shell"`
		}
		client := strings.TrimSuffix(ptyChannel(s.Channel), "-dev")
		if json.Unmarshal(result.Data, &d) != nil || !validID(d.ID) || client == "" || (d.Client != "" && d.Client != client) {
			return result, false
		}
		d.Client = client
		for _, other := range p.open {
			if other.id == d.ID {
				return result, false
			}
		}
		id := fmt.Sprintf("pty_%d_%s", s.SessionEpoch, rand.Text())
		p.open[id] = &ptyBinding{actor: c.Subject, revision: c.DeviceGrantRevision, client: d.Client, id: d.ID, last: time.Now()}
		d.ID = id
		result.Data, _ = json.Marshal(d)
	case ptyClose:
		delete(p.open, q.id)
	case ptyWrite, ptyResize:
		result.Data = nil
	}
	return result, true
}

func (h *Hub) signedRPC(w http.ResponseWriter, r *http.Request) {
	if r.Header.Get("Origin") != "" || r.URL.RawQuery != "" {
		http.Error(w, "unauthorized", 401)
		return
	}
	c, err := h.rpcClaims(r.Context(), bearer(r), r.URL.Path)
	if err != nil {
		refuse(w, r, err)
		return
	}
	parse, limit := parsePTY, int64(mostPTY)
	if r.URL.Path == fileVersionPath {
		parse, limit = parseFileVersion, 256<<10
	}
	raw, err := signedBody(w, r, limit)
	if err != nil || digest(raw) != c.BodyDigest {
		http.Error(w, "unbound request", 403)
		return
	}
	q, ok := parse(raw)
	if !ok {
		http.Error(w, "invalid terminal operation", 400)
		return
	}
	h.mu.Lock()
	s := h.online.best(c.target())
	if owner := h.online.at(c.target(), q.session()); owner != nil {
		s = owner
	}
	h.mu.Unlock()
	version := q.method == fileVersionMethod
	if s == nil || s.socket == nil || h.draining.Load() || (!version && s.Channel == "") || (version && !fileVersionCapable(s.Capabilities)) {
		http.Error(w, "device unavailable", 412)
		return
	}
	id := "rpc_" + rand.Text()
	reply, status := s.pty.begin(q, c, id)
	if status != 0 {
		http.Error(w, "terminal unavailable", status)
		return
	}
	defer s.pty.end(q, id)
	req := Request{Target: s.Target, RouteVersion: s.RouteVersion, SessionEpoch: s.SessionEpoch, DispatchID: c.ID, DeadlineMS: c.ExpiresAt.UnixMilli()}
	if err = h.reservePTY(s, req); err != nil {
		status = 503
		if errors.Is(err, errConflict) {
			status = 409
		}
		http.Error(w, "terminal request rejected", status)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), ptyTimeout)
	defer cancel()
	release, ok := h.fence(ctx, s)
	if !ok || s.ctx.Err() != nil || time.Now().After(c.ExpiresAt.Time) {
		if release != nil {
			release()
		}
		http.Error(w, "device changed", 412)
		return
	}
	err = send(ctx, s.socket, map[string]any{"type": "rpc_request", "method": q.method, "params": q.params, "requestId": id, "timeout": ptyTimeout.Milliseconds()})
	release()
	if err != nil {
		http.Error(w, "terminal result unknown", 503)
		return
	}
	select {
	case raw := <-reply:
		// A lease can expire or move without this replica seeing a kick.
		// Do not expose output or mint a handle on a superseded route.
		if !h.current(s, false) {
			http.Error(w, "device changed", 412)
			return
		}
		if version {
			value := checkedVersion(raw)
			if value == "" {
				http.Error(w, "version unavailable", 412)
				return
			}
			answer(w, 200, map[string]string{"resourceVersion": value})
			return
		}
		result, ok := s.pty.finish(q, c, s, raw)
		if !ok || s.ctx.Err() != nil {
			http.Error(w, "terminal result unknown", 503)
			return
		}
		answer(w, 200, result)
	case <-s.ctx.Done():
		http.Error(w, "device disconnected", 412)
	case <-ctx.Done():
		http.Error(w, "terminal timeout", 504)
	}
}
