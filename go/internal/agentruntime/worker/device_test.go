package worker

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentgateway"
	"github.com/lobehub/lobehub/go/internal/agentruntime/state"
	"github.com/lobehub/lobehub/go/internal/redisdb"
	"github.com/lobehub/lobehub/go/internal/testutil/testredis"
	"github.com/lobehub/lobehub/go/internal/testutil/testticket"
	"github.com/lobehub/lobehub/go/pkg/agentruntime"
)

// laptop is a device of the user at the real gateway.
type laptop struct {
	l      *lobehub
	ws     *websocket.Conn
	frames chan message
}

type message struct {
	Type, RequestID, OperationID, Status string
	Completion                           struct{ ToolCallID string }
	ToolCall                             struct{ APIName, Arguments string }
}

// laptop starts a gateway that serves devices as well, and connects one.
func (l *lobehub) laptop() *laptop {
	l.t.Helper()
	gate, err := agentgateway.New(agentgateway.Config{
		ServiceToken: l.config.GatewayToken, Keys: testticket.Keys(), ReceiptToken: secret + "receipts", HostURL: l.config.HostURL, AllowedOrigins: []string{"https://lobehub.test"},
		CheckpointRedisURL: l.config.RedisURL, DeploymentID: l.config.Deployment,
	})
	ok(l.t, err)
	server := httptest.NewServer(l.marked(gate))
	l.t.Cleanup(func() { _ = gate.Close(); server.Close() })
	l.gate, l.config.GatewayURL = server.URL, server.URL
	l.exec(`INSERT INTO devices (user_id, device_id, identity_source) VALUES ('u', 'laptop', 'machine-id')`)

	ws, _, err := websocket.Dial(l.t.Context(), server.URL+"/ws?userId=u&deviceId=laptop&platform=test", nil)
	ok(l.t, err)
	l.t.Cleanup(func() { ws.CloseNow() })
	d := &laptop{l, ws, make(chan message, 16)}
	go func() {
		defer close(d.frames)
		for {
			var m message
			if wsjson.Read(context.Background(), ws, &m) != nil {
				return
			}
			d.frames <- m
		}
	}()
	d.send(map[string]any{"type": "auth", "tokenType": "jwt", "token": testticket.Device(l.t, "u", "laptop")})
	d.next("auth_success")
	return d
}

func (d *laptop) send(m map[string]any) {
	d.l.t.Helper()
	ok(d.l.t, wsjson.Write(d.l.t.Context(), d.ws, m))
}

func (d *laptop) next(kind string) message {
	d.l.t.Helper()
	select {
	case m := <-d.frames:
		if m.Type != kind {
			d.l.t.Fatalf("waited for %s and got %+v", kind, m)
		}
		return m
	case <-time.After(10 * time.Second):
		d.l.t.Fatalf("got no %s", kind)
	}
	return message{}
}

func (d *laptop) answer(id, result string) {
	d.l.t.Helper()
	d.send(map[string]any{"type": "tool_call_response", "requestId": id, "result": json.RawMessage(result)})
}

// alone checks that the device got nothing more and the host no device call.
func (d *laptop) alone() {
	d.l.t.Helper()
	d.l.mu.Lock()
	defer d.l.mu.Unlock()
	for _, call := range d.l.calls {
		if call.GetIdentifier() == "lobe-local-system" {
			d.l.t.Error("the host made the call", call)
		}
	}
	for {
		select {
		case m := <-d.frames:
			d.l.t.Errorf("the device also got %+v", m)
		default:
			return
		}
	}
}

// deviceRequest starts a turn whose model runs `make` on the laptop.
func (l *lobehub) deviceRequest() *agentruntimev1.StartRequest {
	l.provider = func(w http.ResponseWriter, r *http.Request) {
		l.mu.Lock()
		n := len(l.bodies)
		l.mu.Unlock()
		if n == 1 {
			send(w, `"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"lobe-local-system____runCommand____builtin","arguments":"{\"command\":\"make\"}"}}]}`, `"delta":{},"finish_reason":"tool_calls"`)
		} else {
			send(w, `"delta":{"content":"It is built."}`, `"delta":{},"finish_reason":"stop"`)
		}
		finish(w)
	}
	r := l.request()
	r.Toolset = &agentruntimev1.Toolset{
		Tools: []*agentruntimev1.Tool{{
			Identifier: "lobe-local-system", Source: "builtin", Executor: "device",
			ManifestJson: `{"identifier":"lobe-local-system","meta":{"title":"Local System"},"type":"builtin","api":[{"name":"runCommand","description":"Runs","parameters":{"type":"object","properties":{}}}]}`,
		}},
		DefinitionsJson: `[{"function":{"description":"Runs","name":"lobe-local-system____runCommand____builtin","parameters":{"type":"object","properties":{}}},"type":"function"}]`,
		EnabledIds:      []string{"lobe-local-system"}, Device: &agentruntimev1.Device{Id: "laptop", WorkingDirectory: "/work"},
	}
	r.Context.MaterialsJson = strings.Replace(r.Context.MaterialsJson, "{", `{"deviceRun":{"sandbox":false,"hosted":false,"binding":{"agentDeviceId":null,"executionTarget":null,"topicDeviceId":null}},`, 1)
	return r
}

func (l *lobehub) toolRow() string {
	l.t.Helper()
	return l.read(`SELECT coalesce((SELECT m.content || ' ' || coalesce(p.state ->> 'status', '') FROM messages m JOIN message_plugins p ON p.id = m.id WHERE m.role = 'tool'), 'none')`)
}

