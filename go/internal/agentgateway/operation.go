package agentgateway

import (
	"container/list"
	"crypto/sha256"
	"encoding/json"
	"slices"
	"strconv"
	"time"

	"github.com/coder/websocket"
)

type operation struct {
	Init
	status             string
	publisher          *websocket.Conn
	expires            time.Time
	seen               map[string][sha256.Size]byte
	seq                uint64
	history            []*list.Element
	completed          *list.Element
	bytes              int
	recipient          string
	projections        map[string]*operation
	revokedAt          map[string]int64
	viewEpoch, viewSeq uint64
}

// Track both per-operation and process-wide bounds. Each frame appears once,
// even with multiple windows and subscription retries.
type cache struct {
	order, completed list.List
	bytes            int
}
type entry struct {
	op   *operation
	data []byte
}

func (c *cache) append(op *operation, data []byte) {
	op.history = append(op.history, c.order.PushBack(entry{op, data}))
	op.bytes += len(data)
	c.bytes += len(data)
	for op.bytes > maxReplayBytes || len(op.history) > maxReplayEvents {
		c.dropFirst(op)
	}
	for c.bytes > maxCacheBytes {
		c.dropFirst(c.order.Front().Value.(entry).op)
	}
}

func (c *cache) dropFirst(op *operation) {
	record := c.order.Remove(op.history[0]).(entry)
	op.history[0] = nil
	op.history = op.history[1:]
	op.bytes -= len(record.data)
	c.bytes -= len(record.data)
}

func (c *cache) forget(op *operation) {
	for len(op.history) > 0 {
		c.dropFirst(op)
	}
	op.history = nil
}

// Keep only a bounded number of completed tails. Compacting a tail leaves
// its identity, revocations, view cursors, sequence and accepted digests
// intact. since() will report a gap for any unread or out-of-range cursor.
func (c *cache) complete(op *operation) {
	op.completed = c.completed.PushBack(op)
	if c.completed.Len() > maxOperations {
		c.discard(c.completed.Front().Value.(*operation))
	}
}

func (c *cache) discard(op *operation) {
	if op.completed != nil {
		c.completed.Remove(op.completed)
		op.completed = nil
	}
	c.forget(op)
	for _, projection := range op.projections {
		c.forget(projection)
	}
}

// Only a Worker may establish ownership. An early browser subscription can
// never claim an operation or observe its contents before this check.
func (init Init) valid() bool {
	return init.Epoch != 0 && init.Epoch <= 1<<53-1 && init.RouteVersion <= 1<<53-1 && validID(init.OperationID) && validID(init.StreamID) && validID(init.UserID) &&
		!slices.ContainsFunc([]string{init.TopicID, init.AgentID, init.ThreadID, init.GroupID, init.ParentOperationID, init.Scope}, func(id string) bool { return id != "" && !validID(id) })
}

