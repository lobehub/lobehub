package agentgateway

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/coder/websocket"

	"github.com/lobehub/lobehub/go/internal/testutil/testticket"
)

func TestAllowedOrigins(t *testing.T) {
	s := newTestServer(t)
	for _, origin := range []string{"*", "https://*.example.test", "https://example.test/path", "ws://example.test", "https://user:password@example.test"} {
		cfg := s.cfg
		cfg.AllowedOrigins = []string{origin}
		if gw, err := New(cfg); err == nil {
			_ = gw.Close()
			t.Errorf("accepted origin %q", origin)
		}
	}
	for _, origin := range []string{"https://example.test.invalid", "http://example.test"} {
		ws, resp, err := websocket.Dial(t.Context(), s.url+browserPath, &websocket.DialOptions{HTTPHeader: http.Header{"Origin": {origin}}})
		if err == nil {
			_ = ws.CloseNow()
			t.Fatalf("allowed unexpected Origin %s", origin)
		}
		if resp == nil || resp.StatusCode != http.StatusForbidden {
			t.Fatalf("wrong response for %s: %v", origin, resp)
		}
	}
}

func TestServiceAuthentication(t *testing.T) {
	s := newTestServer(t)
	for _, change := range []func(*Config){
		func(cfg *Config) { cfg.Keys = nil },
		func(cfg *Config) { cfg.ServiceToken = "" },
		func(cfg *Config) { cfg.ServiceToken = cfg.ServiceToken[:30] },
		func(cfg *Config) { cfg.AdminToken = cfg.ServiceToken },
	} {
		cfg := s.cfg
		change(&cfg)
		if gw, err := New(cfg); err == nil {
			_ = gw.Close()
			t.Fatal("accepted unsafe configuration")
		}
	}
	browserTicket := testticket.Browser(t, "owner")
	if p, err := Open(t.Context(), s.url, browserTicket, "", nil, s.init); err == nil {
		_ = p.Close()
		t.Fatal("accepted browser ticket on publisher endpoint")
	}
	if p, err := Open(t.Context(), "file:///wrong", s.cfg.ServiceToken, "", nil, s.init); err == nil {
		_ = p.Close()
		t.Fatal("accepted invalid URL")
	}
	redirected := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, s.url+publishPath, http.StatusTemporaryRedirect)
	}))
	defer redirected.Close()
	if p, err := Open(t.Context(), redirected.URL, s.cfg.ServiceToken, "", nil, s.init); err == nil {
		_ = p.Close()
		t.Fatal("followed publisher redirect")
	}
}

func TestGatewayDrainsHijackedConnections(t *testing.T) {
	s := newTestServer(t)
	b := s.dial(t, "owner")
	p := s.publisher(t, s.init)
	read(t, b, "op_lifecycle")
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	if _, _, err := b.Read(t.Context()); err == nil {
		t.Fatal("browser remained connected")
	}
	if err := p.Publish(t.Context(), "late", event("stream_chunk", "late")); err == nil {
		t.Fatal("publisher remained connected")
	}
	for path, code := range map[string]int{"/readyz": 503, "/healthz": 200, browserPath: 503} {
		w := httptest.NewRecorder()
		s.ServeHTTP(w, httptest.NewRequest(http.MethodGet, path, nil))
		if w.Code != code {
			t.Fatalf("wrong shutdown status for %s: %d", path, w.Code)
		}
	}
}

func TestQueuePressureOnlyCancelsSlowSubscriber(t *testing.T) {
	stopped := false
	b := browser{queue: make(chan [][]byte, 1), cancel: func() { stopped = true }}
	b.enqueue([]byte("one"))
	if stopped {
		t.Fatal("closed initial subscription")
	}
	b.enqueue([]byte("two"))
	if !stopped {
		t.Fatal("blocked subscriber was not canceled")
	}
	if pending := b.queuedBytes.Load(); pending != 3 {
		t.Errorf("unaccepted frame was charged to slow subscriber: %d bytes", pending)
	}
	stopped = false
	b2 := browser{queue: make(chan [][]byte, 1), cancel: func() { stopped = true }}
	b2.enqueue([]byte(strings.Repeat("x", maxPendingBytes+1)))
	if !stopped {
		t.Fatal("subscriber exceeded byte cap")
	}
	if pending := b2.queuedBytes.Load(); pending != 0 {
		t.Errorf("rejected replay still charged: %d bytes", pending)
	}
	b2.enqueue([]byte("late"))
	if b2.queuedBytes.Load() != 0 || len(b2.queue) != 0 {
		t.Error("canceled subscriber still accepts work")
	}
}
