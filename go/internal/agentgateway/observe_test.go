package agentgateway

import (
	"bytes"
	"crypto/rand"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/lobehub/lobehub/go/internal/bridge"
	"github.com/lobehub/lobehub/go/internal/observe"
	"github.com/lobehub/lobehub/go/internal/testutil/testticket"
)

type shown struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (s *shown) Write(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.b.Write(p)
}

func (s *shown) all() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.b.String()
}

// listen collects what this process logs, as it does in production.
func listen(t *testing.T) *shown {
	t.Helper()
	before, out := slog.Default(), &shown{}
	slog.SetDefault(observe.NewLogger(out, observe.Info{Service: "gateway"}))
	t.Cleanup(func() { slog.SetDefault(before) })
	return out
}

func scrape(t *testing.T, r *observe.Registry) string {
	t.Helper()
	w := httptest.NewRecorder()
	r.Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/metrics", nil))
	if w.Code != http.StatusOK {
		t.Fatal(w.Code, w.Body)
	}
	return w.Body.String()
}

// A run is found here by its ID: when it began to be shown, and how that ended.
func TestTheLinesOfARun(t *testing.T) {
	for _, replicated := range []bool{false, true} {
		var s *testServer
		if replicated {
			s = replica(t, replicaConfig(t))
		} else {
			s = newTestServer(t)
		}
		out := listen(t)
		p := s.publisher(t, s.init)
		publish(t, p, "e1", json.RawMessage(`{"type":"stream_chunk","data":{"content":"a private sentence"}}`))
		_ = p.Close()
		var began, over map[string]any
		for end := time.Now().Add(5 * time.Second); over == nil && time.Now().Before(end); time.Sleep(20 * time.Millisecond) {
			for _, text := range strings.Split(strings.TrimSpace(out.all()), "\n") {
				var line map[string]any
				if json.Unmarshal([]byte(text), &line) != nil || line["operationId"] != "op1" {
					continue
				}
				switch line["msg"] {
				case "a worker publishes a run":
					began = line
				case "a worker stopped publishing a run":
					over = line
				}
			}
		}
		if began == nil || began["level"] != float64(30) || began["service"] != "gateway" || began["epoch"] != float64(1) {
			t.Fatal(replicated, out.all())
		}
		if over == nil || over["events"] != float64(1) || over["ended"] != false {
			t.Fatal(replicated, out.all())
		}
		if strings.Contains(out.all(), "private sentence") {
			t.Fatal("an event is in the log")
		}
	}
}

func TestMetricsSurviveTheSharedStore(t *testing.T) {
	cfg := replicaConfig(t)
	cfg.Metrics = observe.NewRegistry(observe.Info{Service: "gateway"})
	s := replica(t, cfg)
	s.dial(t, "owner")
	s.publisher(t, s.init)
	text := scrape(t, cfg.Metrics)
	for _, line := range []string{
		`agent_runtime_gateway_connections{engine="go-v1"} 1`, `agent_runtime_gateway_publishers{engine="go-v1"} 1`, `agent_runtime_gateway_running{engine="go-v1"} 1`,
		`agent_runtime_notifications_failed_total{engine="go-v1",kind="run"} 0`, `agent_runtime_gateway_redis_up{engine="go-v1"} 1`, `agent_runtime_gateway_forwarded_total{engine="go-v1"} `,
	} {
		if !strings.Contains(text, line) {
			t.Fatal(line, text)
		}
	}
	if strings.Contains(text, "op1") || strings.Contains(text, "owner") {
		t.Fatal("an ID became a label")
	}
	if err := s.cluster.db.Close(); err != nil {
		t.Fatal(err)
	}
	if s.cluster.db.Publish(t.Context(), s.cluster.channel, "op1").Err() == nil {
		t.Fatal("a closed client sent something")
	}
	text = scrape(t, cfg.Metrics)
	if !strings.Contains(text, `agent_runtime_notifications_failed_total{engine="go-v1",kind="run"} 1`) {
		t.Fatal(text)
	}
	if !strings.Contains(text, `agent_runtime_gateway_redis_up{engine="go-v1"} 0`) || !strings.Contains(text, "agent_runtime_gateway_connections{") || strings.Contains(text, "agent_runtime_gateway_running{") {
		t.Fatal(text)
	}
}

// They are on a port of their own only, see observe.Registry.Listen.
func TestMetricsTellTheBridgesApart(t *testing.T) {
	secret := func() string { return rand.Text() + rand.Text() }
	away := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { http.Error(w, "away", 503) }))
	defer away.Close()
	peer := func(role string) *bridge.Config {
		return &bridge.Config{Role: role, URL: strings.Replace(away.URL, "http", "ws", 1), Token: secret(), Version: 1}
	}
	cfg := Config{ServiceToken: secret(), AdminToken: secret(), Keys: testticket.Keys(), AgentBridge: peer("agent"), DeviceBridge: peer("device"), Metrics: observe.NewRegistry(observe.Info{Service: "gateway"})}
	s := replica(t, cfg)
	stream, err := s.agentPeer.Acquire("op_go_1", "owner", "s", 1)
	if err != nil {
		t.Fatal(err)
	}
	defer stream.Close()
	if stream.Call(t.Context(), "open", nil, nil) == nil {
		t.Fatal("connected")
	}
	adminRead(t, s, "/metrics", "", 404)
	text := scrape(t, cfg.Metrics)
	// An alert looks for this one: without it the gateway counts as gone.
	if !strings.Contains(text, "agent_runtime_build_info{") {
		t.Error("nothing says what runs here")
	}
	for role, want := range map[string][2]string{"agent": {"0", "2"}, "device": {"1", "0"}} {
		for name, value := range map[string]string{"peer_up": want[0], "peer_dials_failed_total": want[1], "peer_broken_total": "0", "peer_pending": "0"} {
			line := "agent_runtime_gateway_" + name + `{engine="go-v1",role="` + role + `"} ` + value + "\n"
			if !strings.Contains(text, line) {
				t.Error(line)
			}
		}
	}
}
