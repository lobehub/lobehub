package agentgateway

import (
	"crypto/rand"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"

	"github.com/lobehub/lobehub/go/internal/bridge"
	"github.com/lobehub/lobehub/go/internal/testutil/testedge"
	"github.com/lobehub/lobehub/go/internal/testutil/testpeer"
	"github.com/lobehub/lobehub/go/internal/testutil/testticket"
)

func before(t *testing.T, edge bridge.Config) *testServer {
	t.Helper()
	server, err := New(Config{ServiceToken: rand.Text() + rand.Text(), Keys: testticket.Keys(), AgentBridge: &edge})
	if err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewServer(server)
	t.Cleanup(func() { _ = server.Close(); ts.Close() })
	return &testServer{server, ts.URL, Init{OperationID: "op1", UserID: "owner", StreamID: "s1", Epoch: 1, AgentID: "agent", TopicID: "topic"}}
}

// raw is the connection of a worker that writes frames as it likes.
func (s *testServer) raw(t *testing.T) *websocket.Conn {
	t.Helper()
	ws, _, err := websocket.Dial(t.Context(), s.url+publishPath, &websocket.DialOptions{HTTPHeader: bridge.Headers(s.cfg.ServiceToken, "")})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = ws.CloseNow() })
	if err := wsjson.Write(t.Context(), ws, frame{Type: "open", Init: &s.init}); err != nil {
		t.Fatal(err)
	}
	answers(t, ws, "ack")
	return ws
}

// answers reads this many, as "ack e1" or "reject", and "closed" for the end.
func answers(t *testing.T, ws *websocket.Conn, want ...string) {
	t.Helper()
	for i, expected := range want {
		var got response
		text := "closed"
		if wsjson.Read(t.Context(), ws, &got) == nil {
			text = strings.TrimSpace(got.Type + " " + got.EventID)
		}
		if text != expected {
			t.Fatalf("answer %d is %q instead of %q", i, text, expected)
		}
	}
}

func text(id string, length int) frame {
	return frame{Type: "publish", EventID: id, Event: json.RawMessage(`{"text":"` + strings.Repeat("x", length) + `"}`)}
}

// A worker from before waits for every answer. It gets one as soon as before.
func TestAnOlderWorkerPublishesOneByOne(t *testing.T) {
	t.Parallel()
	edge := testedge.Start(t, 0)
	s := before(t, edge.Config)
	p := s.publisher(t, s.init)
	began := time.Now()
	for n := range 100 {
		publish(t, p, fmt.Sprint("e", n), json.RawMessage(`{}`))
	}
	if err := p.End(t.Context(), "end", json.RawMessage(`{}`)); err != nil {
		t.Fatal(err)
	}
	if took := time.Since(began); took > 100*together/2 {
		t.Error("the gateway waits for frames that nobody announced", took)
	}
	if n := len(edge.Batches()); n != 101 || !edge.Ended() {
		t.Error("batches", n, edge.Ended())
	}
	edge.Check(t)
}

// Whoever reads the log finds how well this works by the events and the calls.
func TestWhatComesWhileTheEdgeIsBusyGoesTogether(t *testing.T) {
	out := listen(t)
	t.Run("frames", func(t *testing.T) { mixedFrames(t) })
	eventually(t, "nothing says how many calls the events took", func() bool {
		for _, line := range out.lines("a worker stopped publishing a run") {
			if line["events"] == float64(3) && line["calls"] == float64(2) && line["ended"] == true {
				return true
			}
		}
		return false
	})
}

func mixedFrames(t *testing.T) {
	for name, c := range map[string]struct {
		frames  []frame
		answers []string
		batches string
	}{
		"small":           {[]frame{text("b", 1), text("c", 1), text("d", 1)}, []string{"ack a", "ack b", "ack c", "ack d"}, "[[a] [b c d]]"},
		"large":           {[]frame{text("b", 600<<10), text("c", 300<<10), text("d", 600<<10)}, []string{"ack a", "ack b", "ack c", "ack d"}, "[[a] [b c] [d]]"},
		"one twice":       {[]frame{text("b", 1), text("c", 1), text("b", 1)}, []string{"ack a", "ack b", "ack c", "ack b"}, "[[a] [b c] [b]]"},
		"after the end":   {[]frame{text("b", 1), {Type: "end", EventID: "z", Event: json.RawMessage(`{}`)}, text("c", 1)}, []string{"ack a", "ack b", "ack z", "closed"}, "[[a] [b z]]"},
		"no event":        {[]frame{text("b", 1), {Type: "open", Init: &Init{}}, text("c", 1)}, []string{"ack a", "ack b", "reject", "closed"}, "[[a] [b]]"},
		"without an ID":   {[]frame{text("b", 1), text("", 1)}, []string{"ack a", "ack b", "reject", "closed"}, "[[a] [b]]"},
		"changed content": {[]frame{text("b", 1), text("a", 2), text("c", 1)}, []string{"ack a", "reject", "closed"}, "[[a]]"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			// Long enough to read everything, on a busy machine too.
			edge := testedge.Start(t, 600*time.Millisecond)
			s := before(t, edge.Config)
			ws := s.raw(t)
			write(t, ws, text("a", 1))
			time.Sleep(100 * time.Millisecond)
			for _, f := range c.frames {
				write(t, ws, f)
			}
			answers(t, ws, c.answers...)
			if got := fmt.Sprint(edge.Batches()); got != c.batches {
				t.Error("batches", got)
			}
			if name != "changed content" {
				edge.Check(t)
			}
		})
	}
}

