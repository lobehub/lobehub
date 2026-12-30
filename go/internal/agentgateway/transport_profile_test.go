package agentgateway

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"

	"github.com/lobehub/lobehub/go/internal/bridge"
)

// Both variants use the production Worker publisher and forwarding loop.
// The synthetic HTTP link exists only in this test. It uses keep-alive and
// the same authenticated per-target envelope as the WebSocket link.
const profileIdle = 100 * time.Millisecond

type httpProfileLink struct {
	init                 Init
	client               *http.Client
	token, url, instance string
	seq                  int
}

func (*httpProfileLink) Close()                    {}
func (*httpProfileLink) Connecting() time.Duration { return 0 }
func (s *httpProfileLink) Call(ctx context.Context, kind string, payload, out any) error {
	s.seq++
	id := rand.Text()
	raw := encode(map[string]any{"type": kind, "id": id, "streamId": s.init.StreamID, "instance": s.instance, "epoch": s.init.Epoch, "seq": s.seq, "payload": payload})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, s.url, bytes.NewReader(raw))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+s.token)
	req.Header.Set("Content-Type", "application/json")
	res, err := s.client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	body, err := io.ReadAll(res.Body)
	var reply struct {
		ID, Type string
		Seq      int
		Payload  json.RawMessage
	}
	if err != nil || res.StatusCode != 200 || json.Unmarshal(body, &reply) != nil || reply.Type != "ack" || reply.ID != id || reply.Seq != s.seq {
		return errors.New("HTTP baseline acknowledgement mismatch")
	}
	if out != nil {
		return json.Unmarshal(reply.Payload, out)
	}
	return nil
}

// Include the HTTP upgrade, headers, masks, envelopes and replies. No TLS
// termination, IP or link headers are part of these local TCP payload totals.
type profileLink struct {
	net.Listener
	opened, closed, requests, upgrades, wireBytes, applicationBytes, liveIdleUS atomic.Int64
	mu                                                                          sync.Mutex
	batches                                                                     []time.Duration
	first, last, cold                                                           time.Duration
}
type profileConn struct {
	net.Conn
	link      *profileLink
	lastWrite atomic.Int64
}

func (l *profileLink) Accept() (net.Conn, error) {
	c, err := l.Listener.Accept()
	if err != nil {
		return nil, err
	}
	l.opened.Add(1)
	return &profileConn{Conn: c, link: l}, nil
}
func (c *profileConn) Read(b []byte) (int, error) {
	n, err := c.Conn.Read(b)
	c.link.wireBytes.Add(int64(n))
	return n, err
}
func (c *profileConn) Write(b []byte) (int, error) {
	n, err := c.Conn.Write(b)
	c.link.wireBytes.Add(int64(n))
	c.lastWrite.Store(time.Now().UnixMicro())
	return n, err
}
func (c *profileConn) Close() error {
	err := c.Conn.Close()
	if err == nil {
		c.link.liveIdleUS.Add(time.Now().UnixMicro() - c.lastWrite.Load())
		c.link.closed.Add(1)
	}
	return err
}
func (l *profileLink) serve(fn http.HandlerFunc) *httptest.Server {
	s := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		l.requests.Add(1)
		if r.Header.Get("Upgrade") != "" {
			l.upgrades.Add(1)
		}
		fn(w, r)
	}))
	l.Listener = s.Listener
	s.Listener = l
	s.Start()
	return s
}

