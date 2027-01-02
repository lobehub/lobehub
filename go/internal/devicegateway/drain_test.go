package devicegateway

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/coder/websocket"
)

// A device that stays connected to a gateway which takes no calls cannot be
// called at all. It connects again by itself, but only when it is let go.
func TestAGatewayThatLeavesLetsIdleDevicesGo(t *testing.T) {
	a, b := pair(t, nil)
	idle, _ := a.connect(t, "desktop", "idle")
	ws, epoch := a.connect(t, "cli", "busy")
	request := Request{Target: owner, OperationID: "op", ActionID: "act", DispatchID: "disp", ToolCallID: "tool", SessionEpoch: epoch, ToolName: "query", Identifier: "local", Arguments: json.RawMessage(`{"n":1}`), DeadlineMS: time.Now().Add(time.Minute).UnixMilli()}
	answered := make(chan Result, 1)
	go func() {
		out, err := a.Dispatch(a.ctx, request)
		if err != nil {
			t.Error(err)
		}
		answered <- out
	}()
	a.read(t, ws, "tool_call_request")

	a.Drain()
	if _, _, err := idle.Read(a.ctx); websocket.CloseStatus(err) != websocket.StatusGoingAway {
		t.Fatal("the idle device got", err)
	}
	next, _ := b.connect(t, "desktop", "idle")
	b.alive(t, next)

	// Longer than it takes to look for idle ones again.
	time.Sleep(400 * time.Millisecond)
	a.alive(t, ws)
	finish(t, a, ws, `{"success":true,"content":"done"}`)
	if got := <-answered; got.Status != "completed" {
		t.Fatal(got)
	}
	if _, _, err := ws.Read(a.ctx); websocket.CloseStatus(err) != websocket.StatusGoingAway {
		t.Fatal("the device got", err, "after its call")
	}
}