func (l *lobehub) await(row string) {
	l.t.Helper()
	for end := time.Now().Add(10 * time.Second); l.toolRow() != row; time.Sleep(10 * time.Millisecond) {
		if time.Now().After(end) {
			l.t.Fatalf("the row is %q", l.toolRow())
		}
	}
}

// expire lets the lease of a dead worker run out.
func (l *lobehub) expire(turn string) {
	l.t.Helper()
	db, err := redisdb.Open(l.config.RedisURL, l.config.Deployment, 1)
	ok(l.t, err)
	defer db.Close()
	head := state.HeadKey(l.config.Deployment, turn)
	ok(l.t, db.HSet(context.Background(), head, "leaseUntil", 0).Err())
	testredis.Due(l.t, db, state.Lists(db, l.config.Deployment).Key("due"), "due", head, turn, 1)
}

func TestStopOnADevice(t *testing.T) {
	l := newLobehub(t)
	d, r := l.laptop(), l.deviceRequest()
	w := l.worker()
	_, err := w.client.Start(t.Context(), r)
	ok(t, err)
	call := d.next("tool_call_request")
	if call.ToolCall.APIName != "runCommand" || !strings.Contains(call.ToolCall.Arguments, `"cwd":"/work"`) || !strings.Contains(call.ToolCall.Arguments, `"LOBEHUB_OPERATION_ID":"op_1798459200000_agt_a_tpc_1_go_0123456789abcdef"`) {
		t.Error(call)
	}
	_, err = w.client.Signal(t.Context(), &agentruntimev1.SignalRequest{TurnId: "op_1798459200000_agt_a_tpc_1_go_0123456789abcdef", SignalId: "stop", ActorId: "u", Kind: &agentruntimev1.SignalRequest_Stop{Stop: &agentruntimev1.Stop{}}})
	ok(t, err)
	if cancel := d.next("tool_call_cancel"); cancel.RequestID != call.RequestID {
		t.Error(cancel)
	}
	d.answer(call.RequestID, `{"content":"half of it","success":false,"error":"killed"}`)
	if f := l.finished(); f.GetStatus() != "interrupted" {
		t.Fatal(f)
	}
	// What the device had done by then is not used.
	if got := l.toolRow(); got != agentruntime.AbortedText+" " {
		t.Errorf("%q", got)
	}
	d.alone()
}

// A command goes on after its call while no worker holds the turn. Its end
// wakes the turn at once, wherever it is.
func TestBackgroundCommandOnADevice(t *testing.T) {
	l := newLobehub(t)
	d, r := l.laptop(), l.deviceRequest()
	first := l.worker()
	_, err := first.client.Start(t.Context(), r)
	ok(t, err)
	call := d.next("tool_call_request")
	d.answer(call.RequestID, `{"content":"started","success":true,"state":{"commandId":"sh_1","completionWatch":true,"running":true}}`)
	l.await(" pending")
	first.Drain()
	select {
	case <-first.done:
	case <-time.After(5 * time.Second):
		t.Fatal("the worker stayed for a command that runs elsewhere")
	}
	l.worker()
	// By now nobody looks more often than every few seconds.
	time.Sleep(5 * time.Second)
	ended := time.Now()
	d.send(map[string]any{
		"type": "tool_call_completion", "requestId": call.RequestID, "operationId": call.OperationID, "toolCallId": call.Completion.ToolCallID,
		"result": json.RawMessage(`{"content":"built","success":true,"state":{"exitCode":0}}`),
	})
	d.next("tool_call_completion_ack")
	if f := l.finished(); f.GetStatus() != "done" {
		t.Fatal(f)
	}
	if took := time.Since(ended); took > 1500*time.Millisecond {
		t.Errorf("the turn went on after %v", took)
	}
	if got := l.toolRow(); got != "built completed" {
		t.Errorf("%q", got)
	}
	d.alone()
}

// The next worker gets the result of a call that the first one made.
func TestDeviceCallOutlivesItsWorker(t *testing.T) {
	l := newLobehub(t)
	d, r := l.laptop(), l.deviceRequest()
	first := l.worker()
	_, err := first.client.Start(t.Context(), r)
	ok(t, err)
	call := d.next("tool_call_request")
	first.kill()
	<-first.done
	l.expire("op_1798459200000_agt_a_tpc_1_go_0123456789abcdef")
	l.worker()
	time.Sleep(time.Second)
	d.answer(call.RequestID, `{"content":"built","success":true,"state":{"exitCode":0}}`)
	if f := l.finished(); f.GetStatus() != "done" {
		t.Fatal(f)
	}
	if got := l.toolRow(); got != "built " {
		t.Errorf("%q", got)
	}
	if n := len(l.received().bodies); n != 2 {
		t.Errorf("%d requests", n)
	}
	d.alone()
}

// The host makes the calls when no device can connect to the gateway.
func TestDeviceCallAtTheHost(t *testing.T) {
	l := newLobehub(t)
	r := l.deviceRequest()
	w := l.worker()
	_, err := w.client.Start(t.Context(), r)
	ok(t, err)
	if f := l.finished(); f.GetStatus() != "done" {
		t.Fatal(f)
	}
	if calls := l.received().calls; len(calls) != 1 || calls[0].GetIdentifier() != "lobe-local-system" || l.toolRow() != "42 " {
		t.Error(fmt.Sprint(calls), l.toolRow())
	}
}
