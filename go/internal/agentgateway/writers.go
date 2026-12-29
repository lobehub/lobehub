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
	slot.opening = nil
	prior := slot.current
	if code == "" {
		slot.current = w
	}
	s.saveSlot(id, slot)
	s.mu.Unlock()
	if code == "" && prior != nil {
		prior.stop()
	}
	return code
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