func (l *profileLink) record(seq int, start time.Time) {
	elapsed := time.Since(start)
	l.mu.Lock()
	defer l.mu.Unlock()
	switch seq {
	case 1:
		l.cold = max(l.cold, elapsed)
	case 102:
		l.last = max(l.last, elapsed)
	default:
		if seq == 2 {
			l.first = max(l.first, elapsed)
		}
		l.batches = append(l.batches, elapsed)
	}
}
func (l *profileLink) report(t *testing.T, name string) {
	t.Helper()
	l.mu.Lock()
	defer l.mu.Unlock()
	if len(l.batches) != 200 || l.closed.Load() != l.opened.Load() || l.closed.Load() == 0 {
		t.Fatal(name, len(l.batches), l.opened.Load(), l.closed.Load())
	}
	slices.Sort(l.batches)
	t.Logf("%s requests=%d ws_upgrades=%d tcp=%d closed=%d bytes=%d cold_open_us=%d first_batch_us=%d p50_us=%d p95_us=%d terminal_us=%d mean_idle_us=%d",
		name, l.requests.Load(), l.upgrades.Load(), l.opened.Load(), l.closed.Load(), l.wireBytes.Load(), l.cold.Microseconds(), l.first.Microseconds(), l.batches[99].Microseconds(), l.batches[189].Microseconds(), l.last.Microseconds(), l.liveIdleUS.Load()/l.closed.Load())
}

type measuredAgentLink struct {
	agentLink
	hop *profileLink
	seq int
}

func (m *measuredAgentLink) Call(ctx context.Context, kind string, payload, out any) error {
	m.seq++
	start := time.Now()
	err := m.agentLink.Call(ctx, kind, payload, out)
	m.hop.record(m.seq, start)
	return err
}

