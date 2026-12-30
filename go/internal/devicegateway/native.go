package devicegateway

import (
	"encoding/json"
	"net/http"
	"strconv"
	"time"

	"github.com/lobehub/lobehub/go/pkg/verify"
)

// Offers carry no authority and no executable arguments. A native device must
// claim the exact action with the host. Reconnects can only probe old actions.
type task struct {
	Kind        string `json:"type"`
	Seq         uint64 `json:"seq"`
	OperationID string `json:"operationId"`
	ToolCallID  string `json:"toolCallId"`
	ActionID    string `json:"actionId"`
	DispatchID  string `json:"dispatchId"`
	Deadline    int64  `json:"deadlineMs"`
}

// maxQueue is how many tasks wait for a native device to confirm them.
const maxQueue = 128

func (h *Hub) offer(s *session, r Request, kind string) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	if s.ctx.Err() != nil || !h.online.has(s) || len(s.queue) >= maxQueue {
		return false
	}
	s.serial++
	s.queue = append(s.queue, task{kind, s.serial, r.OperationID, r.ToolCallID, r.ActionID, r.DispatchID, r.DeadlineMS})
	select {
	case s.signal <- struct{}{}:
	default:
	}
	return true
}

func (h *Hub) newSession(w http.ResponseWriter, r *http.Request) {
	kind := verify.DeviceTicket
	switch r.URL.Query().Get("mode") {
	case "":
	case "canonical":
		kind = verify.CanonicalDeviceTicket
	default:
		http.Error(w, "unauthorized", 401)
		return
	}
	c, err := h.verify(r.Context(), bearer(r), kind)
	if err != nil {
		refuse(w, r, err)
		return
	}
	if r.PathValue("id") != c.DeviceID {
		http.Error(w, "unauthorized", 401)
		return
	}
	var body struct {
		Platform     string          `json:"platform"`
		Version      int             `json:"version"`
		Capabilities json.RawMessage `json:"capabilities"`
	}
	if json.NewDecoder(r.Body).Decode(&body) != nil || body.Version != 1 || fileVersionCapable(body.Capabilities) {
		http.Error(w, "unsupported protocol", 400)
		return
	}
	s, err := h.registerWithOwner(c.target(), c.ownerKey(), nil, body.Platform, body.Capabilities, link{})
	if err != nil {
		http.Error(w, "session unavailable", 503)
		return
	}
	pending, err := h.unresolved(s)
	if err != nil {
		h.mu.Lock()
		h.remove(s)
		h.mu.Unlock()
		http.Error(w, "recovery unavailable", 503)
		return
	}
	for _, rec := range pending {
		h.offer(s, rec, "probe")
	}
	answer(w, 201, map[string]any{"sessionId": s.id, "sessionEpoch": s.SessionEpoch, "heartbeatMs": lease.Milliseconds() / 3, "leaseMs": lease.Milliseconds()})
}

// Session IDs are high-entropy bearer credentials and never appear in URLs.
func (h *Hub) authorized(w http.ResponseWriter, r *http.Request) *session {
	epoch, err := strconv.ParseUint(r.Header.Get("X-Session-Epoch"), 10, 64)
	h.mu.Lock()
	s := h.native[bearer(r)]
	valid := err == nil && s != nil && s.DeviceID == r.PathValue("id") && s.SessionEpoch == epoch && time.Now().Before(s.until)
	h.mu.Unlock()
	if !valid || !h.current(s, false) {
		http.Error(w, "stale session", 401)
		return nil
	}
	return s
}

func (h *Hub) nativeHeartbeat(w http.ResponseWriter, r *http.Request) {
	s := h.authorized(w, r)
	if s == nil {
		return
	}
	if !h.current(s, true) {
		http.Error(w, "stale session", 409)
		return
	}
	h.mu.Lock()
	current := h.online.has(s)
	if current {
		s.until = time.Now().Add(lease)
	}
	h.mu.Unlock()
	if !current {
		http.Error(w, "stale session", 409)
		return
	}
	w.WriteHeader(204)
}

