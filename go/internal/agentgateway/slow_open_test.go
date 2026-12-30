package agentgateway

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"

	"github.com/lobehub/lobehub/go/internal/bridge"
	"github.com/lobehub/lobehub/go/internal/testutil/testticket"
)

// edgeFrame is a request as the edge gets it.
type edgeFrame struct {
	ID, Type string
	Seq      int
}

// slowEdge is a gateway whose edge answers with what answer returns, whenever that is.
func slowEdge(t *testing.T, answer func(edgeFrame) map[string]any) *testServer {
	t.Helper()
	edge := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ws, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		defer ws.CloseNow()
		if wsjson.Write(t.Context(), ws, map[string]any{"type": "hello", "role": "agent", "protocol": 1, "routeVersion": 1, "maxFrameBytes": 1 << 20, "windowBytes": 4 << 20}) != nil {
			return
		}
		for {
			var f edgeFrame
			if wsjson.Read(t.Context(), ws, &f) != nil {
				return
			}
			reply := answer(f)
			reply["id"], reply["seq"] = f.ID, f.Seq
			if wsjson.Write(t.Context(), ws, reply) != nil {
				return
			}
		}
	}))
	secret := func() string { return rand.Text() + rand.Text() }
	server, err := New(Config{ServiceToken: secret(), Keys: testticket.Keys(), AgentBridge: &bridge.Config{Role: "agent", URL: strings.Replace(edge.URL, "http", "ws", 1), Token: secret(), Version: 1}})
	if err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewServer(server)
	t.Cleanup(func() { _ = server.Close(); ts.Close(); edge.Close() })
	return &testServer{server, ts.URL, Init{OperationID: "op1", UserID: "owner", StreamID: "s1", Epoch: 1, AgentID: "agent", TopicID: "topic"}}
}

func (s *testServer) tryOpen(t *testing.T, patience time.Duration, init Init) (*Publisher, error) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), patience)
	defer cancel()
	return Open(ctx, s.url, s.cfg.ServiceToken, "", nil, init)
}

// lines are those of the log with this message.
func (s *shown) lines(message string) (found []map[string]any) {
	for _, text := range strings.Split(strings.TrimSpace(s.all()), "\n") {
		var line map[string]any
		if json.Unmarshal([]byte(text), &line) == nil && line["msg"] == message {
			found = append(found, line)
		}
	}
	return found
}

func eventually(t *testing.T, what string, is func() bool) {
	t.Helper()
	for end := time.Now().Add(5 * time.Second); !is(); time.Sleep(5 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatal(what)
		}
	}
}

// joins is how many asked again for the opening that goes on.
func (s *testServer) joins(id string) int {
	s.mu.Lock()
	defer s.mu.Unlock()
	if w := s.writers[id].opening; w != nil && w.edge != nil {
		return w.edge.joined
	}
	return 0
}

func (s *testServer) hasSlot() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.writers) > 0
}

