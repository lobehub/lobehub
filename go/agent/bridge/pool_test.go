package bridge

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
)

func testPool(t *testing.T, handler func(*websocket.Conn)) (*Pool, *atomic.Int32) {
	t.Helper()
	return rolePool(t, "agent", handler)
}

func rolePool(t *testing.T, role string, handler func(*websocket.Conn)) (*Pool, *atomic.Int32) {
	t.Helper()
	var calls atomic.Int32
	token := rand.Text() + rand.Text()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.Header.Get("Authorization") != "Bearer "+token || r.URL.Path != path || r.URL.Query().Get("routeVersion") != "2" {
			t.Error("misrouted request")
			http.Error(w, "invalid", 401)
			return
		}
		ws, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		defer ws.CloseNow()
		if wsjson.Write(t.Context(), ws, map[string]any{"type": "hello", "protocol": 1, "role": role, "routeVersion": 2, "maxFrameBytes": 4096, "windowBytes": 8192}) != nil {
			return
		}
		handler(ws)
	}))
	t.Cleanup(server.Close)
	pool, err := New(Config{Role: role, Token: token, URL: strings.Replace(server.URL, "http", "ws", 1), Version: 2, Idle: 80 * time.Millisecond})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	return pool, &calls
}

func acquire(t *testing.T, p *Pool) *Stream {
	t.Helper()
	s, err := p.Acquire("target", "scope", rand.Text(), 1)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	return s
}

func TestLostAcknowledgement(t *testing.T) {
	var mu sync.Mutex
	var original []byte
	p, dials := testPool(t, func(c *websocket.Conn) {
		_, raw, err := c.Read(t.Context())
		if err != nil {
			return
		}
		mu.Lock()
		if original == nil {
			original = raw
			mu.Unlock()
			return
		}
		if string(original) != string(raw) {
			t.Error("changed request after unknown ACK")
		}
		mu.Unlock()
		var f frame
		if err = json.Unmarshal(raw, &f); err != nil {
			t.Error(err)
			return
		}
		_ = wsjson.Write(t.Context(), c, reply{ID: f.ID, Seq: f.Seq, Type: "ack"})
		_, _, _ = c.Read(t.Context())
	})
	s := acquire(t, p)
	if dials.Load() != 0 {
		t.Fatal("dialed before work")
	}
	if err := s.Call(t.Context(), "batch", "payload", nil); err != nil {
		t.Fatal(err)
	}
	if dials.Load() != 2 {
		t.Fatal("missing reconnect")
	}
}

func TestMultiplexAndIdleGeneration(t *testing.T) {
	const count = 12
	p, dials := testPool(t, func(c *websocket.Conn) {
		batch := make([]frame, count)
		for i := range batch {
			if err := wsjson.Read(t.Context(), c, &batch[i]); err != nil {
				return
			}
		}
		for i := len(batch) - 1; i >= 0; i-- {
			f := batch[i]
			raw, _ := json.Marshal(f.Payload)
			_ = wsjson.Write(t.Context(), c, reply{Type: "ack", ID: f.ID, Seq: f.Seq, Payload: raw})
		}
		_, _, _ = c.Read(t.Context())
	})
	var wg sync.WaitGroup
	for i := range count {
		s := acquire(t, p)
		wg.Go(func() {
			defer s.Close()
			ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
			defer cancel()
			var out int
			if err := s.Call(ctx, "batch", i, &out); err != nil || out != i {
				t.Errorf("multiplex %d got %d %v", i, out, err)
			}
		})
	}
	wg.Wait()
	if dials.Load() != 1 {
		t.Fatal("parallel first use dialed multiple sockets")
	}
	fresh := acquire(t, p)
	time.Sleep(120 * time.Millisecond)
	if current, frames := p.Stats(); current != 1 || frames != count {
		t.Fatal(current, frames)
	}
	if err := fresh.Call(t.Context(), "batch", strings.Repeat("x", 5000), nil); !errors.Is(err, ErrBusy) {
		t.Fatal(err)
	}
	fresh.Close()
	deadline := time.Now().Add(2 * time.Second)
	for {
		if current, _ := p.Stats(); current == 0 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("idle connection not reclaimed")
		}
		time.Sleep(10 * time.Millisecond)
	}
	if dials.Load() != 1 {
		t.Fatal("dialed without active jobs")
	}
}

func TestCancellationAndExplicitRejection(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	p, dials := testPool(t, func(c *websocket.Conn) {
		var msg frame
		if wsjson.Read(t.Context(), c, &msg) != nil {
			return
		}
		cancel()
		if wsjson.Read(t.Context(), c, &msg) != nil {
			return
		}
		_ = wsjson.Write(t.Context(), c, reply{Type: "reject", ID: msg.ID, Seq: msg.Seq, Code: "stale"})
		_, _, _ = c.Read(t.Context())
	})
	a, b := acquire(t, p), acquire(t, p)
	if err := a.Call(ctx, "open", nil, nil); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	if err := b.Call(t.Context(), "open", nil, nil); err == nil || !strings.Contains(err.Error(), "stale") {
		t.Fatal(err)
	}
	if dials.Load() != 1 {
		t.Fatal("stream cancellation closed another stream or retried rejection")
	}
}

