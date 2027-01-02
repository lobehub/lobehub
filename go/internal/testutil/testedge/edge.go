// Package testedge is a stand-in for the gateway Worker that keeps the events of
// runs. It takes what the real one takes, and takes its time.
package testedge

import (
	"crypto/rand"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/lobehub/lobehub/go/internal/bridge"
)

const (
	maxFrame = 1 << 20
	maxBatch = 64
)

// Edge serves one agent bridge.
type Edge struct {
	Config bridge.Config
	// Delay is how long every batch takes.
	Delay time.Duration
	// Refuses says whether it refuses an event. Set it before the first one.
	Refuses func(event string) bool
	// Breaks says whether the connection breaks instead of an answer to the
	// batch with this number, which it has taken.
	Breaks func(batch int) bool

	mu      sync.Mutex
	batches [][]string
	refused int
	events  map[string]string
	// last is the last frame of every publisher.
	last    map[string]frame
	order   []string
	ended   bool
	problem []string
}

type item struct {
	Type    string          `json:"type"`
	EventID string          `json:"eventId"`
	Event   json.RawMessage `json:"event"`
}

type frame struct {
	ID       string          `json:"id"`
	Type     string          `json:"type"`
	Instance string          `json:"instance"`
	Seq      int             `json:"seq"`
	Payload  json.RawMessage `json:"payload"`
}

// Start runs one until the test ends.
func Start(t *testing.T, delay time.Duration) *Edge {
	t.Helper()
	e := &Edge{Delay: delay, events: map[string]string{}, last: map[string]frame{}}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if ws, err := websocket.Accept(w, r, nil); err == nil {
			defer ws.CloseNow()
			e.serve(t, ws)
		}
	}))
	t.Cleanup(server.Close)
	e.Config = bridge.Config{Role: "agent", URL: strings.Replace(server.URL, "http", "ws", 1), Token: rand.Text() + rand.Text(), Version: 1}
	return e
}

func (e *Edge) serve(t *testing.T, ws *websocket.Conn) {
	say := func(value any) bool {
		raw, _ := json.Marshal(value)
		return ws.Write(t.Context(), websocket.MessageText, raw) == nil
	}
	ws.SetReadLimit(2 * maxFrame)
	if !say(map[string]any{"type": "hello", "role": "agent", "protocol": 1, "routeVersion": 1, "maxFrameBytes": maxFrame, "windowBytes": 4 * maxFrame}) {
		return
	}
	for {
		_, raw, err := ws.Read(t.Context())
		if err != nil {
			return
		}
		var f frame
		if json.Unmarshal(raw, &f) != nil {
			e.wrong("not JSON")
			return
		}
		answer := map[string]any{"type": "ack", "id": f.ID, "seq": f.Seq}
		switch f.Type {
		case "open":
			e.mu.Lock()
			e.last[f.Instance] = f
			e.mu.Unlock()
		case "batch":
			time.Sleep(e.Delay)
			if len(raw) > maxFrame {
				e.wrong("a frame is too large")
			}
			taken, number := e.next(f)
			if !taken {
				answer = map[string]any{"type": "reject", "id": f.ID, "seq": f.Seq, "code": "invalid_delivery"}
				break
			}
			if number > 0 && e.Breaks != nil && e.Breaks(number) {
				return
			}
		}
		if !say(answer) {
			return
		}
	}
}

func (e *Edge) wrong(what string) {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.problem = append(e.problem, what)
}

// next takes the batch of a frame. One that came before is not taken again and
// has no number: the bridge repeats it when the connection breaks.
func (e *Edge) next(f frame) (bool, int) {
	e.mu.Lock()
	defer e.mu.Unlock()
	last := e.last[f.Instance]
	if f.ID == last.ID && f.Seq == last.Seq && string(f.Payload) == string(last.Payload) {
		return true, 0
	}
	if f.Seq != last.Seq+1 {
		e.problem = append(e.problem, "a batch out of order")
	}
	taken, number := e.take(f.Payload)
	if taken {
		e.last[f.Instance] = f
	}
	return taken, number
}

// take keeps all of a batch or nothing. The caller holds the lock.
func (e *Edge) take(payload json.RawMessage) (bool, int) {
	var batch []item
	refuse := func(why string) (bool, int) {
		if why != "" {
			e.problem = append(e.problem, why)
		}
		e.refused++
		return false, 0
	}
	if json.Unmarshal(payload, &batch) != nil || len(batch) == 0 || len(batch) > maxBatch {
		return refuse("a batch of the wrong size")
	}
	var ids []string
	for i, one := range batch {
		if slices.Contains(ids, one.EventID) {
			return refuse("an event twice in a batch")
		}
		if one.Type == "end" && i < len(batch)-1 {
			return refuse("something after the end")
		}
		if e.Refuses != nil && e.Refuses(string(one.Event)) {
			return refuse("")
		}
		old, seen := e.events[one.EventID]
		if seen && old != string(one.Event) {
			return refuse("an event changed")
		}
		if !seen && e.ended {
			return refuse("an event after the end")
		}
		ids = append(ids, one.EventID)
	}
	for _, one := range batch {
		if _, seen := e.events[one.EventID]; !seen {
			e.events[one.EventID] = string(one.Event)
			e.order = append(e.order, one.EventID)
		}
		e.ended = e.ended || one.Type == "end"
	}
	e.batches = append(e.batches, ids)
	return true, len(e.batches)
}

// Take keeps one event that came another way, unless it has to be refused.
func (e *Edge) Take(kind, id string, event json.RawMessage) bool {
	raw, _ := json.Marshal([]item{{kind, id, event}})
	e.mu.Lock()
	defer e.mu.Unlock()
	taken, _ := e.take(raw)
	return taken
}

// Taken is how many events came, those that it had already too.
func (e *Edge) Taken() (n int) {
	for _, batch := range e.Batches() {
		n += len(batch)
	}
	return n
}

// Batches are the IDs that came together, without what was refused.
func (e *Edge) Batches() [][]string {
	e.mu.Lock()
	defer e.mu.Unlock()
	return slices.Clone(e.batches)
}

// Refused is how many batches it refused.
func (e *Edge) Refused() int {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.refused
}

// Events are what it took, in order.
func (e *Edge) Events() (events []string) {
	e.mu.Lock()
	defer e.mu.Unlock()
	for _, id := range e.order {
		events = append(events, e.events[id])
	}
	return events
}

// Ended reports whether the end arrived.
func (e *Edge) Ended() bool {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.ended
}

// Check fails the test if the real one would have refused something that it was
// not told to refuse.
func (e *Edge) Check(t *testing.T) {
	t.Helper()
	e.mu.Lock()
	defer e.mu.Unlock()
	for _, problem := range e.problem {
		t.Error(problem)
	}
}
