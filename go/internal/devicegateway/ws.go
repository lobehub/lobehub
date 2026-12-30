package devicegateway

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"

	"github.com/lobehub/lobehub/go/internal/bridge"
	"github.com/lobehub/lobehub/go/internal/observe"
	"github.com/lobehub/lobehub/go/pkg/verify"
)

type envelope struct {
	Type         string          `json:"type"`
	Token        string          `json:"token"`
	TokenType    string          `json:"tokenType"`
	Capabilities json.RawMessage `json:"capabilities"`
	RequestID    string          `json:"requestId"`
	OperationID  string          `json:"operationId"`
	ToolCallID   string          `json:"toolCallId"`
	Result       json.RawMessage `json:"result"`
}

func send(ctx context.Context, ws *websocket.Conn, msg any) error {
	timeout, cancel := context.WithTimeout(ctx, handshakeTimeout)
	defer cancel()
	raw, err := bridge.Encode(msg)
	if err != nil {
		return err
	}
	return ws.Write(timeout, websocket.MessageText, raw)
}

func (h *Hub) connect(w http.ResponseWriter, r *http.Request) {
	// The ticket is in the first message, so anyone can get this far.
	shown, ok := h.handshakes.enter(w, r)
	if !ok {
		return
	}
	defer shown()
	ws, err := websocket.Accept(w, r, &websocket.AcceptOptions{OriginPatterns: h.cfg.AllowedOrigins})
	if err != nil {
		return
	}
	defer ws.CloseNow()
	ws.SetReadLimit(32768)
	q := r.URL.Query()
	ctx, cancel := context.WithTimeout(h.ctx, handshakeTimeout)
	var msg envelope
	defer cancel()
	if wsjson.Read(ctx, ws, &msg) != nil {
		return
	}
	mode := q.Get("mode")
	var (
		c claims
	)
	switch mode {
	case "":
		c, err = h.verify(ctx, msg.Token, verify.DeviceTicket)
	case "canonical":
		c, err = h.verify(ctx, msg.Token, verify.CanonicalDeviceTicket)
	default:
		_ = send(h.ctx, ws, map[string]string{"type": "auth_failed", "reason": "invalid device ticket"})
		return
	}
	if err != nil && !errors.Is(err, verify.ErrInvalid) {
		// The device tries again. "auth_failed" would sign it out for good.
		_ = ws.Close(websocket.StatusTryAgainLater, "tickets cannot be checked")
		return
	}
	t := c.target()
	badQuery := q.Get("deviceId") != t.DeviceID || q.Get("workspaceId") != t.WorkspaceID
	if t.canonical() {
		badQuery = badQuery || q.Get("userId") != ""
	} else {
		badQuery = badQuery || (t.WorkspaceID == "" && q.Get("userId") != t.UserID) || (t.WorkspaceID != "" && q.Get("userId") != "")
	}
	if q.Get("engine") != "" && q.Get("engine") != "go-v1" || msg.Type != "auth" || msg.TokenType != "jwt" || err != nil ||
		fileVersionCapable(msg.Capabilities) && q.Get("engine") != "go-v1" || badQuery {
		_ = send(h.ctx, ws, map[string]string{"type": "auth_failed", "reason": "invalid device ticket"})
		return
	}
	shown()
	s, err := h.registerWithOwner(t, c.ownerKey(), ws, q.Get("platform"), msg.Capabilities, link{q.Get("connectionId"), q.Get("channel")})
	if errors.Is(err, errSessionLimit) {
		_ = ws.Close(websocket.StatusTryAgainLater, "too many connections")
		return
	}
	if err != nil {
		return
	}
	defer func() { h.mu.Lock(); h.remove(s); h.mu.Unlock() }()
	ws.SetReadLimit(-1) // readMessage has its own.
	if send(s.ctx, ws, map[string]any{"type": "auth_success", "sessionId": s.id, "sessionEpoch": s.SessionEpoch}) != nil {
		return
	}
	for {
		var m envelope
		wait, stop := context.WithTimeout(h.ctx, lease)
		err := readMessage(wait, ws, &m)
		stop()
		if err != nil || s.ctx.Err() != nil {
			return
		}
		switch m.Type {
		case "heartbeat":
			if !h.current(s, true) {
				return
			}
			if send(s.ctx, ws, map[string]string{"type": "heartbeat_ack"}) != nil {
				return
			}
		case "tool_call_response":
			h.receive(s, m)
		case "rpc_response":
			s.pty.receive(m)
		case "tool_call_completion":
			status := h.complete(s, m)
			if send(s.ctx, ws, map[string]any{"type": "tool_call_completion_ack", "operationId": m.OperationID, "toolCallId": m.ToolCallID, "status": status}) != nil {
				return
			}
		default:
			if send(s.ctx, ws, map[string]string{"type": "error", "code": "unsupported"}) != nil {
				return
			}
		}
	}
}