// A worker waits less for a run to open than the edge may need. When it asks again, it gets what
// it asked for the first time.
func TestARetryJoinsTheOpeningThatGoesOn(t *testing.T) {
	var opens atomic.Int32
	asked, ready := make(chan struct{}, 9), make(chan struct{})
	s := slowEdge(t, func(f edgeFrame) map[string]any {
		if f.Type == "open" {
			opens.Add(1)
			asked <- struct{}{}
			<-ready
			return map[string]any{"type": "ack", "payload": map[string]int{"ownerViewSeq": 7}}
		}
		return map[string]any{"type": "ack"}
	})
	out := listen(t)
	for range 2 {
		if _, err := s.tryOpen(t, 100*time.Millisecond, s.init); !errors.Is(err, context.DeadlineExceeded) {
			t.Fatal("the edge was not slow, or the retry was refused:", err)
		}
	}
	<-asked
	go func() {
		// Once the third one waits too.
		for end := time.Now().Add(5 * time.Second); s.joins("op1") < 2 && time.Now().Before(end); {
			time.Sleep(5 * time.Millisecond)
		}
		close(ready)
	}()
	p, err := s.tryOpen(t, 5*time.Second, s.init)
	if err != nil {
		t.Fatal(err)
	}
	defer p.Close()
	if owner, _ := p.ViewCursors(); owner != 7 {
		t.Fatal("the answer of the edge did not arrive", owner)
	}
	publish(t, p, "e1", json.RawMessage(`{"type":"stream_chunk"}`))
	if err = p.End(t.Context(), "end", json.RawMessage(`{"type":"agent_runtime_end"}`)); err != nil {
		t.Fatal(err)
	}
	if opens.Load() != 1 {
		t.Fatal("the run was opened again", opens.Load())
	}
	eventually(t, "the slot stays taken", func() bool { return !s.hasSlot() })
	eventually(t, "the stream stays open", func() bool { return s.agentPeer.Budget().Streams == 0 })
	if refused := out.lines("a worker may not publish a run"); len(refused) != 0 || s.stats()["rejected"] != 0 {
		t.Fatal(refused)
	}
	if shown := out.lines("a worker publishes a run"); len(shown) != 1 {
		t.Fatal(out.all())
	}
}

func TestAnOpeningNobodyWaitsForFreesItsSlot(t *testing.T) {
	ready := make(chan struct{})
	s := slowEdge(t, func(edgeFrame) map[string]any {
		<-ready
		return map[string]any{"type": "ack"}
	})
	if _, err := s.tryOpen(t, 50*time.Millisecond, s.init); err == nil {
		t.Fatal("the edge was not slow")
	}
	// Another epoch is another owner. It has to ask by itself, and does not get this one.
	next := s.init
	next.Epoch, next.StreamID = 2, "s2"
	if _, err := s.tryOpen(t, time.Second, next); !errors.Is(err, ErrRejected) {
		t.Fatal(err)
	}
	close(ready)
	eventually(t, "the slot stays taken", func() bool { return !s.hasSlot() })
	eventually(t, "the stream stays open", func() bool { return s.agentPeer.Budget().Streams == 0 })
	p, err := s.tryOpen(t, 5*time.Second, next)
	if err != nil {
		t.Fatal(err)
	}
	_ = p.Close()
}

// The worker is only told that it was refused. The log has to say why.
func TestTheLogSaysWhyARunDidNotOpen(t *testing.T) {
	const message = "a worker may not publish a run"
	check := func(t *testing.T, s *testServer, code, step, cause string) {
		t.Helper()
		out := listen(t)
		_, err := s.tryOpen(t, 5*time.Second, s.init)
		var refusal *Rejection
		if !errors.As(err, &refusal) || refusal.Code != "bridge_rejected" {
			t.Fatal(err)
		}
		lines := out.lines(message)
		if len(lines) != 1 {
			t.Fatal(out.all())
		}
		line := lines[0]
		text, _ := line["error"].(string)
		if line["operationId"] != "op1" || line["code"] != code || line["step"] != step || !strings.Contains(text, cause) || line["ms"] == nil || line["connectMs"] == nil {
			t.Fatal(line)
		}
		if strings.Contains(out.all(), "owner") || strings.Contains(out.all(), "http") {
			t.Fatal("the log names the user or the address:", out.all())
		}
	}
	t.Run("refused by the edge", func(t *testing.T) {
		s := slowEdge(t, func(edgeFrame) map[string]any { return map[string]any{"type": "reject", "code": "identity_conflict"} })
		check(t, s, "identity_conflict", "answer", "identity_conflict")
	})
	t.Run("no connection", func(t *testing.T) {
		away := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { http.Error(w, "away", 503) }))
		defer away.Close()
		s := slowEdge(t, nil)
		var err error
		if s.agentPeer, err = bridge.New(bridge.Config{Role: "agent", URL: strings.Replace(away.URL, "http", "ws", 1), Token: rand.Text() + rand.Text(), Version: 1}); err != nil {
			t.Fatal(err)
		}
		defer s.agentPeer.Close()
		check(t, s, "unavailable", "connect", "503")
	})
}
