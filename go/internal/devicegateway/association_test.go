package devicegateway

import (
	"encoding/json"
	"net/http"
	"sync/atomic"
	"testing"
	"time"
)

func TestCompletionAloneReleasesPendingRPC(t *testing.T) {
	entered, allow := make(chan struct{}), make(chan struct{})
	cfg := setup(t, func(w http.ResponseWriter, r *http.Request) {
		close(entered)
		select {
		case <-allow:
		case <-r.Context().Done():
		}
		w.WriteHeader(204)
	})
	f := start(t, cfg)
	t.Cleanup(func() { close(allow) })
	ws, r := f.device(t)
	done := make(chan Result, 1)
	go func() { got, _ := f.Dispatch(f.ctx, r); done <- got }()
	f.read(t, ws, "tool_call_request")
	event := envelope{Type: "tool_call_completion", OperationID: r.OperationID, ToolCallID: r.ToolCallID, Result: json.RawMessage(`{"success":true,"content":"final"}`)}
	if err := send(f.ctx, ws, event); err != nil {
		t.Fatal(err)
	}
	select {
	case <-entered:
	case <-time.After(2 * time.Second):
		t.Fatal("missing callback")
	}
	select {
	case result := <-done:
		if string(result.Result) != string(event.Result) || result.Status != "completed" || f.Stats().Pending != 0 {
			t.Fatal(result)
		}
	case <-time.After(time.Second):
		t.Fatal("worker held open after receipt was recorded")
	}
}

func TestReplicaDispatchResultBoundToTarget(t *testing.T) {
	home, edge := pair(t, nil)
	other := owner
	other.WorkspaceID = "team"
	a, first := edge.device(t)
	b := edge.dial(t, "/ws?workspaceId="+other.WorkspaceID+"&deviceId=laptop", "")
	if err := send(edge.ctx, b, envelope{Type: "auth", TokenType: "jwt", Token: edge.ticket(t, other, "")}); err != nil {
		t.Fatal(err)
	}
	second := first
	second.Target = other
	second.OperationID = "other"
	second.SessionEpoch = uint64(edge.read(t, b, "auth_success")["sessionEpoch"].(float64))
	done := make(chan Result, 1)
	run := func(r Request) { res, _ := home.Dispatch(home.ctx, r); done <- res }
	go run(first)
	edge.read(t, a, "tool_call_request")
	reply := envelope{Type: "tool_call_response", RequestID: first.DispatchID, Result: json.RawMessage(`{"success":true,"content":"first"}`)}
	if err := send(edge.ctx, a, reply); err != nil {
		t.Fatal(err)
	}
	if got := <-done; string(got.Result) != string(reply.Result) {
		t.Fatal(got)
	}
	// A different device can already hold this dispatch ID under another
	// principal. The late first result must not complete that caller's RPC.
	go run(second)
	edge.read(t, b, "tool_call_request")
	if err := send(edge.ctx, a, reply); err != nil {
		t.Fatal(err)
	}
	if err := send(edge.ctx, a, envelope{Type: "heartbeat"}); err != nil {
		t.Fatal(err)
	}
	edge.read(t, a, "heartbeat_ack")
	reply.Result = json.RawMessage(`{"success":true,"content":"second"}`)
	if err := send(edge.ctx, b, reply); err != nil {
		t.Fatal(err)
	}
	if got := <-done; string(got.Result) != string(reply.Result) {
		t.Fatal("result crossed a workspace boundary")
	}
}

func TestRollbackReadsOnlyOriginalDispatch(t *testing.T) {
	var count atomic.Int32
	cfg := setup(t, func(w http.ResponseWriter, r *http.Request) {
		var payload Request
		if json.NewDecoder(r.Body).Decode(&payload) != nil || payload.Target != owner || payload.ActionID != "act" || payload.DispatchID != "disp" || payload.OperationID != "op" || payload.ToolCallID != "tool" {
			t.Error("callback did not use the original identity")
		}
		count.Add(1)
		w.WriteHeader(204)
	})
	cfg.RouteVersion = 2
	first := start(t, cfg)
	ws, r := first.device(t)
	r.RouteVersion = 2
	done := make(chan Result, 1)
	go func() { res, _ := first.Dispatch(first.ctx, r); done <- res }()
	first.read(t, ws, "tool_call_request")
	if err := send(first.ctx, ws, envelope{Type: "tool_call_response", RequestID: r.DispatchID, Result: json.RawMessage(`{"success":true,"content":"","state":{"completionWatch":true}}`)}); err != nil {
		t.Fatal(err)
	}
	if got := <-done; got.Status != "pending" || first.Stats().Dispatches != 1 {
		t.Fatal(got)
	}
	first.close()
	cfg.RouteVersion = 3
	restarted := start(t, cfg)
	reconnected, _ := restarted.device(t)
	if _, err := restarted.Dispatch(restarted.ctx, r); err == nil {
		t.Fatal("old execution authority accepted")
	}
	// For recovery the worker retains identifiers, never raw tool arguments.
	r.Arguments, r.CapabilitiesHash, r.ToolName, r.Identifier, r.DeadlineMS = nil, "", "", "", 0
	changed := r
	changed.RouteVersion = 1
	if _, err := restarted.Probe(restarted.ctx, changed); err == nil {
		t.Fatal("different route matched evidence")
	}
	if got, err := restarted.Probe(restarted.ctx, r); err != nil || got.Status != "pending" {
		t.Fatal(got, err)
	}
	for range 2 {
		err := send(restarted.ctx, reconnected, envelope{Type: "tool_call_completion", OperationID: r.OperationID, ToolCallID: r.ToolCallID, Result: json.RawMessage(`{"success":true,"content":"final"}`)})
		if err != nil {
			t.Fatal(err)
		}
		if ack := restarted.read(t, reconnected, "tool_call_completion_ack"); ack["status"] != "delivered" {
			t.Fatal(ack)
		}
	}
	if got, err := restarted.Probe(restarted.ctx, r); err != nil || got.Status != "completed" {
		t.Fatal(got, err)
	}
	if count.Load() != 1 || restarted.Stats().Dispatches != 0 {
		t.Fatal("duplicate execution or receipt")
	}
}
