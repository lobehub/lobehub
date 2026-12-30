package devicegateway

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"testing"
)

func TestADeviceAnswersOverItsNextConnection(t *testing.T) {
	f := start(t, setup(t, func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(204) }))
	first, r := f.device(t)
	go func() { _, _ = f.Dispatch(f.ctx, r) }()
	f.read(t, first, "tool_call_request")
	second, next := f.device(t)
	reply := envelope{Type: "tool_call_response", RequestID: r.DispatchID, Result: json.RawMessage(`{"content":"done","success":true}`)}
	if err := send(f.ctx, second, reply); err != nil {
		t.Fatal(err)
	}
	_ = send(f.ctx, second, envelope{Type: "heartbeat"})
	f.read(t, second, "heartbeat_ack")
	r.SessionEpoch = 0
	if res, err := f.Probe(f.ctx, r); err != nil || res.Status != "completed" {
		t.Fatal(res, err)
	}
	if next.SessionEpoch == 0 {
		t.Fatal("no new session")
	}
}

func TestProbeTellsMissingFromUnreadable(t *testing.T) {
	f := start(t, setup(t, nil))
	_, r := f.device(t)
	var refused *Refusal
	if _, err := f.Probe(f.ctx, r); !errors.As(err, &refused) || refused.Reason != NeverSent {
		t.Fatal(err)
	}
	f.Hub.cancel()
	defer f.Hub.Close()
	if out := f.handle(context.Background(), packet{"probe", r}); out.Error != "journal_unavailable" {
		t.Fatal(out)
	}
}

func TestLongArgumentsReachTheDevice(t *testing.T) {
	f := start(t, setup(t, nil))
	ws, r := f.device(t)
	ws.SetReadLimit(maxWire)
	text := strings.Repeat("x", 600<<10)
	r.Arguments = json.RawMessage(`{"content":"` + text + `"}`)
	done := make(chan Result, 1)
	go func() { res, _ := f.Dispatch(f.ctx, r); done <- res }()
	frame := f.read(t, ws, "tool_call_request")
	if len(frame["toolCall"].(map[string]any)["arguments"].(string)) != len(r.Arguments) {
		t.Fatal("arguments changed")
	}
	_ = send(f.ctx, ws, envelope{Type: "tool_call_response", RequestID: r.DispatchID, Result: json.RawMessage(`{"content":"done","success":true}`)})
	if res := <-done; res.Status != "completed" {
		t.Fatal(res)
	}
}
