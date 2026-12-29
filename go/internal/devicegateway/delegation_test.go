package devicegateway

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
)

func TestDelegatedDeviceEvidence(t *testing.T) {
	var accepted atomic.Int32
	cfg := setup(t, func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		if bytes.Contains(body, []byte("DO_NOT_EXPORT")) {
			t.Error("unexpected evidence forwarded")
		}
		if accepted.Add(1) == 1 {
			w.WriteHeader(503)
			return
		}
		w.WriteHeader(204)
	})
	first := start(t, cfg)
	ws, r := first.device(t)
	r.Identifier, r.ToolName, r.ToolCallID = DelegatedNamespace, DelegatedTool, DelegatedCallID(r.OperationID)
	r.Arguments = json.RawMessage(`{"sessionId":"session-1","agentType":"cli","prompt":"DO_NOT_EXPORT"}`)
	done := make(chan Result, 1)
	go func() { out, _ := first.Dispatch(first.ctx, r); done <- out }()
	first.read(t, ws, "tool_call_request")
	for _, raw := range []string{
		`{"success":true,"content":"DO_NOT_EXPORT","state":{"completionWatch":true}}`,
		`{"success":true,"content":"","state":{"completionWatch":true},"executionTimeMs":1}`,
	} {
		if err := send(first.ctx, ws, envelope{Type: "tool_call_response", RequestID: r.DispatchID, Result: json.RawMessage(raw)}); err != nil {
			t.Fatal(err)
		}
	}
	if result := <-done; result.Status != "pending" || bytes.Contains(result.Result, []byte("DO_NOT_EXPORT")) {
		t.Fatal("invalid pending admission")
	}
	first.close()
	second := start(t, cfg)
	current, _ := second.device(t)
	complete := func(raw, want string) {
		t.Helper()
		if err := send(second.ctx, current, envelope{Type: "tool_call_completion", OperationID: r.OperationID, ToolCallID: r.ToolCallID, Result: json.RawMessage(raw)}); err != nil {
			t.Fatal(err)
		}
		if ack := second.read(t, current, "tool_call_completion_ack"); ack["status"] != want {
			t.Fatalf("wanted %s, received %v", want, ack["status"])
		}
	}
	good := `{"success":true,"content":"","state":{"sessionId":"session-1","finishReason":"stop","sourceSeq":0}}`
	for _, raw := range []string{
		strings.Replace(good, "session-1", "session-2", 1),
		strings.Replace(good, `"content":""`, `"content":"DO_NOT_EXPORT"`, 1),
		strings.Replace(good, `"sourceSeq":0`, `"sourceSeq":9007199254740992`, 1),
		strings.Replace(good, `"sourceSeq":0`, `"sourceSeq":1,"error":"DO_NOT_EXPORT"`, 1),
		strings.Replace(good, `"sourceSeq":0`, `"sourceSeq":1,"sourceSeq":0`, 1),
		strings.Replace(good, `"success":true`, `"success":false`, 1),
		`{"success":true,"content":"","state":{"completionWatch":true}}`,
	} {
		complete(raw, "rejected")
	}
	if accepted.Load() != 0 {
		t.Fatal("invalid receipt reached host")
	}
	before, err := second.find(r.Target, r.DispatchID, r.OperationID, r.ToolCallID)
	raw, _ := json.Marshal(before)
	if err != nil || before.Outcome.Status != "pending" || bytes.Contains(raw, []byte("DO_NOT_EXPORT")) || bytes.Contains(raw, []byte("session-1")) {
		t.Fatal("private launch data retained before receipt")
	}
	complete(good, "retry")
	complete(good, "delivered")
	complete(good, "delivered")
	complete(strings.Replace(good, "0", "1", 1), "rejected")
	if accepted.Load() != 2 || second.Stats().Dispatches != 0 {
		t.Fatal("replayed external execution or lost receipt acknowledgement")
	}
}
