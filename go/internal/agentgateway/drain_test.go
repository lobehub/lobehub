package agentgateway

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

	"github.com/lobehub/lobehub/go/internal/bridge"
	"github.com/lobehub/lobehub/go/internal/testutil/testticket"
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
	if _, err := Open(t.Context(), s.url, cfg.ServiceToken, "", nil, other); err == nil {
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
	if _, err := Open(t.Context(), s.url, cfg.ServiceToken, "", nil, other); err == nil {
		t.Fatal("draining publisher opened")
	}
	write(t, browser, request{Type: "heartbeat"})
	receiveKind(t, browser, "heartbeat_ack")
}

// Those that connect learn some time later that this gateway leaves.
func TestAGatewayThatLeavesStillTakesNewWork(t *testing.T) {
	cfg := Config{ServiceToken: rand.Text() + rand.Text(), Keys: testticket.Keys(), AllowedOrigins: []string{"https://example.test"}}
	s := replica(t, cfg)
	status := func(path string) int {
		r := httptest.NewRequest(http.MethodGet, path, nil)
		r.Header.Set("Authorization", "Bearer "+cfg.ServiceToken)
		w := httptest.NewRecorder()
		s.ServeHTTP(w, r)
		return w.Code
	}
	s.Leave()
	if a, b, c := status("/readyz"), status("/healthz"), status("/internal/v1/route"); a != 503 || b != 200 || c != 200 || s.stats()["draining"] != 1 {
		t.Fatal(a, b, c, s.stats()["draining"])
	}
	browser := s.dial(t, "owner")
	p := s.publisher(t, s.init)
	publish(t, p, "chunk", event("stream_chunk", "late"))
	write(t, browser, request{Type: "heartbeat"})
	if err := p.End(t.Context(), "end", json.RawMessage(done)); err != nil {
		t.Fatal(err)
	}
	if err := s.Drain(t.Context()); err != nil {
		t.Fatal(err)
	}
	if got := status("/internal/v1/route"); got != 503 {
		t.Fatal("a gateway that drains can still be chosen", got)
	}
}

func TestRoutingRejectsAWrongRevision(t *testing.T) {
	cfg := Config{ServiceToken: rand.Text() + rand.Text(), Keys: testticket.Keys()}
	cfg.AgentRouteVersion = 2
	s := replica(t, cfg)
	if _, err := Open(t.Context(), s.url, cfg.ServiceToken, "", nil, s.init); err == nil {
		t.Fatal("old route admitted")
	}
	next := s.init
	next.RouteVersion = 2
	p := s.publisher(t, next)
	publish(t, p, "start", event("stream_start", ""))
	cfg.AgentBridge = &bridge.Config{URL: "ws://127.0.0.1:1", Version: 2, Role: "agent", Token: rand.Text() + rand.Text()}
	hybrid := replica(t, cfg)
	if _, err := Open(t.Context(), hybrid.url, cfg.ServiceToken, "", nil, next); err == nil {
		t.Fatal("failed bridge fell back to local")
	}
	if hybrid.stats()["retained"] != 0 {
		t.Fatal("another authority accepted the operation")
	}
}