// What waits for the edge is bounded by what arrived, in whatever field it is.
func TestLargeFramesStopTheReading(t *testing.T) {
	t.Parallel()
	large := strings.Repeat("x", 600<<10)
	for name, f := range map[string]any{
		"event":   text("a", len(large)),
		"ID":      frame{Type: "publish", EventID: large},
		"type":    frame{Type: large},
		"init":    frame{Type: "open", Init: &Init{OperationID: large}},
		"unknown": map[string]string{"type": "publish", "eventId": "a", "other": large},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			const sent = 5
			inboxes := make(chan *inbox, 1)
			ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				ws, err := websocket.Accept(w, r, nil)
				if err != nil {
					return
				}
				defer ws.CloseNow()
				ws.SetReadLimit(maxFrameSize)
				inboxes <- readAhead(t.Context(), ws)
				<-t.Context().Done()
			}))
			t.Cleanup(ts.Close)
			ws, _, err := websocket.Dial(t.Context(), ts.URL, nil)
			if err != nil {
				t.Fatal(err)
			}
			defer ws.CloseNow()
			go func() {
				for range sent {
					if wsjson.Write(t.Context(), ws, f) != nil {
						return
					}
				}
			}()
			in := <-inboxes
			for left := sent; left > 0; left-- {
				eventually(t, "nothing was read", func() bool { return len(in.frames) > 0 })
				if left == sent {
					// Enough to read all of them.
					time.Sleep(300 * time.Millisecond)
				}
				if n := len(in.frames); n != 1 {
					t.Fatal("frames that wait", n)
				}
				in.take(<-in.frames)
			}
			if !in.room.TryAcquire(maxFrameSize) {
				t.Error("what was taken still counts")
			}
		})
	}
}

// The worker says that more follows, but is gone or slow. What came is not held.
func TestAnAnnouncedFrameNeverComes(t *testing.T) {
	t.Parallel()
	edge := testedge.Start(t, 0)
	s := before(t, edge.Config)
	ws := s.raw(t)
	first := text("a", 1)
	first.More = true
	write(t, ws, first)
	answers(t, ws, "ack a")
	write(t, ws, text("b", 1))
	answers(t, ws, "ack b")
	edge.Check(t)
}

// The same with the real peer: it takes several events of one batch, also when
// some come again, and shows them in order.
func TestTheEdgeTakesSeveralEventsTogether(t *testing.T) {
	testpeer.Fixtures(t)
	agent := testpeer.Start(t, testpeer.Options{Role: "agent", Users: testpeer.NewUsers(t)})
	s := before(t, agent.Config)
	s.init = Init{OperationID: "op_1798459200000_agt_a_tpc_peer_go_0123456789abcdef", StreamID: "s1", Epoch: 1, UserID: "alice", AgentID: "agent", TopicID: "topic", RouteVersion: 1}
	event := func(n int) Event {
		return Event{ID: fmt.Sprint("e", n), Body: encode(map[string]any{
			"operationId": s.init.OperationID, "type": "tool_progress", "timestamp": 42, "stepIndex": 0, "data": map[string]int{"n": n},
		})}
	}
	last := Event{ID: "end", End: true, Body: encode(map[string]any{
		"operationId": s.init.OperationID, "type": "agent_runtime_end", "timestamp": 42, "stepIndex": 0, "data": map[string]string{"reason": "done"},
	})}
	send := func(p *Publisher, events ...Event) {
		t.Helper()
		taken := 0
		if err := p.Send(t.Context(), 10*time.Second, events, func() bool { taken++; return true }); err != nil || taken != len(events) {
			t.Fatal(taken, err)
		}
	}
	var events []Event
	for n := range MostTogether {
		events = append(events, event(n))
	}
	p := s.publisher(t, s.init)
	send(p, events[:40]...)
	_ = p.Close()
	// The answers to the last ones got lost, and the worker begins there again.
	p = s.publisher(t, s.init)
	send(p, append(events[30:], last)...)
	if sent := s.stats()["bridge_agent_sent_frames"]; sent != 4 {
		t.Error("frames to the edge", sent)
	}
	_ = p.Close()
	p = s.publisher(t, s.init)
	send(p, events[63], last)

	browser, _, err := websocket.Dial(t.Context(), agent.URL+"/v2/ws?clientId=test&token="+testticket.Browser(t, "alice"), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer browser.CloseNow()
	browser.SetReadLimit(1 << 20)
	read(t, browser, "ready")
	write(t, browser, request{Type: "subscribe", OperationID: s.init.OperationID})
	for n := 0; ; {
		_, raw, err := browser.Read(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		var message struct {
			Type  string
			Event struct {
				Type string
				Data struct{ N int }
			}
		}
		if json.Unmarshal(raw, &message) != nil {
			t.Fatal(string(raw))
		}
		if message.Type == "session_complete" {
			if n != MostTogether {
				t.Fatal("events", n)
			}
			return
		}
		if message.Type == "agent_event" && message.Event.Type == "tool_progress" {
			if message.Event.Data.N != n {
				t.Fatal("got", message.Event.Data.N, "instead of", n)
			}
			n++
		}
	}
}
