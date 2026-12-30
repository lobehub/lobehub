package observe

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/prometheus/client_golang/prometheus"
)

func line(t *testing.T, write func(*slog.Logger)) map[string]any {
	t.Helper()
	var out bytes.Buffer
	write(NewLogger(&out, Info{Service: "worker", Deployment: "d", Release: "r1", Version: "2.1.0"}))
	var got map[string]any
	if err := json.Unmarshal(out.Bytes(), &got); err != nil {
		t.Fatalf("%v: %s", err, out.String())
	}
	return got
}

func TestLinesSayWhoSpeaksInTheFormOfTheMainServer(t *testing.T) {
	for level, want := range map[slog.Level]float64{slog.LevelInfo: 30, slog.LevelWarn: 40, slog.LevelError: 50} {
		got := line(t, func(l *slog.Logger) { l.With(OperationID, "op_1").Log(t.Context(), level, "hello", "level2", 1) })
		if got["level"] != want || got["msg"] != "hello" || got["engine"] != "go-v1" || got["service"] != "worker" ||
			got["deployment"] != "d" || got["release"] != "r1" || got["version"] != "2.1.0" || got["operationId"] != "op_1" {
			t.Fatalf("%v: %v", level, got)
		}
	}
}

func TestLinesHoldNoSignatureAndNoPassword(t *testing.T) {
	err := errors.New(`Get "https://bucket.example/a/b.png?X-Amz-Signature=abc&X-Amz-Credential=key": redis://user:hunter2@cache:6379/0 said no, Authorization: Bearer abcdef.ghijkl`)
	got := line(t, func(l *slog.Logger) {
		l.Warn("failed at https://h.example/x?token=t1", "error", err, "url", "wss://u:p@h.example/ws?ticket=t2")
	})
	text, _ := json.Marshal(got)
	for _, secret := range []string{"abc&", "Signature", "hunter2", "ghijkl", "t1", "t2", "u:p"} {
		if strings.Contains(string(text), secret) {
			t.Errorf("%q is in %s", secret, text)
		}
	}
	if !strings.Contains(got["error"].(string), "https://bucket.example/a/b.png?redacted") {
		t.Errorf("the address is gone: %s", text)
	}
}

func TestLongTextsAreCut(t *testing.T) {
	if got := Clean(strings.Repeat("好", 5000)); len(got) > mostText+4 || !strings.HasSuffix(got, "好…") {
		t.Fatalf("%d bytes, ends with %q", len(got), got[len(got)-6:])
	}
}

func TestMetricsNameTheEngine(t *testing.T) {
	r := NewRegistry(Info{Service: "worker", Deployment: "d", Release: "r1", Version: "2.1.0"})
	c := prometheus.NewCounter(prometheus.CounterOpts{Name: "things_total"})
	r.Registerer().MustRegister(c)
	server := httptest.NewServer(r.Handler())
	defer server.Close()
	reply, err := http.Get(server.URL)
	if err != nil {
		t.Fatal(err)
	}
	defer reply.Body.Close()
	body, _ := io.ReadAll(reply.Body)
	for _, want := range []string{
		`things_total{engine="go-v1"} 0`, `agent_runtime_build_info{deployment="d",engine="go-v1",release="r1",service="worker",version="2.1.0"} 1`, "go_goroutines ",
	} {
		if !strings.Contains(string(body), want) {
			t.Errorf("%s is missing", want)
		}
	}
}

func TestMetricsAndProbesHaveAPortOfTheirOwn(t *testing.T) {
	free, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := free.Addr().String()
	free.Close()
	r, log := NewRegistry(Info{}), slog.New(slog.DiscardHandler)
	var ready atomic.Bool
	isReady := func(context.Context) bool { return ready.Load() }
	stop, err := r.Listen(addr, isReady, log)
	if err != nil {
		t.Fatal(err)
	}
	status := func(path string) int {
		t.Helper()
		reply, err := http.Get("http://" + addr + path)
		if err != nil {
			t.Fatal(err)
		}
		reply.Body.Close()
		return reply.StatusCode
	}
	if a, b, c := status("/metrics"), status("/healthz"), status("/readyz"); a != 200 || b != 200 || c != 503 {
		t.Error("before it is ready:", a, b, c)
	}
	ready.Store(true)
	if a, b := status("/healthz"), status("/readyz"); a != 200 || b != 200 {
		t.Error("ready:", a, b)
	}
	// A second program on this computer learns what to change.
	if _, err = r.Listen(addr, isReady, log); err == nil || !strings.Contains(err.Error(), Addr) {
		t.Error(err)
	}
	stop()
	if _, err = http.Get("http://" + addr + "/metrics"); err == nil {
		t.Error("still served")
	}
}