func (h *Hub) nativeTasks(w http.ResponseWriter, r *http.Request) {
	s := h.authorized(w, r)
	if s == nil {
		return
	}
	var after uint64
	if raw := r.URL.Query().Get("after"); raw != "" {
		var err error
		after, err = strconv.ParseUint(raw, 10, 64)
		if err != nil {
			http.Error(w, "invalid cursor", 400)
			return
		}
	}
	h.mu.Lock()
	if s.listening || after > s.serial || after < s.serial-uint64(len(s.queue)) {
		h.mu.Unlock()
		http.Error(w, "stale cursor or duplicate reader", 409)
		return
	}
	s.listening = true
	s.queue = s.queue[after-(s.serial-uint64(len(s.queue))):]
	h.mu.Unlock()
	defer func() { h.mu.Lock(); s.listening = false; h.mu.Unlock() }()
	w.Header().Set("Content-Type", "application/x-ndjson")
	stream := http.NewResponseController(w)
	if stream.Flush() != nil {
		return
	}
	once := r.URL.Query().Get("poll") == "1"
	tick := time.NewTicker(20 * time.Second)
	defer tick.Stop()
	encoder := json.NewEncoder(w)
	for {
		h.mu.Lock()
		offset := after - (s.serial - uint64(len(s.queue)))
		tasks := append([]task(nil), s.queue[offset:]...)
		h.mu.Unlock()
		if s.ctx.Err() != nil {
			return
		}
		if len(tasks) > 0 {
			if !h.current(s, false) {
				return
			}
			_ = stream.SetWriteDeadline(time.Now().Add(handshakeTimeout))
			for _, t := range tasks {
				if encoder.Encode(t) != nil {
					return
				}
				after = t.Seq
			}
			// Only the next request tells what arrived. Without an end of the
			// stream the queue would run full while the device reads.
			h.mu.Lock()
			full := after-(s.serial-uint64(len(s.queue))) >= maxQueue/2
			h.mu.Unlock()
			if stream.Flush() != nil || once || full {
				return
			}
			_ = stream.SetWriteDeadline(time.Time{})
		}
		select {
		case <-s.ctx.Done():
			return
		case <-r.Context().Done():
			return
		case <-s.signal:
		case <-tick.C:
			_ = stream.SetWriteDeadline(time.Now().Add(handshakeTimeout))
			if encoder.Encode(map[string]string{"type": "heartbeat"}) != nil || stream.Flush() != nil || once {
				return
			}
			_ = stream.SetWriteDeadline(time.Time{})
		}
	}
}

func (h *Hub) nativeProgress(w http.ResponseWriter, r *http.Request) {
	s := h.authorized(w, r)
	if s == nil {
		return
	}
	var msg struct {
		DispatchID  string `json:"dispatchId"`
		ActionID    string `json:"actionId"`
		ProgressSeq uint64 `json:"progressSeq"`
		Progress    string `json:"progress"`
	}
	if json.NewDecoder(r.Body).Decode(&msg) != nil || !validID(msg.DispatchID) || msg.ProgressSeq == 0 || len(msg.Progress) > 4096 {
		http.Error(w, "invalid progress", 400)
		return
	}
	if h.update(s.Target, msg.DispatchID, func(rec *record) error {
		if rec.Target != s.Target || rec.SessionEpoch != s.SessionEpoch || rec.ActionID != msg.ActionID || rec.Outcome.Status == "completed" || rec.Identifier == DelegatedNamespace || s.ctx.Err() != nil {
			return errConflict
		}
		if msg.ProgressSeq > rec.Outcome.ProgressSeq {
			rec.Outcome = Result{Status: "pending", ProgressSeq: msg.ProgressSeq, Progress: msg.Progress}
		}
		return nil
	}) != nil {
		http.Error(w, "stale action", 409)
		return
	}
	w.WriteHeader(204)
}

func (h *Hub) nativeReceipt(w http.ResponseWriter, r *http.Request) {
	s := h.authorized(w, r)
	if s == nil {
		return
	}
	var body struct {
		envelope
		DispatchID string `json:"dispatchId"`
	}
	if json.NewDecoder(r.Body).Decode(&body) != nil || !validID(body.DispatchID) {
		http.Error(w, "invalid receipt", 400)
		return
	}
	body.RequestID = body.DispatchID
	status := h.complete(s, body.envelope)
	code := map[string]int{"delivered": 200, "retry": 503, "rejected": 409}[status]
	answer(w, code, map[string]string{"status": status})
}
