package stream

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentgateway"
	"github.com/lobehub/lobehub/go/internal/agentruntime/engine"
	"github.com/lobehub/lobehub/go/internal/testutil/testedge"
	"github.com/lobehub/lobehub/go/internal/testutil/testticket"
	"github.com/lobehub/lobehub/go/pkg/js"
)

// far is how long the edge takes for a batch, as it does from another continent.
const far = 300 * time.Millisecond

type logged struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (l *logged) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.Write(p)
}

func (l *logged) line(message string) map[string]any {
	l.mu.Lock()
	defer l.mu.Unlock()
	for text := range strings.Lines(l.b.String()) {
		var line map[string]any
		if json.Unmarshal([]byte(text), &line) == nil && line["msg"] == message {
			return line
		}
	}
	return nil
}

// through is a hub whose events go through a gateway to an edge.
func through(t *testing.T, edge *testedge.Edge) (*Hub, *logged) {
	t.Helper()
	token := rand.Text() + rand.Text()
	gateway, err := agentgateway.New(agentgateway.Config{ServiceToken: token, Keys: testticket.Keys(), AgentBridge: &edge.Config})
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(gateway)
	t.Cleanup(func() { _ = gateway.Close(); server.Close(); edge.Check(t) })
	return hubAt(server.URL, token)
}

func hubAt(url, token string) (*Hub, *logged) {
	out := &logged{}
	return New(Config{
		Log: slog.New(slog.NewJSONHandler(out, nil)),
		Open: func(ctx context.Context, init agentgateway.Init) (Conn, error) {
			conn, err := agentgateway.Open(ctx, url, token, "", nil, init)
			if err != nil {
				return nil, err
			}
			return conn, nil
		},
		Route: func(context.Context) (*agentruntimev1.GatewayRoute, error) {
			return &agentruntimev1.GatewayRoute{AgentAuthority: "edge", AgentRouteVersion: 1}, nil
		},
	}), out
}

func numberedTool(n int, more ...any) engine.Update {
	return engine.Update{Kind: "tool_progress", Data: js.Obj(append([]any{"n", float64(n)}, more...)...)}
}

// tools are the numbers of the tool events among these, in order.
func tools(events []string) (numbers []int) {
	for _, event := range events {
		parsed, _ := js.Parse(event)
		if n, ok := js.AsObject(js.AsObject(parsed).Get("data")).Get("n").(float64); ok {
			numbers = append(numbers, int(n))
		}
	}
	return numbers
}

func upTo(n int, without ...int) string {
	skip := map[int]bool{}
	for _, one := range without {
		skip[one] = true
	}
	var numbers []int
	for i := range n {
		if !skip[i] {
			numbers = append(numbers, i)
		}
	}
	return fmt.Sprint(numbers)
}

// finishTurn is what happens within a moment when a turn ends: some last events
// and the end.
func finishTurn(t *testing.T, h *Hub, events int, more ...any) {
	t.Helper()
	h.Show("op", claimed(scope()))
	for n := range events {
		h.Show("op", numberedTool(n, more...))
	}
	h.Show("op", engine.Update{Kind: "ended", Data: ended(scope())})
	h.Show("op", engine.Update{Kind: "left"})
	h.Close(t.Context())
}

// The page shows a turn as running until the end is there, so what waits before
// it must not take a round trip each.
func TestABacklogGoesToTheEdgeTogether(t *testing.T) {
	t.Parallel()
	edge := testedge.Start(t, far)
	h, out := through(t, edge)
	finishTurn(t, h, 20)
	if got := edge.Batches(); len(got) > 3 {
		t.Errorf("%d events and the end took %d batches", 20, len(got))
	}
	if got := fmt.Sprint(tools(edge.Events())); got != upTo(20) || !edge.Ended() {
		t.Error("arrived", got, edge.Ended())
	}
	line := out.line("the gateway has the end of a turn")
	if ms, _ := line["ms"].(float64); line == nil || line["operationId"] != "op" || ms < 300 || line["behind"].(float64) < 20 {
		t.Error("the log does not say how long the end took", line)
	}
}

// More than a batch may have, by number and by size.
func TestABacklogOfManyOrLargeEvents(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct {
		events, bytes, most int
	}{
		"many": {200, 0, 7}, "large": {9, 300 << 10, 6}, "as large as can be": {3, 1<<20 - 20<<10, 6},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			edge := testedge.Start(t, 20*time.Millisecond)
			h, _ := through(t, edge)
			finishTurn(t, h, c.events, "error", js.Obj("a", "b"), "text", strings.Repeat("x", c.bytes))
			if got := edge.Batches(); len(got) > c.most {
				t.Error("batches", len(got))
			}
			if got := fmt.Sprint(tools(edge.Events())); got != upTo(c.events) || !edge.Ended() {
				t.Error("arrived", got, edge.Ended())
			}
			if edge.Refused() > 0 {
				t.Error("refused", edge.Refused())
			}
		})
	}
}