func profileGatewayTransport(t *testing.T) {
	t.Helper()
	if os.Getenv("AGENT_RUNTIME_LOAD_ISOLATED") != "1" {
		t.Skip("run in the network-isolated load fixture")
	}
	var bytesPerRun int64
	for _, mode := range []string{"http", "ws"} {
		t.Run(mode, func(t *testing.T) {
			upstream, edge := new(profileLink), new(profileLink)
			token := rand.Text() + rand.Text()
			var mu sync.Mutex
			seen := map[string]int{}
			ack := func(target string, raw []byte) []byte {
				var f struct {
					ID, StreamID, Type string
					Seq                int
					Payload            json.RawMessage
				}
				if json.Unmarshal(raw, &f) != nil {
					t.Error("invalid edge frame")
					return nil
				}
				mu.Lock()
				defer mu.Unlock()
				seen[target]++
				if f.ID == "" || f.StreamID != target || f.Seq != seen[target] || (f.Seq == 1) != (f.Type == "open") {
					t.Error("misrouted or duplicate request")
				}
				edge.applicationBytes.Add(int64(len(raw)))
				return encode(map[string]any{"type": "ack", "id": f.ID, "seq": f.Seq, "payload": map[string]int{"accepted": 1}})
			}
			receiver := edge.serve(func(w http.ResponseWriter, r *http.Request) {
				if r.Header.Get("Authorization") != "Bearer "+token {
					w.WriteHeader(401)
					return
				}
				target := r.URL.Query().Get("target")
				if r.Method == http.MethodPost {
					raw, err := io.ReadAll(r.Body)
					if err != nil {
						t.Error(err)
						return
					}
					w.Header().Set("Content-Type", "application/json")
					_, _ = w.Write(ack(target, raw))
					return
				}
				ws, err := websocket.Accept(w, r, nil)
				if err != nil {
					return
				}
				defer ws.CloseNow()
				if wsjson.Write(t.Context(), ws, map[string]any{"type": "hello", "role": "agent", "protocol": 1, "routeVersion": 1, "maxFrameBytes": 1 << 20, "windowBytes": 4 << 20, "capabilities": []string{"open", "batch"}}) != nil {
					return
				}
				for {
					_, raw, err := ws.Read(t.Context())
					if err != nil {
						return
					}
					if ws.Write(t.Context(), websocket.MessageText, ack(target, raw)) != nil {
						return
					}
				}
			})
			defer receiver.Close()

			pool, err := bridge.New(bridge.Config{Role: "agent", URL: strings.Replace(receiver.URL, "http", "ws", 1), Token: token, Version: 1, Idle: profileIdle})
			if err != nil {
				t.Fatal(err)
			}
			defer pool.Close()
			client := &http.Client{Transport: &http.Transport{IdleConnTimeout: profileIdle}}
			defer client.CloseIdleConnections()
			acquire := func(init Init, _ context.CancelFunc) (agentLink, error) {
				m := &measuredAgentLink{hop: edge}
				if mode == "ws" {
					stream, err := pool.Acquire(init.OperationID, init.UserID, init.StreamID, init.Epoch)
					if err != nil {
						return nil, err
					}
					m.agentLink = stream
				} else {
					url := receiver.URL + "/internal/agent-runtime/v1/batch?protocol=1&routeVersion=1&scope=" + init.UserID + "&target=" + init.OperationID
					m.agentLink = &httpProfileLink{init: init, token: token, url: url, instance: rand.Text(), client: client}
				}
				return m, nil
			}
			service := rand.Text() + rand.Text()
			proxy := &Server{cfg: Config{MaxPublishers: 2}}
			front := upstream.serve(func(w http.ResponseWriter, r *http.Request) {
				if r.Header.Get("Authorization") != "Bearer "+service {
					w.WriteHeader(401)
					return
				}
				ws, err := websocket.Accept(w, r, nil)
				if err != nil {
					return
				}
				defer ws.CloseNow()
				proxy.forwardPublisher(t.Context(), ws, 1, acquire)
			})
			defer front.Close()
			var publishers []*Publisher
			for i := range 2 {
				id := "op_1798459200000_agt_a_tpc_profile_" + strconv.Itoa(i) + "_go_0123456789abcdef"
				start := time.Now()
				p, err := Open(t.Context(), front.URL, service, "", nil, Init{OperationID: id, StreamID: id, UserID: "owner", Epoch: 1})
				if err != nil {
					t.Fatal(err)
				}
				upstream.record(1, start)
				publishers = append(publishers, p)
				defer p.Close()
			}
			for i := range 100 {
				for _, p := range publishers {
					e := event("stream_chunk", strings.Repeat("x", 256))
					start := time.Now()
					publish(t, p, fmt.Sprintf("chunk-%03d", i), e)
					upstream.record(i+2, start)
				}
			}
			for _, p := range publishers {
				start := time.Now()
				if err := p.End(t.Context(), "end", json.RawMessage(done)); err != nil {
					t.Fatal(err)
				}
				upstream.record(102, start)
				_ = p.Close()
			}
			deadline := time.Now().Add(3 * time.Second)
			for (edge.closed.Load() != edge.opened.Load() || upstream.closed.Load() != 2 || pool.Budget().IdleCloses != pool.Budget().Handshakes) && time.Now().Before(deadline) {
				time.Sleep(time.Millisecond)
			}
			upstream.report(t, "worker_to_gateway")
			edge.report(t, "gateway_to_receiver")
			mu.Lock()
			defer mu.Unlock()
			if seen["op_1798459200000_agt_a_tpc_profile_0_go_0123456789abcdef"] != 102 || seen["op_1798459200000_agt_a_tpc_profile_1_go_0123456789abcdef"] != 102 || len(seen) != 2 || upstream.requests.Load() != 2 || upstream.upgrades.Load() != 2 {
				t.Fatal(seen)
			}
			b := pool.Budget()
			if b.Pending != 0 || b.Bytes != 0 || b.Streams != 0 || b.Connections != 0 || b.Reconnects != 0 {
				t.Fatal(b)
			}
			if mode == "ws" {
				if edge.applicationBytes.Load() != bytesPerRun || edge.requests.Load() != 2 || b.Handshakes != 2 || b.Acknowledged != 204 || b.IdleCloses != 2 {
					t.Fatal("unexpected profile", edge.applicationBytes.Load(), bytesPerRun, b)
				}
			} else {
				if edge.requests.Load() != 204 || edge.upgrades.Load() != 0 || b.Dials != 0 {
					t.Fatal("unexpected baseline")
				}
				bytesPerRun = edge.applicationBytes.Load()
			}
			t.Logf("2 targets, 100 batches each, 204 frames per hop, request envelope bytes=%d, reconnects=%d", edge.applicationBytes.Load(), b.Reconnects)
		})
	}
}
