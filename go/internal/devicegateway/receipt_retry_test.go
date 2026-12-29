package devicegateway

import (
	"encoding/json"
	"net/http"
	"sync/atomic"
	"testing"
	"time"

	"github.com/redis/go-redis/v9"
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
				due, err := f.db.ZScore(f.ctx, lateResults(f.db, f.cfg.DeploymentID).Key("due"), k.late(r.DispatchID)).Result()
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
			if leftLate(f.Hub, k.late(r.DispatchID)) {
				t.Fatal("left delivery state behind")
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
	late := f.keys(r.Target).late(r.DispatchID)
	if res, err := lateResults(f.db, f.cfg.DeploymentID).Run(f.ctx, leaseReceipt, []string{late}, late, "token", 60000, true); err != nil || res == nil {
		t.Fatal(res, err)
	}
	if err := f.update(r.Target, r.DispatchID, func(r *record) error { r.Receipt = "delivered"; return nil }); err != nil {
		t.Fatal(err)
	}
	if leftLate(f.Hub, late) {
		t.Fatal("left delivery state behind")
	}
}

// leftLate reports whether anything of a late result is still there.
func leftLate(h *Hub, late string) bool {
	return h.db.Exists(h.ctx, late).Val() != 0 || h.db.ZScore(h.ctx, lateResults(h.db, h.cfg.DeploymentID).Key("due"), late).Err() == nil
}

// A gateway dies between the steps that record a late result and those that
// remove it. What it leaves must be delivered or go away by itself.
func TestLateResultsSurviveEveryStep(t *testing.T) {
	var sent atomic.Int32
	f := start(t, setup(t, func(w http.ResponseWriter, _ *http.Request) { sent.Add(1); w.WriteHeader(204) }))
	lists := lateResults(f.db, f.cfg.DeploymentID)
	past := func(late string) redis.Z {
		return redis.Z{Score: float64(time.Now().Add(-time.Second).UnixMilli()), Member: late}
	}
	gone := func(late string) {
		t.Helper()
		for end := time.Now().Add(10 * time.Second); leftLate(f.Hub, late); time.Sleep(20 * time.Millisecond) {
			if time.Now().After(end) {
				t.Fatal("a late result was left behind")
			}
		}
	}
	target := Target{UserID: "user", DeviceID: "a:{b}"}
	rec := record{Request: Request{Target: target, DispatchID: "d", OperationID: "op", ToolCallID: "call"}, Outcome: Result{Status: "completed", Result: json.RawMessage(`{"success":true}`)}}
	raw, _ := json.Marshal(rec)
	late := f.keys(target).late("d")

	// Expected and never recorded.
	f.db.ZAdd(f.ctx, lists.Key("due"), past(late))
	gone(late)
	if sent.Load() != 0 {
		t.Fatal("sent a result that nobody recorded")
	}
	// Recorded, but the list still has the time when it was expected.
	at := time.Now().Add(-time.Second).UnixMilli()
	f.db.HSet(f.ctx, late, "result", raw, "at:due", at)
	if err := expectLate(f.ctx, lists, late); err != nil {
		t.Fatal(err)
	}
	if waiting, _, err := Undelivered(f.ctx, f.db, f.cfg.DeploymentID, 1); err != nil || waiting > 1 {
		t.Fatal(waiting, err)
	}
	gone(late)
	if sent.Load() != 1 {
		t.Fatal("a recorded result was sent", sent.Load(), "times")
	}
	// Removed, but still listed.
	f.db.ZAdd(f.ctx, lists.Key("due"), past(late))
	gone(late)
	if sent.Load() != 1 {
		t.Fatal("sent a delivered result again")
	}
}

// The client chooses the ID of its device.
func TestDevicesNeverShareAKey(t *testing.T) {
	seen := map[string]Target{}
	h := &Hub{cfg: Config{DeploymentID: "d"}}
	for _, target := range []Target{{"u", "", "a"}, {"u", "a", ""}, {"u:a", "", ""}, {"u", "", "a}:state"}, {"u", "", "{a}"}, {"u", "", "%7Ba%7D"}, {"u", "", "a:late"}} {
		for _, key := range []string{h.keys(target).state(), h.keys(target).late("x"), h.keys(target).dispatch("late:x")} {
			if other, twice := seen[key]; twice {
				t.Fatal(key, "belongs to", other, "and", target)
			}
			seen[key] = target
		}
	}
}
