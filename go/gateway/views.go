package gateway

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/json"
	"net/http"
	"time"

	"github.com/lobehub/lobehub/go/agent/js"
	"github.com/lobehub/lobehub/go/agent/redact"
)

// viewSeq belongs to a signed authorization scope. It is independent of the
// short-lived numeric cursor used by the existing browser mux.
type viewEvent struct {
	Scope         string          `json:"scope"`
	Turn          string          `json:"turn"`
	Generation    uint64          `json:"generation"`
	Epoch         uint64          `json:"epoch"`
	ViewSeq       uint64          `json:"viewSeq"`
	EventID       string          `json:"eventId"`
	BaseRev       uint64          `json:"baseRev"`
	Entity        string          `json:"entity"`
	EntityVersion uint64          `json:"entityVersion"`
	Kind          string          `json:"kind"`
	Payload       json.RawMessage `json:"payload"`
}

func (v viewEvent) valid(init Init, key string) bool {
	return validID(v.Scope) && validID(v.Turn) && v.Generation > 0 && v.Epoch == init.Epoch && v.ViewSeq > 0 && v.ViewSeq <= 1<<53-1 && v.EventID == key &&
		validID(v.Entity) && validID(v.Kind) && v.Payload != nil
}

// Rebuild restricted frames from a small allowlist. A projection cannot
// smuggle owner-only data into a replay window through extension fields.
func (v *viewEvent) restricted(init Init) bool {
	var p struct {
		Status   string `json:"status"`
		Revision uint64 `json:"historyRev"`
	}
	if v.Turn != init.OperationID || json.Unmarshal(v.Payload, &p) != nil {
		return false
	}
	v.Entity = init.OperationID
	switch v.Kind {
	case "history.committed":
		v.Payload = encode(map[string]uint64{"historyRev": p.Revision})
	case "turn.updated", "result.available":
		switch p.Status {
		case "running", "waiting", "done", "error", "interrupted":
		default:
			return false
		}
		v.Payload = encode(map[string]string{"status": p.Status})
	default:
		return false
	}
	return true
}

// visitorEvent is an event as someone may see it who uses a shared agent: all
// of it, without what the agent runs on and costs its owner.
func visitorEvent(event json.RawMessage) json.RawMessage {
	parsed, err := js.Parse(string(event))
	if err != nil {
		return encode(map[string]any{})
	}
	all, shown := js.AsObject(parsed), js.Obj()
	for _, key := range []string{"type", "operationId", "stepIndex", "timestamp"} {
		if all.Has(key) {
			shown.Set(key, all.Get(key))
		}
	}
	return js.Stringify(shown.Set("data", redact.Redact(all.Get("data"))))
}

func (op *operation) projection(scope string) *operation {
	if scope == op.Scope || op.Scope == "" && scope == "owner" {
		return op
	}
	if p := op.projections[scope]; p != nil {
		return p
	}
	if len(op.projections) >= 32 {
		return nil
	}
	if op.projections == nil {
		op.projections = map[string]*operation{}
	}
	p := &operation{Init: op.Init, status: op.status, recipient: scope}
	op.projections[scope] = p
	return p
}

func (op *operation) revoked(b *browser) bool {
	cutoff, ok := op.revokedAt[b.userID]
	return ok && (b.auth.IssuedAt == nil || b.auth.IssuedAt.Unix() <= cutoff)
}

// Revoke detaches a subject and fences replay of previously issued tickets.
// The host is still responsible for checking access on every ticket refresh.
func (s *Server) revoke(w http.ResponseWriter, r *http.Request) {
	if r.Header.Get("Origin") != "" || subtle.ConstantTimeCompare([]byte("Bearer "+s.cfg.ServiceToken), []byte(r.Header.Get("Authorization"))) != 1 {
		http.Error(w, "unauthorized", 401)
		return
	}
	var req struct {
		OperationID string `json:"operationId"`
		UserID      string `json:"userId"`
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&req) != nil || !validID(req.OperationID) || !validID(req.UserID) {
		http.Error(w, "invalid revocation", 400)
		return
	}
	if s.agentPeer != nil {
		stream, err := s.agentPeer.Acquire(req.OperationID, req.UserID, rand.Text(), 1)
		if err != nil {
			http.Error(w, "revocation unavailable", 503)
			return
		}
		defer stream.Close()
		ctx, stop := context.WithTimeout(r.Context(), writeTimeout)
		defer stop()
		var result struct {
			Revoked bool `json:"revoked"`
		}
		body := map[string]any{"operationId": req.OperationID, "userId": req.UserID, "cutoff": time.Now().Unix()}
		if err = stream.Call(ctx, "revoke", body, &result); err != nil || !result.Revoked {
			http.Error(w, "revocation unavailable", 503)
			return
		}
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if s.cluster != nil {
		v, err := s.cluster.tail(r.Context(), req.OperationID, "", "revoke", fingerprint(req.UserID), time.Now().Unix()).Text()
		switch {
		case err != nil || v == "capacity":
			http.Error(w, "revocation unavailable", 503)
		case v == "missing":
			http.NotFound(w, r)
		default:
			s.cluster.notify(r.Context(), notice{ID: req.OperationID, Kind: "revoked"})
			w.WriteHeader(http.StatusNoContent)
		}
		return
	}
	s.mu.Lock()
	op := s.ops[req.OperationID]
	if op == nil {
		s.mu.Unlock()
		http.NotFound(w, r)
		return
	}
	if op.revokedAt == nil {
		op.revokedAt = map[string]int64{}
	}
	if _, exists := op.revokedAt[req.UserID]; !exists && len(op.revokedAt) >= 4096 {
		s.mu.Unlock()
		http.Error(w, "revocation capacity", 503)
		return
	}
	op.revokedAt[req.UserID] = time.Now().Unix()
	for b := range s.subscribers[req.OperationID] {
		if b.userID == req.UserID {
			s.reject(b, req.OperationID, "forbidden")
			b.finishRejection()
		}
	}
	s.mu.Unlock()
	w.WriteHeader(http.StatusNoContent)
}