// The edge refuses a batch as a whole and does not say which event it was.
func TestARefusedEventTakesNoOtherWithIt(t *testing.T) {
	t.Parallel()
	edge := testedge.Start(t, 5*time.Millisecond)
	edge.Refuses = func(event string) bool { return strings.Contains(event, "poison") }
	h, _ := through(t, edge)
	h.Show("op", claimed(scope()))
	for n := range 12 {
		one := numberedTool(n)
		if n == 7 {
			one = numberedTool(n, "poison", true)
		}
		h.Show("op", one)
	}
	h.Show("op", engine.Update{Kind: "ended", Data: ended(scope())})
	h.Show("op", engine.Update{Kind: "left"})
	h.Close(t.Context())
	if got := fmt.Sprint(tools(edge.Events())); got != upTo(12, 7) || !edge.Ended() {
		t.Error("arrived", got, edge.Ended())
	}
	if edge.Refused() < mostRefusals {
		t.Error("an event was given up after", edge.Refused())
	}
}

// Some of them have arrived when the connection breaks, and nobody knows which.
func TestABacklogSurvivesALostConnection(t *testing.T) {
	t.Parallel()
	edge := testedge.Start(t, 5*time.Millisecond)
	// The bridge itself tries twice.
	edge.Breaks = func(batch int) bool { return batch == 2 || batch == 3 || batch == 5 }
	h, _ := through(t, edge)
	finishTurn(t, h, 100)
	if got := fmt.Sprint(tools(edge.Events())); got != upTo(100) || !edge.Ended() {
		t.Error("arrived", got, edge.Ended())
	}
}

// oldGateway is one from before it sent several events together: it answers a
// frame before it reads the next one.
func oldGateway(t *testing.T, delay time.Duration, refuses string) (*Hub, *testedge.Edge) {
	t.Helper()
	kept := testedge.Start(t, 0)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ws, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		defer ws.CloseNow()
		ws.SetReadLimit(1 << 20)
		for {
			var f struct {
				Type, EventID string
				Event         json.RawMessage
			}
			if wsjson.Read(t.Context(), ws, &f) != nil {
				return
			}
			if f.Type != "open" {
				time.Sleep(delay)
				if refuses != "" && strings.Contains(string(f.Event), refuses) || !kept.Take(f.Type, f.EventID, f.Event) {
					_ = wsjson.Write(t.Context(), ws, map[string]string{"type": "reject", "code": "bridge_rejected"})
					return
				}
			}
			if wsjson.Write(t.Context(), ws, map[string]string{"type": "ack", "eventId": f.EventID}) != nil || f.Type == "end" {
				return
			}
		}
	}))
	t.Cleanup(func() { server.Close(); kept.Check(t) })
	h, _ := hubAt(server.URL, "token")
	return h, kept
}

// It takes longer for all of them than a worker waits for one.
func TestANewWorkerAtAnOldGateway(t *testing.T) {
	t.Parallel()
	h, kept := oldGateway(t, 130*time.Millisecond, "")
	finishTurn(t, h, 50)
	if got := fmt.Sprint(tools(kept.Events())); got != upTo(50) || !kept.Ended() {
		t.Error("arrived", got, kept.Ended())
	}
	if opened := kept.Taken(); opened != len(kept.Events()) {
		t.Error("events were sent again", opened)
	}
}

// Nobody waits longer for what is left of a turn than before, however much that
// is: another worker may have the turn already.
func TestATurnThatLeftIsGivenUpInTime(t *testing.T) {
	t.Parallel()
	h, kept := oldGateway(t, 400*time.Millisecond, "")
	began := time.Now()
	finishTurn(t, h, 60)
	if took := time.Since(began); took < longestWait || took > longestWait+sendTime {
		t.Error("given up after", took)
	}
	if kept.Ended() || len(kept.Events()) < 20 {
		t.Error("arrived", len(kept.Events()), kept.Ended())
	}
}

func TestAnOldGatewayRefusesOneOfMany(t *testing.T) {
	t.Parallel()
	h, kept := oldGateway(t, time.Millisecond, `"n":7,`)
	h.Show("op", claimed(scope()))
	for n := range 12 {
		h.Show("op", numberedTool(n, "more", true))
	}
	h.Show("op", engine.Update{Kind: "ended", Data: ended(scope())})
	h.Show("op", engine.Update{Kind: "left"})
	h.Close(t.Context())
	if got := fmt.Sprint(tools(kept.Events())); got != upTo(12, 7) || !kept.Ended() {
		t.Error("arrived", got, kept.Ended())
	}
}

// What was sent may have been taken. It has to stay as it is until that is
// known, while everything behind it gives way.
func TestWhatWasSentStaysAsItIs(t *testing.T) {
	t.Parallel()
	edge := testedge.Start(t, far)
	h, _ := through(t, edge)
	h.Show("op", claimed(scope()))
	for range 20 {
		h.Show("op", piece("text", "a"))
		h.Show("op", engine.Update{Kind: "tool_progress", Data: js.Obj("b", true)})
	}
	time.Sleep(far + far/2)
	// Now they are on their way, and this is more than may wait.
	big := strings.Repeat("x", 500<<10)
	for range 12 {
		h.Show("op", numberedTool(0, "text", big))
	}
	h.Show("op", engine.Update{Kind: "ended", Data: ended(scope())})
	h.Show("op", engine.Update{Kind: "left"})
	h.Close(t.Context())
	texts := 0
	for _, event := range edge.Events() {
		if strings.Contains(event, `"chunkType":"text"`) {
			texts++
		}
	}
	if texts != 20 || !edge.Ended() {
		t.Error("texts", texts, "ended", edge.Ended())
	}
}
