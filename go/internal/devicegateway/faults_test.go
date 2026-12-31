package devicegateway

import (
	"encoding/json"
	"testing"
)

func TestReplicaFailureRequiresNoJournalMigration(t *testing.T) {
	first, survivor := pair(t, nil)
	ws, req := first.device(t)
	done := make(chan Result, 1)
	go func() { v, _ := survivor.Dispatch(survivor.ctx, req); done <- v }()
	first.read(t, ws, "tool_call_request")
	_ = send(first.ctx, ws, envelope{Type: "tool_call_response", RequestID: req.DispatchID, Result: json.RawMessage(`{"success":true,"content":"done"}`)})
	if (<-done).Status != "completed" {
		t.Fatal("receipt not recorded")
	}
	first.close()
	_, reconnected := survivor.device(t)
	if got, err := survivor.Probe(survivor.ctx, req); err != nil || got.Status != "completed" {
		t.Fatal("lost receipt", err)
	}
	if _, err := survivor.Dispatch(survivor.ctx, reconnected); err == nil {
		t.Fatal("executed twice")
	}
	reconnected.DispatchID, reconnected.ToolCallID = "new-dispatch", "new-call"
	if _, fresh, err := survivor.reserve(&session{link: link{}.of(owner)}, reconnected); err != nil || !fresh {
		t.Fatal("surviving gateway cannot register new work", err)
	}
}

func TestReplicaTakeoverFencesOnlyThePhysicalSend(t *testing.T) {
	home, edge := pair(t, nil)
	_, req := edge.device(t)
	edge.mu.Lock()
	active := edge.online.best(owner)
	edge.mu.Unlock()
	first, ok := edge.fence(edge.ctx, active)
	if !ok {
		t.Fatal("first write not admitted")
	}
	second, ok := edge.fence(edge.ctx, active)
	if !ok {
		t.Fatal("independent action blocked")
	}
	first()
	if _, err := home.register(owner, nil, "test", json.RawMessage(`{}`), link{}); err == nil {
		t.Fatal("replaced an in-flight sender")
	}
	second()
	replacement, err := home.register(owner, nil, "test", json.RawMessage(`{}`), link{})
	if err != nil || replacement.SessionEpoch <= req.SessionEpoch {
		t.Fatal("takeover did not advance the lease", err)
	}
	if _, ok := edge.fence(edge.ctx, active); ok {
		t.Fatal("old sender reacquired the route")
	}
	if edge.current(active, true) {
		t.Fatal("stale lease renewed")
	}
	if _, err := edge.Dispatch(edge.ctx, req); err == nil {
		t.Fatal("stale command delivered")
	}
	if !home.current(replacement, true) {
		t.Fatal("stale cleanup erased the new owner")
	}
}
