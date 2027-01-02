package devicegateway

import (
	"context"
	"encoding/json"
	"net/http"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func (h *Hub) waiting() int { h.mu.Lock(); defer h.mu.Unlock(); return len(h.probes) }

// until waits for something that has no event.
func until(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for end := time.Now().Add(5 * time.Second); !ok(); time.Sleep(5 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatal(what)
		}
	}
}

type probed struct {
	Result
	err  error
	took time.Duration
}

// left makes a call that nobody waits for anymore, and asks for it as the next
// worker does.
func left(t *testing.T, caller, edge *fixture, wait time.Duration) (*websocket.Conn, Request, func(context.Context) <-chan probed) {
	t.Helper()
	ws, r := edge.device(t)
	ctx, leave := context.WithCancel(caller.ctx)
	defer leave()
	go func() { _, _ = caller.Dispatch(ctx, r) }()
	edge.read(t, ws, "tool_call_request")
	open := r
	open.SessionEpoch, open.RouteVersion, open.WaitMS = 0, 0, wait.Milliseconds()
	return ws, r, func(ctx context.Context) <-chan probed {
		done, began := make(chan probed, 1), time.Now()
		go func() {
			got, err := caller.Probe(ctx, open)
			done <- probed{got, err, time.Since(began)}
		}()
		return done
	}
}

func accepts(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNoContent) }

func finish(t *testing.T, f *fixture, ws *websocket.Conn, result string) {
	t.Helper()
	if err := send(f.ctx, ws, envelope{Type: "tool_call_response", RequestID: "disp", Result: json.RawMessage(result)}); err != nil {
		t.Fatal(err)
	}
}

func TestProbeWaitsForTheResult(t *testing.T) {
	const late = `{"content":"late","success":true}`
	for _, mode := range []string{"same connection", "next connection", "goes on in the background"} {
		t.Run(mode, func(t *testing.T) {
			f := start(t, setup(t, accepts))
			ws, _, probe := left(t, f, f, 20*time.Second)
			first, second := probe(f.ctx), probe(f.ctx)
			until(t, "nobody waits", func() bool { return f.waiting() == 2 })
			want, status := late, "completed"
			switch mode {
			case "next connection":
				ws.CloseNow()
				ws, _ = f.device(t)
				if f.waiting() != 2 {
					t.Error("gave up when the device left")
				}
			case "goes on in the background":
				want, status = `{"content":"started","success":true,"state":{"completionWatch":true}}`, "pending"
			}
			began := time.Now()
			finish(t, f, ws, want)
			for _, done := range []<-chan probed{first, second, probe(f.ctx)} {
				if got := <-done; got.err != nil || got.Status != status || string(got.Result.Result) != want {
					t.Error(got)
				}
			}
			// The look at the journal of others would take longer.
			if took := time.Since(began); took > otherReplicas/2 {
				t.Errorf("took %s", took)
			}
			if f.waiting() != 0 || f.Stats().Dispatches != 1 {
				t.Error(f.waiting(), f.Stats())
			}
		})
	}
}

func TestProbeWaitsForAnotherReplica(t *testing.T) {
	caller, edge := pair(t, accepts)
	ws, _, probe := left(t, caller, edge, 20*time.Second)
	done := probe(caller.ctx)
	until(t, "nobody waits", func() bool { return caller.waiting()+edge.waiting() == 1 })
	began := time.Now()
	finish(t, edge, ws, `{"content":"late","success":true}`)
	if got := <-done; got.err != nil || got.Status != "completed" || time.Since(began) > otherReplicas+time.Second {
		t.Error(got, time.Since(began))
	}
	if edge.Stats().Dispatches != 1 {
		t.Error("sent again")
	}
}

func TestProbeStopsWaiting(t *testing.T) {
	f := start(t, setup(t, accepts))
	_, r, probe := left(t, f, f, 300*time.Millisecond)
	if got := <-probe(f.ctx); got.err != nil || got.Status != "unknown" || got.took < 300*time.Millisecond || got.took > 3*time.Second {
		t.Error("its time is over", got)
	}
	began := time.Now()
	if got, err := f.Probe(f.ctx, r); err != nil || got.Status != "unknown" || time.Since(began) > 200*time.Millisecond {
		t.Error("it may not wait", got, err, time.Since(began))
	}
	r.WaitMS, r.ActionID = 20_000, "other"
	if _, err := f.Probe(f.ctx, r); err == nil {
		t.Error("waits for a call that was not made")
	}
	r.ActionID = "act"
	ctx, leave := context.WithCancel(f.ctx)
	done := make(chan struct{})
	go func() { defer close(done); _, _ = f.Probe(ctx, r) }()
	until(t, "nobody waits", func() bool { return f.waiting() == 1 })
	leave()
	<-done
	until(t, "waits for a worker that left", func() bool { return f.waiting() == 0 })
}

// The Worker of a device learns how long it may wait. So many probes may wait for
// one user that there is always room for other calls.
func TestRemoteProbeWaits(t *testing.T) {
	const probes = 30
	var held, passed atomic.Int32
	release := make(chan struct{})
	client := remote(t, func(frame asked) (any, string) {
		var request Request
		_ = json.Unmarshal(frame.Payload, &request)
		if frame.Type == "lookup" {
			return map[string]any{"info": Info{Target: request.Target, Online: true, SessionEpoch: 7}}, ""
		}
		switch {
		case request.Arguments != nil:
			t.Error("a probe with arguments")
		case request.WaitMS == 25_000:
			held.Add(1)
			<-release
		case request.WaitMS == 0:
			passed.Add(1)
		default:
			t.Error(request.WaitMS)
		}
		return map[string]any{"result": map[string]string{"status": "unknown"}}, ""
	})
	var all sync.WaitGroup
	for range probes {
		all.Go(func() {
			call := remoteCall()
			call.WaitMS = 25_000
			if got, err := client.Probe(t.Context(), call); err != nil || got.Status != "unknown" {
				t.Error(got, err)
			}
		})
	}
	until(t, "the probes did not arrive", func() bool { return held.Load()+passed.Load() == probes })
	if held.Load() == 0 || held.Load() > 16 {
		t.Errorf("%d probes wait", held.Load())
	}
	for range 5 {
		if info, err := client.Lookup(t.Context(), remoteCall().Target); err != nil || !info.Online {
			t.Error("no room for other calls", err)
		}
	}
	close(release)
	all.Wait()
}
