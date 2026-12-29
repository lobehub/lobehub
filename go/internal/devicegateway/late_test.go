package devicegateway

import (
	"context"
	"encoding/json"
	"net/http"
	"sync/atomic"
	"testing"
	"time"
)

func TestStopBeforeFirstDispatchWrite(t *testing.T) {
	wait := &dispatchWait{result: make(chan Result, 1)}
	wait.stop(Result{Status: "unknown"})
	attempts := 0
	if wait.deliver(func() bool { attempts++; return true }) || attempts != 0 {
		t.Fatal("cancelled reservation was written to the device")
	}
	if got := <-wait.result; got.Status != "unknown" || got.Result != nil {
		t.Fatal("cancelled reservation claimed a result")
	}
}

func TestLateSyncReceipt(t *testing.T) {
	for _, mode := range []string{"stop-first", "result-first", "disconnect", "timeout", "replicas", "restart", "rejected"} {
		t.Run(mode, func(t *testing.T) {
			var callbacks atomic.Int32
			retry := make(chan struct{}, 2)
			handler := func(w http.ResponseWriter, r *http.Request) {
				var body struct {
					Request
					Engine string
					Result json.RawMessage
				}
				if json.NewDecoder(r.Body).Decode(&body) != nil || r.Method != "POST" ||
					r.URL.Path != "/api/agent/device-tool-completion" || body.Engine != "go-v1" ||
					body.Target != owner || body.ActionID != "act" || body.DispatchID != "disp" ||
					body.OperationID != "op" || body.ToolCallID != "tool" ||
					string(body.Result) != `{"success":true,"content":"late"}` || body.Arguments != nil {
					t.Error("late evidence not bound to original dispatch")
				}
				attempt := callbacks.Add(1)
				if mode == "restart" && attempt == 1 {
					w.WriteHeader(503)
					retry <- struct{}{}
					return
				}
				if mode == "rejected" {
					w.WriteHeader(403)
					return
				}
				w.WriteHeader(204)
			}
			cfg := setup(t, handler)
			var caller, edge *fixture
			if mode == "replicas" {
				caller, edge = pair(t, handler)
			} else {
				caller = start(t, cfg)
				edge = caller
			}
			ws, r := edge.device(t)
			if mode == "timeout" {
				r.DeadlineMS = time.Now().Add(400 * time.Millisecond).UnixMilli()
			}
			ctx, stop := context.WithCancel(caller.ctx)
			defer stop()
			done := make(chan Result, 1)
			go func() { got, _ := caller.Dispatch(ctx, r); done <- got }()
			edge.read(t, ws, "tool_call_request")
			if mode == "stop-first" {
				placeholder := envelope{Type: "tool_call_completion", OperationID: r.OperationID, ToolCallID: r.ToolCallID, Result: json.RawMessage(`{"success":true,"content":"","state":{"completionWatch":true}}`)}
				if err := send(edge.ctx, ws, placeholder); err != nil {
					t.Fatal(err)
				}
				if ack := edge.read(t, ws, "tool_call_completion_ack"); ack["status"] != "rejected" || callbacks.Load() != 0 {
					t.Fatal("progress was recorded as a receipt")
				}
			}
			late := envelope{Type: "tool_call_response", RequestID: r.DispatchID, OperationID: "untrusted", ToolCallID: "untrusted", Result: json.RawMessage(`{"success":true,"content":"late"}`)}
			switch mode {
			case "disconnect", "timeout":
				if mode == "disconnect" {
					stop()
				}
				if got := <-done; got.Status != "unknown" {
					t.Fatal("invented evidence")
				}
				// Until the gateway notices that the caller left, a result
				// is its answer, and the caller has to ask for it.
				for end := time.Now().Add(5 * time.Second); ; time.Sleep(5 * time.Millisecond) {
					rec, err := caller.find(r.Target, r.DispatchID, r.OperationID, r.ToolCallID)
					if err == nil && rec.Detached {
						break
					}
					if time.Now().After(end) {
						t.Fatal("the gateway did not notice that nobody waits", err)
					}
				}
			case "result-first":
				if err := send(edge.ctx, ws, late); err != nil {
					t.Fatal(err)
				}
				if got := <-done; got.Status != "completed" || callbacks.Load() != 0 {
					t.Fatal("normal dispatch unexpectedly required callback")
				}
				if got, err := caller.Cancel(caller.ctx, r); err != nil || got.Status != "completed" {
					t.Fatal("missing raced result", err)
				}
			default:
				wrong := r
				wrong.ActionID = "other"
				if _, err := caller.Cancel(caller.ctx, wrong); err == nil {
					t.Fatal("accepted forged cancellation")
				}
				if edge.Stats().Pending != 1 {
					t.Fatal("wrong cancellation released a pending dispatch")
				}
				if got, err := caller.Cancel(caller.ctx, r); err != nil || got.Status != "unknown" {
					t.Fatal("cancel became receipt", err)
				}
				if edge.read(t, ws, "tool_call_cancel")["requestId"] != r.DispatchID {
					t.Fatal("cancel id")
				}
				select {
				case got := <-done:
					if got.Status != "unknown" {
						t.Fatal("cancel fabricated a terminal result", got.Status)
					}
				case <-time.After(time.Second):
					t.Fatal("cancel left a synchronous request waiting for a late reply")
				}
				if edge.Stats().Pending != 0 {
					t.Fatal("cancel left the request registered as active")
				}
			}
			if mode != "result-first" {
				if err := send(edge.ctx, ws, late); err != nil {
					t.Fatal(err)
				}
			}
			want := int32(1)
			if mode == "restart" {
				select {
				case <-retry:
				case <-time.After(2 * time.Second):
					t.Fatal("no late receipt")
				}
				caller.close()
				caller = start(t, cfg)
				want++
			}
			expected := "delivered"
			if mode == "rejected" {
				expected = "rejected"
			}
			until := time.Now().Add(2 * time.Second)
			for {
				rec, err := caller.find(owner, r.DispatchID, r.OperationID, r.ToolCallID)
				if err == nil && rec.Receipt == expected && rec.Outcome.Status == "completed" {
					break
				}
				if time.Now().After(until) {
					t.Fatalf("missing late receipt status=%q receipt=%q callbacks=%d err=%v", rec.Outcome.Status, rec.Receipt, callbacks.Load(), err)
				}
				time.Sleep(10 * time.Millisecond)
			}
			if mode != "restart" {
				late.Result = json.RawMessage(`{"success":true,"content":"forged"}`)
				if err := send(edge.ctx, ws, late); err != nil {
					t.Fatal(err)
				}
				if err := send(edge.ctx, ws, envelope{Type: "heartbeat"}); err != nil {
					t.Fatal(err)
				}
				edge.read(t, ws, "heartbeat_ack")
				if got, err := caller.Probe(caller.ctx, r); err != nil || string(got.Result) != `{"success":true,"content":"late"}` {
					t.Fatal("evidence replaced", err)
				}
			}
			if callbacks.Load() != want || edge.Stats().Dispatches != 1 {
				t.Fatal("repeated receipt or dispatch", callbacks.Load())
			}
		})
	}
}