func (h *Hub) serveWorker(w http.ResponseWriter, r *http.Request) {
	if lost := workerRPC(h.ctx, w, r, h.handle); lost != nil {
		rec, err := h.find(lost.Target, lost.DispatchID, lost.OperationID, lost.ToolCallID)
		if err == nil && lost.answers(rec) {
			_ = h.detach(rec)
		}
	}
}

// RegisterRemote exposes only the Worker task stream. A deployment using a
// remote Device Gateway cannot also accept local device sessions.
func RegisterRemote(ctx context.Context, internal Routes, pool *bridge.Pool) {
	internal.HandleFunc("GET "+WorkerPath, func(w http.ResponseWriter, r *http.Request) {
		workerRPC(ctx, w, r, func(ctx context.Context, p packet) (done response) {
			if p.Type == "dispatch" {
				started := time.Now()
				defer func() { logCall(started, p.Request, done) }()
			}
			req := p.Request
			if !req.Target.valid() || req.Target.canonical() || p.Type != "lookup" && !(req.valid() || p.Type != "dispatch" && req.SessionEpoch == 0 && req.named()) {
				return response{Error: "invalid_target"}
			}
			if req.Authority != "" && req.Authority != "edge" || p.Type != "lookup" && p.Type != "probe" && req.SessionEpoch != 0 && max(1, req.RouteVersion) != pool.Version() {
				return response{Error: StaleRoute}
			}
			switch p.Type {
			case "lookup", "dispatch":
			case "cancel", "probe":
				req = req.binding()
			default:
				return response{Error: "unsupported"}
			}
			target := "user:" + req.UserID
			if req.WorkspaceID != "" {
				target = "workspace:" + req.WorkspaceID
			}
			stream, err := pool.Acquire(target, req.UserID, rand.Text(), max(1, req.SessionEpoch))
			if err != nil {
				return response{Error: "bridge_unavailable"}
			}
			defer stream.Close()
			var out response
			if err = stream.Call(ctx, p.Type, req, &out); err != nil {
				return response{Error: remoteReason(err)}
			}
			if p.Type == "lookup" {
				if out.Info.Target != req.Target {
					return response{Error: "invalid_device_target"}
				}
				out.Info.RouteVersion = pool.Version()
				out.Info.Authority = "edge"
			}
			return out
		})
	})
}

// remoteReason tells a Worker why the bridge did not do something. The reasons
// of the peer are the ones of a Go Device Hub. Without one, a call that was to
// be dispatched may have reached the device.
func remoteReason(err error) string {
	var refused *bridge.Rejection
	switch {
	case errors.As(err, &refused) && validID(refused.Code):
		return refused.Code
	case errors.Is(err, bridge.ErrTooLarge):
		return TooLarge
	}
	return "bridge_rejected"
}

