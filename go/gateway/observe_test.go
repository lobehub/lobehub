package gateway

import (
	"bytes"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/lobehub/lobehub/go/observe"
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
		`loop_gateway_connections{engine="go-v1"} 1`, `loop_gateway_publishers{engine="go-v1"} 1`, `loop_gateway_running{engine="go-v1"} 1`,
		`loop_gateway_redis_up{engine="go-v1"} 1`, `loop_gateway_forwarded_total{engine="go-v1"} `,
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
	text = scrape(t, cfg.Metrics)
	if !strings.Contains(text, `loop_gateway_redis_up{engine="go-v1"} 0`) || !strings.Contains(text, "loop_gateway_connections{") || strings.Contains(text, "loop_gateway_running{") {
		t.Fatal(text)
	}
}
