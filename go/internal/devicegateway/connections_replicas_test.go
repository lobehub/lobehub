package devicegateway

import (
	"encoding/json"
	"net/http"
	"testing"
)

func TestReplicasKeepEveryProgramOfADevice(t *testing.T) {
	first, second := pair(t, func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(204) })
	cli, preferred := first.connect(t, "cli", "install")
	desktop, epoch := second.connect(t, "desktop", "app")
	for _, f := range []*fixture{first, second} {
		f.chosen(t, preferred)
	}
	first.alive(t, cli)
	second.alive(t, desktop)
	for _, f := range []*fixture{first, second} {
		if info, err := f.Lookup(f.ctx, owner, "desktop"); err != nil || info.SessionEpoch != epoch {
			t.Fatal(info, err)
		}
	}

	// Any gateway finds the connection that has a call.
	r := Request{Target: owner, OperationID: "op", ActionID: "act", DispatchID: "disp", ToolCallID: "tool", SessionEpoch: epoch, ToolName: "query", Identifier: "local", Arguments: json.RawMessage(`{}`), DeadlineMS: soon()}
	done := make(chan Result, 1)
	go func() { result, _ := first.Dispatch(first.ctx, r); done <- result }()
	second.read(t, desktop, "tool_call_request")
	stop := r
	stop.SessionEpoch = 0
	go func() { _, _ = first.Cancel(first.ctx, stop) }()
	second.read(t, desktop, "tool_call_cancel")
	if err := send(second.ctx, desktop, envelope{Type: "tool_call_response", RequestID: r.DispatchID, Result: json.RawMessage(`{"content":"done","success":true}`)}); err != nil {
		t.Fatal(err)
	}
	<-done

	// The same installation moves to the other gateway.
	moved, next := second.connect(t, "cli", "install")
	if !replaced(first, cli) {
		t.Fatal("the previous connection survived")
	}
	first.chosen(t, next)
	second.alive(t, desktop)

	moved.CloseNow()
	within(t, func() bool {
		info, err := first.Lookup(first.ctx, owner)
		return err == nil && info.SessionEpoch == epoch
	})
	second.alive(t, desktop)
}

// The lease of one connection does not keep another one alive.
func TestALeaseEndsForOneConnection(t *testing.T) {
	first, second := pair(t, nil)
	first.connect(t, "cli", "install")
	desktop, epoch := second.connect(t, "desktop", "app")
	c := first.replicas
	key, field := c.routeKey(owner), digest([]byte("install"))
	if err := c.cfg.DB.HSet(first.ctx, key, field+":until", 1).Err(); err != nil {
		t.Fatal(err)
	}
	second.chosen(t, epoch)
	second.alive(t, desktop)
	second.connect(t, "desktop", "third")
	if left, err := c.cfg.DB.HExists(first.ctx, key, field).Result(); err != nil || left {
		t.Fatal("an ended lease stays in Redis", err)
	}
}

// During a cutover a program that moved already gets the calls, or both
// generations of gateways would send some.
func TestTheNextGatewaysComeFirst(t *testing.T) {
	old, current := rollingPair(t, nil)
	old.connect(t, "cli", "install")
	_, epoch := current.connect(t, "desktop", "app")
	current.chosen(t, epoch)
	if route, err := old.replicas.resolve(old.ctx, owner, 0); err != nil || route.Version != 2 {
		t.Fatal(route, err)
	}
}