// Return the dispatch whose completed result could not be written. A
// disconnect can race the last frame even after dispatch returned.
func workerRPC(parent context.Context, w http.ResponseWriter, r *http.Request, call func(context.Context, packet) response) *Request {
	ws, err := websocket.Accept(w, r, nil)
	if err != nil {
		return nil
	}
	defer ws.CloseNow()
	ws.SetReadLimit(maxRPC)
	wait, stop := context.WithTimeout(parent, handshakeTimeout)
	var p packet
	err = wsjson.Read(wait, ws, &p)
	stop()
	if err != nil {
		return nil
	}
	ctx := ws.CloseRead(parent)
	if p.Type == "lookup_many" {
		_ = send(ctx, ws, lookupMany(ctx, p.Request, call))
		return nil
	}
	out := call(ctx, p)
	if send(ctx, ws, out) != nil && p.Type == "dispatch" && out.Result.Status == "completed" {
		return &p.Request
	}
	return nil
}

func (h *Hub) local(ctx context.Context, p packet) response {
	r := p.Request
	if !r.Target.valid() {
		return response{Error: "invalid_target"}
	}
	h.mu.Lock()
	current := h.online.best(r.Target, r.ClientKinds...)
	if named := h.online.at(r.Target, r.SessionEpoch); named != nil {
		current = named
	}
	h.mu.Unlock()
	if p.Type == "lookup" {
		if current == nil || !h.current(current, false) {
			return response{Info: Info{Target: r.Target, Authority: "go", RouteVersion: h.cfg.RouteVersion}}
		}
		info := current.Info
		info.Authority = "go"
		return response{Info: info}
	}
	open := r.SessionEpoch == 0 && p.Type != "dispatch"
	if !r.valid() && !(open && r.named()) {
		return response{Error: "invalid_dispatch"}
	}
	if r.Authority != "" && r.Authority != "go" || p.Type != "probe" && !open && max(1, r.RouteVersion) != h.cfg.RouteVersion {
		return response{Error: StaleRoute}
	}
	switch p.Type {
	case "dispatch":
		if h.draining.Load() {
			return response{Error: "draining"}
		}
		return h.dispatch(ctx, current, r)
	case "probe", "cancel":
		rec, err := h.find(r.Target, r.DispatchID, r.OperationID, r.ToolCallID)
		// A read-only probe can inspect the original journal after cutover.
		// Changing the route on the request never retargets an earlier action.
		if err != nil && !errors.Is(err, errMissing) {
			return response{Error: "journal_unavailable"}
		}
		if err != nil || !r.answers(rec) {
			return response{Error: NeverSent}
		}
		if p.Type == "cancel" {
			if h.detach(rec) != nil {
				return response{Error: "journal_unavailable"}
			}
			// Leave the original journal in charge of late receipts. There
			// may be no reply after an executor aborts a pending request.
			h.mu.Lock()
			wait := h.pending[pendingDispatch{rec.Target, rec.SessionEpoch, rec.DispatchID}]
			current = h.online.at(rec.Target, rec.SessionEpoch)
			h.mu.Unlock()
			if wait != nil {
				wait.stop(rec.Outcome)
			}
		}
		if p.Type == "cancel" && current != nil && h.current(current, false) && (rec.Outcome.Status == "pending" || rec.Outcome.Status == "unknown") {
			// Cancellation is best effort. Only an executor receipt may
			// establish whether a process actually stopped.
			if current.socket != nil {
				_ = send(current.ctx, current.socket, map[string]string{"type": "tool_call_cancel", "requestId": rec.DispatchID})
			} else {
				h.offer(current, rec.Request, "cancel")
			}
		}
		return response{Result: rec.Outcome}
	default:
		return response{Error: "unsupported"}
	}
}

// logCall tells what became of a call. It holds nothing that was sent.
func logCall(started time.Time, r Request, out response) {
	slog.Info("a device was called", observe.OperationID, r.OperationID, "dispatchId", r.DispatchID, "status", out.Result.Status, "refused", out.Error, "ms", time.Since(started).Milliseconds())
}

