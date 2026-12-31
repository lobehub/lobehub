package agentgateway

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http/httptest"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
)

// Freeze one downstream write after the WebSocket handshake. Unlike an
// unconsumed TCP socket this works independently of OS send-buffer sizes.
type slowListener struct {
	net.Listener
	stalled atomic.Bool
	release chan struct{}
}

type slowConn struct {
	net.Conn
	gate *slowListener
}

func (l *slowListener) Accept() (net.Conn, error) {
	c, e := l.Listener.Accept()
	if e != nil {
		return nil, e
	}
	return &slowConn{c, l}, nil
}

func (c *slowConn) Write(p []byte) (int, error) {
	if c.gate.stalled.Load() {
		select {
		case <-c.gate.release:
		case <-time.After(30 * time.Second):
			return 0, net.ErrClosed
		}
	}
	return c.Conn.Write(p)
}

// N25: one stalled downstream window must be evicted without slowing
// delivery to other windows or blocking a second independent operation.
func TestFiveWindowsSlowReader(t *testing.T) {
	for _, replicated := range []bool{false, true} {
		t.Run(fmt.Sprint("replicated=", replicated), func(t *testing.T) {
			var writer, ingress *testServer
			if replicated {
				cfg := replicaConfig(t)
				writer, ingress = replica(t, cfg), replica(t, cfg)
			} else {
				writer = newTestServer(t)
				ingress = writer
			}
			initial := writer.init
			large := writer.publisher(t, initial)
			second := initial
			second.OperationID = "second"
			small := writer.publisher(t, second)
			proxy := httptest.NewUnstartedServer(ingress.Server)
			gate := &slowListener{Listener: proxy.Listener, release: make(chan struct{})}
			proxy.Listener = gate
			proxy.Start()
			defer proxy.Close()
			release := sync.OnceFunc(func() { close(gate.release) })
			defer release()
			paused := &testServer{Server: ingress.Server, url: proxy.URL, init: initial}
			subscribe := func(server *testServer, id string) *websocket.Conn {
				t.Helper()
				page := server.dial(t, "owner")
				write(t, page, request{Type: "subscribe", OperationID: id})
				if receiveKind(t, page, "resume_complete")["gap"] != false {
					t.Fatal("unexpected initial gap")
				}
				return page
			}
			subscribe(paused, initial.OperationID)
			ingress.mu.Lock()
			var lag *browser
			for b := range ingress.subscribers[initial.OperationID] {
				lag = b
			}
			ingress.mu.Unlock()
			if lag == nil {
				t.Fatal("stalled subscriber missing")
			}
			var healthy []*websocket.Conn
			for range 4 {
				healthy = append(healthy, subscribe(ingress, initial.OperationID))
			}
			write(t, healthy[0], request{Type: "subscribe", OperationID: second.OperationID})
			receiveKind(t, healthy[0], "resume_complete")
			gate.stalled.Store(true)

			const n = 20
			payload := event("tool_progress", strings.Repeat("x", 224<<10))
			var peak int64
			var latency []time.Duration
			for i := 1; i <= n; i++ {
				id := strconv.Itoa(i)
				start := time.Now()
				publish(t, large, id, payload)
				for _, page := range healthy {
					if got := receiveKind(t, page, "agent_event"); got["id"] != id || got["operationId"] != initial.OperationID {
						t.Fatal("out-of-order live frame")
					}
				}
				latency = append(latency, time.Since(start))
				peak = max(peak, lag.queuedBytes.Load())
				publish(t, small, id, event("stream_chunk", id))
				if got := receiveKind(t, healthy[0], "agent_event"); got["id"] != id || got["operationId"] != second.OperationID {
					t.Fatal("out-of-order small operation")
				}
			}
			if count := ingress.stats()["slow_windows"]; count != 1 || !lag.dropped.Load() || peak > maxPendingBytes || peak < maxPendingBytes-int64(len(payload)) {
				t.Fatalf("slow windows=%d peak=%d dropped=%v", count, peak, lag.dropped.Load())
			}
			release()
			back := ingress.dial(t, "owner")
			write(t, back, request{Type: "subscribe", OperationID: initial.OperationID, LastEventID: "1"})
			ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
			defer cancel()
			last, replayed := 0, 0
			for {
				var frame struct {
					Type, ID string
					Gap      bool
				}
				if err := wsjson.Read(ctx, back, &frame); err != nil {
					t.Fatal(err)
				}
				if frame.Type == "op_lifecycle" {
					continue
				}
				if frame.Type == "resume_complete" {
					if !frame.Gap || last != n || replayed == 0 || replayed >= n-1 {
						t.Fatal("missing clipped replay")
					}
					break
				}
				num, e := strconv.Atoi(frame.ID)
				if frame.Type != "agent_event" || e != nil || last != 0 && num != last+1 {
					t.Fatal("noncontiguous replay")
				}
				last = num
				replayed++
			}
			if err := large.End(t.Context(), "terminal", json.RawMessage(done)); err != nil {
				t.Fatal(err)
			}
			for _, page := range append(healthy, back) {
				receiveKind(t, page, "agent_event")
				receiveKind(t, page, "session_complete")
				if replicated {
					if frame := receiveKind(t, page, "resume_complete"); frame["operationId"] != initial.OperationID || frame["gap"] != false {
						t.Fatal("unexpected gap after terminal")
					}
				}
			}
			if err := small.End(t.Context(), "terminal", json.RawMessage(done)); err != nil {
				t.Fatal(err)
			}
			receiveKind(t, healthy[0], "agent_event")
			receiveKind(t, healthy[0], "session_complete")
			slices.Sort(latency)
			t.Logf("peak=%d/%d B, evicted=1, fast=4x%d, replay=%d, gap=1; publish through last fast read p95=%s max=%s", peak, maxPendingBytes, n, replayed, latency[n*95/100-1], latency[n-1])
		})
	}
}
