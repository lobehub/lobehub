package agentgateway

import "context"

// A valid reconnect can arrive before the old TCP path has timed out. Count
// operation slots separately from the bounded number of WebSocket handshakes.
// All slot mutations use Server.mu. Remote I/O and cancellation stay outside.
type writerSlot struct {
	current, opening *writerLease
}

type writerLease struct {
	operationID string
	nonce       string
	stop        context.CancelFunc
	// edge is the opening it waits for, or waited for, when the edge has the run.
	edge *edgeOpen
}

func (s *Server) activateWriter(w *writerLease, id string, open func() string) string {
	if !validID(id) {
		return "invalid_init"
	}
	s.mu.Lock()
	slot := s.writers[id]
	if slot.opening != nil || slot.current == nil && len(s.writers) >= s.cfg.MaxPublishers {
		s.mu.Unlock()
		s.gate.overload.Add(1)
		return "capacity"
	}
	if s.writers == nil {
		s.writers = make(map[string]writerSlot)
	}
	w.operationID = id
	slot.opening = w
	s.writers[id] = slot
	s.mu.Unlock()

	// An invalid user, epoch, stream or route must never evict the true owner.
	// Serialize the ownership check per operation, including slow edge opens.
	code := open()
	s.mu.Lock()
	slot = s.writers[id]
	// The one that asked last, see joinOpening.
	heir := slot.opening
	slot.opening = nil
	prior := slot.current
	if code == "" {
		slot.current = heir
	}
	s.saveSlot(id, slot)
	s.mu.Unlock()
	if code == "" && prior != nil {
		prior.stop()
	}
	return code
}

// joinOpening gives an opening that still goes on to a connection that asks for the same run, and
// takes it from the one that asked before: a worker asks again only after it gave up. Without that
// it would be refused because of itself until the edge has answered. Any other identity is another
// owner and has to be checked by itself. Whoever joins has to wait for the end of the opening.
func (s *Server) joinOpening(w *writerLease, init Init) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	slot, ok := s.writers[init.OperationID]
	if !ok || slot.opening == nil || slot.opening.edge == nil || slot.opening.edge.init != init {
		return false
	}
	w.operationID, w.edge = init.OperationID, slot.opening.edge
	w.edge.joined++
	w.edge.last = w
	slot.opening = w
	s.writers[init.OperationID] = slot
	return true
}

// stopEdge ends the connection that has what an opening brought.
func (s *Server) stopEdge(id string, edge *edgeOpen) {
	s.mu.Lock()
	slot := s.writers[id]
	s.mu.Unlock()
	for _, w := range []*writerLease{slot.current, slot.opening} {
		if w != nil && w.edge == edge {
			w.stop()
		}
	}
}

func (s *Server) saveSlot(id string, slot writerSlot) {
	if slot.current == nil && slot.opening == nil {
		delete(s.writers, id)
	} else {
		s.writers[id] = slot
	}
}

func (s *Server) releaseWriter(w *writerLease) {
	w.stop()
	if w.operationID == "" {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	slot := s.writers[w.operationID]
	if slot.current == w {
		slot.current = nil
		s.saveSlot(w.operationID, slot)
	}
}

// A delayed Redis notification can only cancel the exact publisher it
// displaced, even when another takeover has already finished. The Lua
// publisher check still fences writes if a notification was missed.
func (s *Server) retireWriter(id, nonce string) {
	if nonce == "" {
		return
	}
	s.mu.Lock()
	slot := s.writers[id]
	s.mu.Unlock()
	for _, w := range []*writerLease{slot.current, slot.opening} {
		if w != nil && w.nonce == nonce {
			w.stop()
		}
	}
}