func (h *Hub) dispatch(ctx context.Context, s *session, r Request) (out response) {
	started := time.Now()
	defer func() { logCall(started, r, out) }()
	remaining := time.Until(time.UnixMilli(r.DeadlineMS))
	if remaining <= 0 || remaining > 24*time.Hour || !validID(r.ToolName) || !json.Valid(r.Arguments) {
		return response{Error: Invalid}
	}
	if s == nil {
		return response{Result: Result{Status: "offline"}}
	}
	if !h.current(s, false) || s.SessionEpoch != r.SessionEpoch || r.CapabilitiesHash != "" && r.CapabilitiesHash != s.CapabilitiesHash {
		return response{Error: StaleSession}
	}
	if r.Identifier == "lobe-device-mcp" && (r.ToolName != "execute" || !SupportsMCP(s.Capabilities)) ||
		r.Identifier == "lobe-device-skill" && !ValidSkillArguments(r.ToolName, r.Arguments, s.Capabilities) ||
		r.Identifier == "lobe-local-system" && Bounded(r.Arguments) && !ValidLocalArguments(r.ToolName, r.Arguments, s.Capabilities) {
		return response{Error: "unsupported_capability"}
	}
	h.mu.Lock()
	if !h.online.has(s) || s.ctx.Err() != nil {
		h.mu.Unlock()
		return response{Error: StaleSession}
	}
	if len(h.pending) >= maxPending {
		h.mu.Unlock()
		return response{Error: "busy"}
	}
	wait := &dispatchWait{result: make(chan Result, 1)}
	key := pendingDispatch{s.Target, s.SessionEpoch, r.DispatchID}
	if h.pending[key] != nil {
		h.mu.Unlock()
		return response{Error: "dispatch_in_progress"}
	}
	h.pending[key] = wait
	h.mu.Unlock()
	defer func() { h.mu.Lock(); delete(h.pending, key); h.mu.Unlock() }()

	rec, fresh, err := h.reserve(s, r)
	if err != nil {
		return response{Error: "unavailable_or_conflict"}
	}
	if !fresh {
		return response{Result: rec.Outcome}
	}
	if ctx.Err() != nil || s.ctx.Err() != nil {
		return response{Result: rec.Outcome}
	}
	release, ok := h.fence(ctx, s)
	if !ok {
		return response{Result: rec.Outcome}
	}
	remaining = time.Until(time.UnixMilli(r.DeadlineMS))
	if remaining <= 0 || ctx.Err() != nil || s.ctx.Err() != nil {
		release()
		return response{Result: rec.Outcome}
	}
	if s.socket == nil {
		defer release()
		if wait.deliver(func() bool {
			h.dispatches.Add(1)
			return h.offer(s, r, "offer")
		}) {
			return response{Result: Result{Status: "pending"}}
		}
		return response{Result: rec.Outcome}
	}
	// Compatibility clients can only execute after the host has authorized
	// and registered a specific target. Do not send host callback credentials.
	call := map[string]any{
		"type": "tool_call_request", "requestId": r.DispatchID, "operationId": r.OperationID,
		"completion": map[string]string{"toolCallId": r.ToolCallID},
		"timeout":    max(1, remaining.Milliseconds()),
		"toolCall":   map[string]any{"apiName": r.ToolName, "identifier": r.Identifier, "arguments": string(r.Arguments), "type": "tool"},
	}
	if r.DispatchContext != nil {
		call["dispatchContext"] = r.DispatchContext
	}
	sent := wait.deliver(func() bool {
		h.dispatches.Add(1)
		return send(s.ctx, s.socket, call) == nil
	})
	release()
	if !sent {
		return response{Result: rec.Outcome}
	}
	timeout := time.NewTimer(min(remaining, callTimeout))
	defer timeout.Stop()
	select {
	case result := <-wait.result:
		if ctx.Err() != nil {
			_ = h.detach(rec)
		}
		return response{Result: result}
	case <-s.ctx.Done():
	case <-ctx.Done():
	case <-timeout.C:
	}
	_ = h.detach(rec)
	return response{Result: rec.Outcome}
}
