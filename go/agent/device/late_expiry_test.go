package device

import (
	"encoding/json"
	"net/http"
	"testing"
	"time"
)

// Somebody looks after a late result as long as it waits. One that is on no list
// any more goes away by itself.
func TestALateResultDoesNotStayForever(t *testing.T) {
	f := start(t, setup(t, func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(503) }))
	target := Target{UserID: "user", DeviceID: "device"}
	k := f.keys(target)
	rec := record{Request: Request{Target: target, DispatchID: "d", OperationID: "op", ToolCallID: "call"}, Detached: true, Outcome: Result{Status: "pending"}}
	raw, _ := json.Marshal(rec)
	f.db.Set(f.ctx, k.dispatch("d"), raw, time.Hour)
	if err := f.update(target, "d", func(r *record) error {
		r.Outcome = Result{Status: "completed", Result: json.RawMessage(`{"success":true}`)}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	late := k.late("d")
	expires := func(when string) {
		t.Helper()
		if ttl := f.db.PTTL(f.ctx, late).Val(); ttl <= lateLife-time.Minute || ttl > lateLife {
			t.Fatalf("%s: it lasts %s", when, ttl)
		}
	}
	expires("recorded")
	f.db.PExpire(f.ctx, late, time.Hour)
	if state, ok := f.deliverReceipt(late, true); state != "retry" || !ok {
		// The hub was faster, and has it now.
		time.Sleep(100 * time.Millisecond)
	}
	expires("refused by the host")
	f.db.PExpire(f.ctx, late, time.Hour)
	if waiting, _, err := Undelivered(f.ctx, f.db, f.cfg.DeploymentID, 1); err != nil || waiting != 1 {
		t.Fatal(waiting, err)
	}
	expires("seen by the watchdog")
}
