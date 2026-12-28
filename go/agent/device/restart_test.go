package device

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/lobehub/lobehub/go/agent/durable"
	"github.com/lobehub/lobehub/go/agent/testredis"
)

// A real child process owns the Gateway sessions and WebSocket. Test
// credentials are sent over a private pipe, not in the process arguments.
func TestGatewayChild(t *testing.T) {
	if os.Getenv("AGENT_RUNTIME_TEST_GATEWAY_CHILD") != "receipt" {
		t.Skip("subprocess helper")
	}
	var cfg Config
	if json.NewDecoder(os.Stdin).Decode(&cfg) != nil {
		t.Fatal("no config received")
	}
	hub, err := New(cfg)
	if err != nil {
		t.Fatal("cannot initialize device service")
	}
	defer hub.Close()
	mux := http.NewServeMux()
	hub.Register(mux)
	srv := httptest.NewServer(mux)
	defer srv.Close()
	if json.NewEncoder(os.Stdout).Encode(srv.URL) != nil {
		t.Fatal("cannot advertise test URL")
	}
	_, _ = io.Copy(io.Discard, os.Stdin)
}

func gatewayProcess(t *testing.T, cfg Config) *fixture {
	t.Helper()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 45*time.Second)
	cmd := exec.CommandContext(ctx, exe, "-test.run=^TestGatewayChild$")
	cmd.Env = []string{"AGENT_RUNTIME_TEST_GATEWAY_CHILD=receipt", "GOMAXPROCS=2"}
	input, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	output, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	var once sync.Once
	kill := func() {
		once.Do(func() {
			_ = cmd.Process.Kill()
			_ = cmd.Wait()
			_ = input.Close()
			cancel()
		})
	}
	t.Cleanup(kill)
	if err := json.NewEncoder(input).Encode(cfg); err != nil {
		t.Fatal("gateway did not accept config")
	}
	var address string
	if err := json.NewDecoder(output).Decode(&address); err != nil {
		t.Fatal("gateway did not start")
	}
	return &fixture{&Hub{cfg: cfg}, Client{BaseURL: address, ServiceToken: cfg.ServiceToken}, ctx, kill}
}

func TestGatewayProcessAndRedisRestart(t *testing.T) {
	r := testredis.StartRestartable(t)
	t.Setenv("GO_TEST_REDIS_URL", r.URL)
	var attempts atomic.Int32
	calls := make(chan []byte, 4)
	cfg := setup(t, func(w http.ResponseWriter, r *http.Request) {
		body, err := io.ReadAll(r.Body)
		if err != nil || r.URL.Path != "/api/agent/device-tool-completion" {
			t.Error("unbound completion request")
		}
		n := attempts.Add(1)
		calls <- body
		if n == 1 {
			// No host acknowledgement reaches the first gateway.
			select {
			case <-r.Context().Done():
			case <-time.After(12 * time.Second):
			}
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
	cfg.RouteVersion = 1
	first := gatewayProcess(t, cfg)
	ws, request := first.device(t)
	done := make(chan Result, 1)
	go func() { res, _ := first.Dispatch(first.ctx, request); done <- res }()
	if first.read(t, ws, "tool_call_request")["requestId"] != request.DispatchID {
		t.Fatal("wrong physical request")
	}
	if err := send(first.ctx, ws, envelope{Type: "tool_call_response", RequestID: request.DispatchID, Result: json.RawMessage(`{"success":true,"content":"","state":{"completionWatch":true}}`)}); err != nil {
		t.Fatal(err)
	}
	if res := <-done; res.Status != "pending" {
		t.Fatal("gateway lost async marker", res.Status)
	}
	receipt := envelope{Type: "tool_call_completion", RequestID: request.DispatchID, OperationID: request.OperationID, ToolCallID: request.ToolCallID, Result: json.RawMessage(`{"success":true,"content":"one execution"}`)}
	if err := send(first.ctx, ws, receipt); err != nil {
		t.Fatal(err)
	}
	callback := func() []byte {
		select {
		case body := <-calls:
			return body
		case <-time.After(30 * time.Second):
			t.Fatal("callback not delivered")
		}
		return nil
	}
	original := callback()
	start := time.Now()
	first.close()
	r.Crash(t)
	cfg.CheckpointRedisURL = r.URL
	second := gatewayProcess(t, cfg)
	_, replacement := second.device(t)
	if replacement.SessionEpoch <= request.SessionEpoch {
		t.Fatal("session epoch was reused")
	}
	if got, err := second.Probe(second.ctx, request); err != nil || got.Status != "completed" || !bytes.Equal(got.Result, receipt.Result) {
		t.Fatal("lost recorded result", err)
	}
	replacement.DispatchID = "new-dispatch"
	if _, err := second.Dispatch(second.ctx, replacement); err == nil {
		t.Fatal("restored gateway allowed a second physical call")
	}
	if repeated := callback(); !bytes.Equal(original, repeated) {
		t.Fatal("callback evidence or dispatch identity changed")
	}
	recovered := time.Since(start)
	awaitAcknowledgement := func() {
		db, err := durable.Open(cfg.CheckpointRedisURL, cfg.DeploymentID, 2)
		if err != nil {
			t.Fatal(err)
		}
		defer db.Close()
		ctx := t.Context()
		inspect := &Hub{cfg: cfg, db: db, ctx: ctx}
		k := inspect.keys(request.Target)
		for end := time.Now().Add(3 * time.Second); time.Now().Before(end); time.Sleep(20 * time.Millisecond) {
			rec, err := inspect.find(request.Target, request.DispatchID, request.OperationID, request.ToolCallID)
			if err != nil {
				t.Fatal(err)
			}
			if rec.Receipt != "delivered" || db.Exists(ctx, k.partition+"callbacks", k.partition+"due", k.partition+"leases", k.partition+"leased").Val() != 0 {
				continue
			}
			if rec.Arguments != nil || rec.SessionEpoch != request.SessionEpoch || !bytes.Equal(rec.Outcome.Result, receipt.Result) {
				t.Fatal("receipt contains a changed identity or retained arguments")
			}
			if ttl := db.PTTL(ctx, k.base).Val(); ttl < known-time.Minute || ttl > known {
				t.Fatal("wrong lifetime of the session clock", ttl)
			}
			expiry := time.UnixMilli(request.DeadlineMS).Add(24 * time.Hour)
			if drift := db.PTTL(ctx, k.dispatch(request.DispatchID)).Val() - time.Until(expiry); drift < -2*time.Second || drift > 2*time.Second {
				t.Fatal("wrong dispatch retention deadline", drift)
			}
			return
		}
		t.Fatal("callback acknowledgement or lease cleanup lost")
	}
	awaitAcknowledgement()
	second.close()
	r.Crash(t)
	cfg.CheckpointRedisURL = r.URL
	third := gatewayProcess(t, cfg)
	ws, current := third.device(t)
	if current.SessionEpoch <= replacement.SessionEpoch {
		t.Fatal("restored an old session")
	}
	if err := send(third.ctx, ws, receipt); err != nil {
		t.Fatal(err)
	}
	if ack := third.read(t, ws, "tool_call_completion_ack"); ack["status"] != "delivered" {
		t.Fatal("lost durable acknowledgement")
	}
	awaitAcknowledgement()
	if attempts.Load() != 2 {
		t.Fatal("unexpected callback after durable delivery")
	}
	t.Logf("gateway/process deaths=2 redis/AOF deaths=2 physicalCalls=1 callbacks=2 acknowledgements=1 epochs=%d,%d,%d resumed=%s", request.SessionEpoch, replacement.SessionEpoch, current.SessionEpoch, recovered)
}
