package devicegateway

import (
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/redis/go-redis/v9"
)

// A late result that LobeHub never takes is gone a day after it was recorded.
// Neither the tries, nor the watchdog, nor a device that repeats it change that.
func TestALateResultThatNobodyTakesGoesAway(t *testing.T) {
	f := start(t, setup(t, func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(503) }))
	ws, r := f.device(t)
	done := make(chan Result, 1)
	go func() { res, _ := f.Dispatch(f.ctx, r); done <- res }()
	f.read(t, ws, "tool_call_request")
	_ = send(f.ctx, ws, envelope{Type: "tool_call_response", RequestID: r.DispatchID, Result: json.RawMessage(`{"content":"started","success":true,"state":{"completionWatch":true}}`)})
	<-done
	report := func() {
		t.Helper()
		result := json.RawMessage(`{"success":true,"content":"done"}`)
		// As an answer, and as a late result.
		if err := send(f.ctx, ws, envelope{Type: "tool_call_response", RequestID: r.DispatchID, Result: result}); err != nil {
			t.Fatal(err)
		}
		if err := send(f.ctx, ws, envelope{Type: "tool_call_completion", OperationID: r.OperationID, ToolCallID: r.ToolCallID, Result: result}); err != nil {
			t.Fatal(err)
		}
		if ack := f.read(t, ws, "tool_call_completion_ack"); ack["status"] != "retry" {
			t.Fatal(ack)
		}
	}
	late := f.keys(r.Target).late(r.DispatchID)
	left := func() time.Duration { return f.db.PTTL(f.ctx, late).Val() }
	report()
	if ttl := left(); ttl <= lateLife-time.Minute || ttl > lateLife || lateLife != 24*time.Hour {
		t.Fatal("it lasts", ttl)
	}

	const rest = 3 * time.Second
	f.db.PExpire(f.ctx, late, rest)
	if state := f.deliverNow(record{Request: r}); state != "retry" {
		t.Fatal(state)
	}
	if ttl := left(); ttl > rest {
		t.Fatal("a try keeps it for", ttl)
	}
	if waiting, _, err := Undelivered(f.ctx, f.db, f.cfg.DeploymentID, 1); err != nil || waiting != 1 {
		t.Fatal(waiting, err)
	}
	if ttl := left(); ttl > rest {
		t.Fatal("the watchdog keeps it for", ttl)
	}
	report()
	if ttl := left(); ttl > rest {
		t.Fatal("the device keeps it for", ttl)
	}
	if failures, _ := f.db.HGet(f.ctx, late, "failures").Int(); failures == 0 {
		t.Fatal("LobeHub was not asked")
	}

	gone := func(when string) {
		t.Helper()
		if n := f.db.Exists(f.ctx, late).Val(); n != 0 {
			t.Fatalf("%s: it lasts %s", when, left())
		}
	}
	time.Sleep(rest)
	gone("expired")
	report()
	gone("repeated by the device")
	// Its entry on the list goes when its time comes.
	due := lateResults(f.db, f.cfg.DeploymentID).Key("due")
	f.db.ZAddXX(f.ctx, due, redis.Z{Score: 1, Member: late})
	for end := time.Now().Add(5 * time.Second); f.db.ZCard(f.ctx, due).Val() != 0; time.Sleep(20 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatal("it is still on the list")
		}
	}
	if waiting, refused, err := Undelivered(f.ctx, f.db, f.cfg.DeploymentID, 1); err != nil || waiting != 0 || refused != 0 {
		t.Fatal(waiting, refused, err)
	}
	gone("in the end")
}
