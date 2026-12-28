package device

import (
	"encoding/json"
	"net/http"
	"sync/atomic"
	"testing"
	"time"
)

// A host that keeps failing must not receive the same receipt every second. A
// refused gateway token needs an operator, so it waits the longest from the start.
func TestReceiptRetryBacksOff(t *testing.T) {
	for name, test := range map[string]struct {
		status      int
		first, last time.Duration
	}{
		"fault":   {503, 750 * time.Millisecond, 5 * time.Minute},
		"refused": {401, 5 * time.Minute, 5 * time.Minute},
	} {
		t.Run(name, func(t *testing.T) {
			var status atomic.Int32
			status.Store(int32(test.status))
			f := start(t, setup(t, func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(int(status.Load())) }))
			ws, r := f.device(t)
			done := make(chan Result, 1)
			go func() { res, _ := f.Dispatch(f.ctx, r); done <- res }()
			f.read(t, ws, "tool_call_request")
			_ = send(f.ctx, ws, envelope{Type: "tool_call_response", RequestID: r.DispatchID, Result: json.RawMessage(`{"content":"started","success":true,"state":{"completionWatch":true}}`)})
			<-done
			if err := send(f.ctx, ws, envelope{Type: "tool_call_completion", OperationID: r.OperationID, ToolCallID: r.ToolCallID, Result: json.RawMessage(`{"success":true,"content":"done"}`)}); err != nil {
				t.Fatal(err)
			}
			if ack := f.read(t, ws, "tool_call_completion_ack"); ack["status"] != "retry" {
				t.Fatal(ack)
			}
			k := f.keys(r.Target)
			wait := func() time.Duration {
				due, err := f.db.ZScore(f.ctx, k.partition+"due", k.dispatch(r.DispatchID)).Result()
				if err != nil {
					t.Fatal(err)
				}
				return time.Until(time.UnixMilli(int64(due)))
			}
			near := func(got, want time.Duration) bool { return got <= want+50*time.Millisecond && got > want*3/5 }
			if got := wait(); !near(got, test.first) {
				t.Fatal("first retry", got)
			}
			rec, err := f.find(r.Target, r.DispatchID, r.OperationID, r.ToolCallID)
			if err != nil {
				t.Fatal(err)
			}
			for range 12 {
				if got := f.deliverNow(rec); got != "retry" {
					t.Fatal(got)
				}
			}
			if got := wait(); !near(got, test.last) {
				t.Fatal("later retry", got)
			}
			// The evidence is kept, so a recovered host still receives it.
			status.Store(204)
			if got := f.deliverNow(rec); got != "delivered" {
				t.Fatal(got)
			}
			if n := f.db.Exists(f.ctx, k.partition+"callbacks", k.partition+"due", k.partition+"leases", k.partition+"leased", k.partition+"retries").Val(); n != 0 {
				t.Fatal("left delivery state behind", n)
			}
		})
	}
}

// The one who delivered a result dies before it gives the lease back.
func TestADeliveredResultLeavesNoLease(t *testing.T) {
	f := start(t, setup(t, func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(503) }))
	ws, r := f.device(t)
	done := make(chan Result, 1)
	go func() { res, _ := f.Dispatch(f.ctx, r); done <- res }()
	f.read(t, ws, "tool_call_request")
	_ = send(f.ctx, ws, envelope{Type: "tool_call_response", RequestID: r.DispatchID, Result: json.RawMessage(`{"content":"started","success":true,"state":{"completionWatch":true}}`)})
	<-done
	_ = send(f.ctx, ws, envelope{Type: "tool_call_completion", OperationID: r.OperationID, ToolCallID: r.ToolCallID, Result: json.RawMessage(`{"success":true,"content":"done"}`)})
	f.read(t, ws, "tool_call_completion_ack")
	rec, err := f.find(r.Target, r.DispatchID, r.OperationID, r.ToolCallID)
	if err != nil {
		t.Fatal(err)
	}
	for range 7 {
		f.deliverNow(rec)
	}
	for tries, want := range map[int]int{8: 1, 9: 0} {
		if waiting, refused, err := Undelivered(f.ctx, f.db, f.cfg.DeploymentID, tries); err != nil || waiting != 1 || refused != want {
			t.Fatal(tries, waiting, refused, err)
		}
	}
	k := f.keys(r.Target)
	keys := []string{k.partition + "callbacks", k.partition + "due", k.partition + "leased", k.partition + "leases", k.partition + "retries"}
	if res, err := leaseReceipt.Run(f.ctx, f.db, keys, k.dispatch(r.DispatchID), "token", 60000).Slice(); err != nil || len(res) != 2 {
		t.Fatal(res, err)
	}
	if err := f.update(r.Target, r.DispatchID, func(r *record) error { r.Receipt = "delivered"; return nil }); err != nil {
		t.Fatal(err)
	}
	if n := f.db.Exists(f.ctx, keys...).Val(); n != 0 {
		t.Fatal("left delivery state behind", n)
	}
}
