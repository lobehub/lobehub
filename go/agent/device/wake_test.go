package device

import (
	"encoding/json"
	"testing"
	"time"

	"google.golang.org/protobuf/proto"

	"github.com/lobehub/lobehub/go/agent/ledger"
	loopv1 "github.com/lobehub/lobehub/go/gen/lobehub/loop/v1"
)

// The end of a command wakes the turn that waits for it. LobeHub is only told
// about calls of turns that this engine does not know.
func TestCompletionWakesTheTurn(t *testing.T) {
	cfg := setup(t, nil)
	f := start(t, cfg)
	ws, r := f.device(t)
	turns := ledger.New(f.db, ledger.Config{Deployment: cfg.DeploymentID, Worker: "w"})
	if _, err := turns.Start(f.ctx, ledger.Request{Turn: r.OperationID, Owner: "owner", Group: "group", Start: []byte("start")}); err != nil {
		t.Fatal(err)
	}
	claim, _, err := turns.Next(f.ctx, ledger.Room{})
	if err != nil || claim == nil {
		t.Fatal(claim, err)
	}
	done := make(chan Result, 1)
	go func() { result, _ := f.Dispatch(f.ctx, r); done <- result }()
	f.read(t, ws, "tool_call_request")
	if err := send(f.ctx, ws, envelope{Type: "tool_call_response", RequestID: r.DispatchID, Result: json.RawMessage(`{"content":"started","success":true,"state":{"completionWatch":true}}`)}); err != nil {
		t.Fatal(err)
	}
	<-done
	for range 2 {
		if err := send(f.ctx, ws, envelope{Type: "tool_call_completion", OperationID: r.OperationID, ToolCallID: r.ToolCallID, Result: json.RawMessage(`{"success":true,"content":"done"}`)}); err != nil {
			t.Fatal(err)
		}
		if ack := f.read(t, ws, "tool_call_completion_ack"); ack["status"] != "delivered" {
			t.Fatal(ack)
		}
	}
	var got []ledger.Received
	for end := time.Now().Add(3 * time.Second); len(got) == 0 && time.Now().Before(end); time.Sleep(10 * time.Millisecond) {
		if got, err = claim.Signals(f.ctx); err != nil {
			t.Fatal(err)
		}
	}
	signal := &loopv1.SignalRequest{}
	if len(got) != 1 || proto.Unmarshal(got[0].Body, signal) != nil || signal.GetToolInput().GetDispatchId() != r.DispatchID || signal.GetTurnId() != r.OperationID {
		t.Fatalf("got %v", got)
	}
}
