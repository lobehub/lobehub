package gateway

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/lobehub/lobehub/go/agent/bridge"
	"github.com/lobehub/lobehub/go/agent/testticket"
)

func TestDrainRejectsNewWorkAndFinishesAcceptedStreams(t *testing.T) {
	cfg := Config{ServiceToken: rand.Text() + rand.Text(), Keys: testticket.Keys(), MaxWindows: 1, MaxPublishers: 1, AllowedOrigins: []string{"https://example.test"}}
	s := replica(t, cfg)
	browser := s.dial(t, "owner")
	ws, res, err := websocket.Dial(t.Context(), s.url+browserPath, nil)
	if err == nil || ws != nil || res == nil || res.StatusCode != 503 {
		t.Fatal("window capacity not enforced")
	}
	p := s.publisher(t, s.init)
	other := s.init
	other.OperationID = "op2"
	if _, err := Open(t.Context(), s.url, cfg.ServiceToken, "", other); err == nil {
		t.Fatal("publisher capacity not enforced")
	}
	ctx, stop := context.WithTimeout(t.Context(), 20*time.Millisecond)
	defer stop()
	if !errors.Is(s.Drain(ctx), context.DeadlineExceeded) {
		t.Fatal("drain abandoned an active publisher")
	}
	check := httptest.NewRecorder()
	s.ServeHTTP(check, httptest.NewRequest(http.MethodGet, "/readyz", nil))
	if check.Code != 503 {
		t.Fatal("draining gateway ready")
	}
	publish(t, p, "chunk", event("stream_chunk", "retained"))
	if err := p.End(t.Context(), "end", json.RawMessage(done)); err != nil {
		t.Fatal(err)
	}
	if err := s.Drain(t.Context()); err != nil {
		t.Fatal(err)
	}
	if s.stats()["active_publish_streams"] != 0 || s.stats()["rejected"] < 2 {
		t.Fatal(s.stats())
	}
	if _, err := Open(t.Context(), s.url, cfg.ServiceToken, "", other); err == nil {
		t.Fatal("draining publisher opened")
	}
	write(t, browser, request{Type: "heartbeat"})
	receiveKind(t, browser, "heartbeat_ack")
}

func TestRoutingRejectsPureDOAndWrongRevision(t *testing.T) {
	cfg := Config{Mode: "do", ServiceToken: rand.Text() + rand.Text(), Keys: testticket.Keys()}
	if gw, err := New(cfg); err == nil {
		gw.Close()
		t.Fatal("go-v1 pure DO accepted")
	}
	cfg.Mode = "hybrid"
	if gw, err := New(cfg); err == nil {
		gw.Close()
		t.Fatal("hybrid without a peer")
	}
	cfg.Mode = "standalone"
	cfg.AgentRouteVersion = 2
	s := replica(t, cfg)
	if _, err := Open(t.Context(), s.url, cfg.ServiceToken, "", s.init); err == nil {
		t.Fatal("old route admitted")
	}
	next := s.init
	next.RouteVersion = 2
	p := s.publisher(t, next)
	publish(t, p, "start", event("stream_start", ""))
	cfg.AgentBridge = &bridge.Config{URL: "ws://127.0.0.1:1", Version: 2, Role: "agent", Token: rand.Text() + rand.Text()}
	if gw, err := New(cfg); err == nil {
		gw.Close()
		t.Fatal("DO bridge enabled in standalone mode")
	}
	cfg.Mode = "hybrid"
	hybrid := replica(t, cfg)
	if _, err := Open(t.Context(), hybrid.url, cfg.ServiceToken, "", next); err == nil {
		t.Fatal("failed bridge fell back to local")
	}
	if hybrid.stats()["retained"] != 0 {
		t.Fatal("another authority accepted the operation")
	}
}
