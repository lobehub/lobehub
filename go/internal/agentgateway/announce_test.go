package agentgateway

import (
	"crypto/rand"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/lobehub/lobehub/go/internal/agentruntime/state"
	"github.com/lobehub/lobehub/go/internal/devicegateway"
	"github.com/lobehub/lobehub/go/internal/redisdb"
	"github.com/lobehub/lobehub/go/internal/testutil/testredis"
	"github.com/lobehub/lobehub/go/internal/testutil/testticket"
)

// The gateway that began a turn stopped before it told the others. The worker
// comes back, here to another one.
func TestAStartThatNobodyHeardOfIsToldLater(t *testing.T) {
	cfg := replicaConfig(t)
	stopped, next, reader := replica(t, cfg), replica(t, cfg), replica(t, cfg)
	testredis.Mute(stopped.cluster.db)
	page := reader.dial(t, "owner")
	write(t, page, request{Type: "heartbeat"})
	read(t, page, "heartbeat_ack")
	stopped.publisher(t, stopped.init)
	next.publisher(t, next.init)
	if got := read(t, page, "op_lifecycle"); got["operationId"] != "op1" || got["status"] != "running" {
		t.Fatal(got)
	}
	// Everybody knows it by now.
	next.publisher(t, next.init)
	write(t, page, request{Type: "heartbeat"})
	read(t, page, "heartbeat_ack")
}

// The devices use a connection of their own to wake the worker that waits for a
// command.
func TestAWorkerThatWasNotWokenIsCounted(t *testing.T) {
	secret := func() string { return rand.Text() + rand.Text() }
	cfg := Config{Keys: testticket.Keys(), ServiceToken: secret(), CheckpointRedisURL: testredis.URL(t), DeploymentID: rand.Text(), HostURL: "http://127.0.0.1:1", ReceiptToken: secret()}
	s := replica(t, cfg)
	s.devices.CountNotifications(testredis.Muted)
	failed := func() string {
		_, rest, _ := strings.Cut(scrape(t, s.cfg.Metrics), `agent_runtime_notifications_failed_total{engine="go-v1",kind="turn"} `)
		n, _, _ := strings.Cut(rest, "\n")
		return n
	}
	if n := failed(); n != "0" {
		t.Fatalf("%q to begin with", n)
	}

	db, err := redisdb.Open(cfg.CheckpointRedisURL, cfg.DeploymentID, 2)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err = state.New(db, state.Config{Deployment: cfg.DeploymentID}).Start(t.Context(), state.Request{Turn: "op", Owner: "owner", Group: "group", Start: []byte("start")}); err != nil {
		t.Fatal(err)
	}
	ws, _, err := websocket.Dial(t.Context(), s.url+"/ws?engine=go-v1&deviceId=laptop&userId=owner", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer ws.CloseNow()
	write(t, ws, map[string]string{"type": "auth", "tokenType": "jwt", "token": testticket.Device(t, "owner", "laptop")})
	epoch := uint64(read(t, ws, "auth_success")["sessionEpoch"].(float64))
	called := make(chan error, 1)
	go func() {
		_, err := devicegateway.Client{BaseURL: s.url, ServiceToken: cfg.ServiceToken}.Dispatch(t.Context(), devicegateway.Request{
			Target: devicegateway.Target{UserID: "owner", DeviceID: "laptop"}, OperationID: "op", ActionID: "act", DispatchID: "disp", ToolCallID: "tool", SessionEpoch: epoch,
			ToolName: "query", Identifier: "local", Arguments: json.RawMessage(`{}`), DeadlineMS: time.Now().Add(time.Minute).UnixMilli(),
		})
		called <- err
	}()
	read(t, ws, "tool_call_request")
	write(t, ws, map[string]any{"type": "tool_call_response", "requestId": "disp", "result": map[string]any{"content": "started", "success": true, "state": map[string]any{"completionWatch": true}}})
	if err = <-called; err != nil {
		t.Fatal(err)
	}
	write(t, ws, map[string]any{"type": "tool_call_completion", "operationId": "op", "toolCallId": "tool", "result": map[string]any{"success": true, "content": "done"}})
	read(t, ws, "tool_call_completion_ack")
	for end := time.Now().Add(3 * time.Second); failed() != "1"; time.Sleep(10 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatalf("%q were counted", failed())
		}
	}
}