func (s *Server) open(ws *websocket.Conn, init Init, cursors *viewCursors) string {
	if !init.valid() {
		return "invalid_init"
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if op := s.ops[init.OperationID]; op != nil {
		if op.UserID != init.UserID || op.TopicID != init.TopicID || op.AgentID != init.AgentID || op.Scope != init.Scope || op.RouteVersion != init.RouteVersion {
			return "identity_conflict"
		}
		if init.Epoch < op.Epoch || (init.Epoch == op.Epoch && init.StreamID != op.StreamID) {
			return "stale_publisher"
		}
		// Reattach for idempotent retries, even after a terminal ACK was
		// lost. Publishing a new event on a completed op is still rejected.
		op.Init = init
		op.publisher = ws
		// Take the snapshot in the same critical section as the writer
		// fence. A previous stream cannot advance these lanes afterwards.
		current := func(lane *operation) uint64 {
			if lane != nil && lane.viewEpoch == init.Epoch {
				return lane.viewSeq
			}
			return 0
		}
		if init.Scope == "visitor" {
			cursors.PublicViewSeq = current(op)
		} else {
			cursors.OwnerViewSeq = current(op)
			cursors.PublicViewSeq = current(op.projections["workspace"])
		}
		return ""
	}
	if len(s.ops) >= maxRetainedOperations {
		return "capacity"
	}
	op := &operation{Init: init, status: "running", publisher: ws, seen: make(map[string][sha256.Size]byte)}
	if init.Scope == "visitor" {
		op.recipient = "visitor"
	}
	s.ops[init.OperationID] = op
	s.lifecycle(op, op.status)
	for b := range s.subscribers[op.OperationID] {
		s.replayTo(b, op, b.subs[op.OperationID])
	}
	return ""
}

type streamEvent struct {
	OperationID string          `json:"operationId"`
	Type        string          `json:"type"`
	Data        json.RawMessage `json:"data"`
}

func terminalStatus(e streamEvent) string {
	if e.Type == "error" {
		return "error"
	}
	if e.Type != "agent_runtime_end" {
		return ""
	}
	var payload struct {
		Reason string `json:"reason"`
		Status string `json:"status"`
	}
	if json.Unmarshal(e.Data, &payload) != nil {
		return ""
	}
	switch {
	case payload.Status == "error" || payload.Reason == "error":
		return "error"
	case payload.Status == "interrupted" || payload.Reason == "interrupted":
		return "interrupted"
	default:
		return "completed"
	}
}

// Validate and project the frame once for both local and replicated delivery.
func prepare(init Init, f *frame) (view viewEvent, terminal string, code string) {
	var event streamEvent
	if !validID(f.EventID) || json.Unmarshal(f.Event, &event) != nil || event.Type == "" || event.Data == nil ||
		(event.OperationID != "" && event.OperationID != init.OperationID) {
		return view, terminal, "invalid_event"
	}
	terminal = terminalStatus(event)
	if (f.Type == "end") != (terminal != "") || event.Type == "agent_runtime_end" && terminal == "" {
		return view, terminal, "invalid_terminal"
	}
	// These are display events only. Execution, decisions and receipts
	// require a separate authenticated claim at the host.
	switch event.Type {
	case "turn_view":
		if event.OperationID != init.OperationID || json.Unmarshal(event.Data, &view) != nil || !view.valid(init, f.EventID) {
			return view, terminal, "invalid_view"
		}
	case "step_start", "stream_start", "stream_chunk", "stream_retry", "stream_end", "message_patch", "step_complete", "visible_output_end", "agent_runtime_end", "error", "tool_start", "tool_end", "tool_progress", "tool_approval_required", "tool_approval_resolved", "reasoning_start", "reasoning_end":
	default:
		return view, terminal, "unsupported_event"
	}
	if init.Scope == "visitor" {
		if terminal == "" && event.Type != "turn_view" {
			f.Event = visitorEvent(f.Event)
		} else if terminal == "" && view.Scope != "visitor" {
			return view, terminal, "invalid_visitor_event"
		}
		if terminal != "" {
			f.Event = encode(map[string]any{"operationId": init.OperationID, "type": "agent_runtime_end", "data": map[string]string{"status": terminal}})
		}
	}
	if event.Type == "turn_view" && (view.Scope == "visitor" || view.Scope == "workspace") {
		if (view.Scope == "visitor") != (init.Scope == "visitor") || !view.restricted(init) {
			return view, terminal, "invalid_restricted_view"
		}
		f.Event = encode(map[string]any{"operationId": init.OperationID, "type": "turn_view", "data": view})
	}
	return view, terminal, ""
}

func (s *Server) publish(ws *websocket.Conn, init Init, f frame) string {
	view, terminal, code := prepare(init, &f)
	if code != "" {
		return code
	}
	digest := sha256.Sum256(f.Event)
	s.mu.Lock()
	defer s.mu.Unlock()
	op := s.ops[init.OperationID]
	if op == nil || op.publisher != ws || op.Init != init {
		return "stale_publisher"
	}
	if old, ok := op.seen[f.EventID]; ok {
		if old != digest {
			return "event_conflict"
		}
		return ""
	}
	if op.status != "running" {
		return "already_ended"
	}
	if s.totalKeys >= maxKeys && terminal == "" {
		return "capacity"
	}
	target := op
	if view.Scope != "" {
		target = op.projection(view.Scope)
		if target == nil {
			return "scope_limit"
		}
		if view.Epoch == target.viewEpoch && view.ViewSeq <= target.viewSeq {
			return "stale_view"
		}
		target.viewEpoch, target.viewSeq = view.Epoch, view.ViewSeq
	}
	s.totalKeys++
	op.seen[f.EventID] = digest
	if terminal != "" {
		// After an in-memory gateway restart an old cursor may be ahead of
		// this instance's sequence. The mux would discard both numbered end
		// frames. A cursor-free terminal resume triggers a canonical reread.
		for b := range s.subscribers[op.OperationID] {
			projection := op
			if b.auth.Scope != "" && b.auth.Scope != op.recipient {
				projection = op.projections[b.auth.Scope]
			}
			if projection != nil && b.subs[op.OperationID].cursor > projection.seq {
				b.enqueue(encode(map[string]any{
					"type": "resume_complete", "operationId": op.OperationID, "gap": true, "status": terminal,
				}))
				s.unsub(b, op.OperationID)
			}
		}
	}
	s.broadcast(target, "agent_event", f.Event)
	if terminal != "" {
		op.status = terminal
		s.broadcast(op, "session_complete", nil)
		for _, p := range op.projections {
			p.status = terminal
			s.broadcast(p, "agent_event", encode(map[string]any{"type": "agent_runtime_end", "operationId": op.OperationID, "data": map[string]string{"status": terminal}}))
			s.broadcast(p, "session_complete", nil)
		}
		s.replay.complete(op)
		s.lifecycle(op, op.status)
		for b := range s.subscribers[op.OperationID] {
			s.unsub(b, op.OperationID)
		}
	}
	return ""
}

func (s *Server) broadcast(op *operation, kind string, event json.RawMessage) {
	op.seq++
	payload := encode(struct {
		Type        string          `json:"type"`
		OperationID string          `json:"operationId"`
		ID          string          `json:"id"`
		Event       json.RawMessage `json:"event,omitempty"`
	}{kind, op.OperationID, strconv.FormatUint(op.seq, 10), event})
	s.replay.append(op, payload)
	for b := range s.subscribers[op.OperationID] {
		if b.auth.Scope == op.recipient {
			b.enqueue(payload)
		}
	}
}

func (s *Server) lifecycle(op *operation, status string) {
	if op.Scope == "visitor" {
		return
	}
	meta := map[string]string{}
	for name, id := range map[string]string{
		"agentId": op.AgentID, "groupId": op.GroupID, "parentOperationId": op.ParentOperationID, "threadId": op.ThreadID, "topicId": op.TopicID,
	} {
		if id != "" {
			meta[name] = id
		}
	}
	data := encode(map[string]any{
		"type": "op_lifecycle", "operationId": op.OperationID, "status": status,
		"meta": meta, "at": time.Now().UnixMilli(),
	})
	for b := range s.users[op.UserID] {
		if b.auth.Scope == "" && !op.revoked(b) {
			b.enqueue(data)
		}
	}
}