func TestNoFallbackOnUnauthorizedOrPlaintext(t *testing.T) {
	cfg := Config{Role: "device", URL: "ws://example.com", Version: 1, Token: rand.Text() + rand.Text()}
	if _, err := New(cfg); err == nil {
		t.Fatal("plaintext accepted")
	}
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		http.Error(w, "unauthorized", 401)
	}))
	defer server.Close()
	cfg.URL = strings.Replace(server.URL, "http", "ws", 1)
	p, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer p.Close()
	if err = acquire(t, p).Call(t.Context(), "lookup", nil, nil); !errors.Is(err, ErrAuth) || calls.Load() != 1 {
		t.Fatal(err, calls.Load())
	}
}

// Connections open on demand, so having none says nothing. What fails and what
// breaks in use has to show.
func TestABridgeThatIsDownShows(t *testing.T) {
	var status atomic.Int32
	status.Store(503)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if code := status.Load(); code != 0 {
			http.Error(w, "away", int(code))
			return
		}
		ws, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		defer ws.CloseNow()
		_ = wsjson.Write(r.Context(), ws, map[string]any{"type": "hello", "protocol": 1, "role": "agent", "routeVersion": 1, "maxFrameBytes": 4096, "windowBytes": 8192})
		for {
			var f frame
			if wsjson.Read(r.Context(), ws, &f) != nil {
				return
			}
			if f.Type == "die" && f.Seq == 2 {
				return
			}
			_ = wsjson.Write(r.Context(), ws, reply{Type: "ack", ID: f.ID, Seq: f.Seq})
		}
	}))
	defer server.Close()
	var out bytes.Buffer
	before := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&out, nil)))
	defer slog.SetDefault(before)
	p, err := New(Config{Role: "agent", URL: strings.Replace(server.URL, "http", "ws", 1), Version: 1, Token: rand.Text() + rand.Text(), Idle: 20 * time.Millisecond})
	if err != nil {
		t.Fatal(err)
	}
	defer p.Close()
	if b := p.Budget(); !b.Up {
		t.Fatal("down before anything was tried")
	}
	s := acquire(t, p)
	if s.Call(t.Context(), "open", nil, nil) == nil {
		t.Fatal("connected")
	}
	// It tries twice, and says so once.
	if b := p.Budget(); b.Up || b.Failed != 2 || b.Dials != 2 || strings.Count(out.String(), "a bridge cannot connect") != 1 || !strings.Contains(out.String(), "role=agent reason=unavailable") {
		t.Fatal(b, out.String())
	}
	status.Store(401)
	_ = s.Call(t.Context(), "open", nil, nil)
	if b := p.Budget(); b.Failed != 3 || !strings.Contains(out.String(), "role=agent reason=unauthorized") {
		t.Fatal(b, out.String())
	}
	// Whoever gave up waiting says nothing about the bridge.
	gone, cancel := context.WithCancel(t.Context())
	cancel()
	_ = s.Call(gone, "open", nil, nil)
	status.Store(0)
	if err := s.Call(t.Context(), "open", nil, nil); err != nil {
		t.Fatal(err)
	}
	if b := p.Budget(); !b.Up || b.Failed != 3 || b.Broken != 0 || !strings.Contains(out.String(), "a bridge connects again") {
		t.Fatal(b, out.String())
	}
	_ = s.Call(t.Context(), "die", nil, nil)
	if b := p.Budget(); b.Broken == 0 {
		t.Fatal(b)
	}
	broken := p.Budget().Broken
	s.Close()
	for deadline := time.Now().Add(3 * time.Second); p.Budget().Connections > 0; time.Sleep(5 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatal("not closed")
		}
	}
	if b := p.Budget(); b.Broken != broken {
		t.Fatal("an idle connection that was closed counts as broken", b)
	}
}

// Both ends have the version in their code. A peer of another release may answer
// a handshake that it should have refused.
func TestAPeerWithAnotherRouteVersionIsRefused(t *testing.T) {
	var version atomic.Uint64
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ws, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		defer ws.CloseNow()
		if wsjson.Write(t.Context(), ws, map[string]any{"type": "hello", "protocol": 1, "role": "agent", "routeVersion": version.Load(), "maxFrameBytes": 4096, "windowBytes": 8192}) != nil {
			return
		}
		var f frame
		if wsjson.Read(t.Context(), ws, &f) == nil {
			_ = wsjson.Write(t.Context(), ws, reply{ID: f.ID, Seq: f.Seq, Type: "ack"})
			_, _, _ = ws.Read(t.Context())
		}
	}))
	defer server.Close()
	for peer, want := range map[uint64]error{0: ErrProtocol, RouteVersion: nil, RouteVersion + 1: ErrProtocol} {
		version.Store(peer)
		pool, err := New(Config{Role: "agent", Token: rand.Text() + rand.Text(), URL: strings.Replace(server.URL, "http", "ws", 1), Version: RouteVersion})
		if err != nil {
			t.Fatal(err)
		}
		if err := acquire(t, pool).Call(t.Context(), "open", nil, nil); !errors.Is(err, want) {
			t.Errorf("a peer with version %d: %v", peer, err)
		}
		pool.Close()
	}
}
