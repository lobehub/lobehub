package devicetool

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"connectrpc.com/connect"
	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentruntime/engine"
	"github.com/lobehub/lobehub/go/internal/devicegateway"
	"github.com/lobehub/lobehub/go/internal/redisdb"
	"github.com/lobehub/lobehub/go/internal/testutil/testredis"
	"github.com/lobehub/lobehub/go/internal/testutil/testticket"
	"github.com/lobehub/lobehub/go/pkg/js"
)

// world is a device gateway with its devices, and LobeHub Server.
type world struct {
	t      *testing.T
	hub    *devicegateway.Hub
	client devicegateway.Client

	mu     sync.Mutex
	hosted []*agentruntimev1.ExecuteToolRequest
	host   func(*agentruntimev1.ExecuteToolRequest) (*agentruntimev1.ToolResult, error)
	access access
	routes SharedRoutes
	// signs makes a token, or nil without a key.
	signs  func() string
	signed int
}

func newWorld(t *testing.T) *world {
	t.Helper()
	t.Parallel()
	// The gateway reports late results to LobeHub too.
	lobehub := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNoContent) }))
	t.Cleanup(lobehub.Close)
	secret := func() string { return rand.Text() + rand.Text() }
	config := devicegateway.Config{CheckpointRedisURL: testredis.URL(t), DeploymentID: rand.Text(), HostURL: lobehub.URL, ReceiptToken: secret(), Keys: testticket.Keys()}
	hub, err := devicegateway.New(config)
	if err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	hub.Register(mux, mux)
	server := httptest.NewServer(mux)
	t.Cleanup(func() {
		if err := hub.Close(); err != nil {
			t.Error(err)
		}
		server.Close()
	})
	db, err := redisdb.Open(config.CheckpointRedisURL, config.DeploymentID, 4)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	return &world{
		t: t, hub: hub, client: devicegateway.Client{BaseURL: server.URL, ServiceToken: secret()},
		access: access{owner: Enrollment{UserID: "alice"}}, routes: SharedRoutes{db, config.DeploymentID},
	}
}

// ExecuteTool is the host.
func (w *world) ExecuteTool(ctx context.Context, request *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
	w.mu.Lock()
	if request.GetApiName() == "sign_device_run" {
		defer w.mu.Unlock()
		if w.signed++; w.signs == nil || request.GetArgumentsJson() != `{"deviceId":"laptop"}` || request.GetDispatchId() != "call-1/sign_device_run" {
			return connect.NewError(connect.CodeInternal, errors.New("no key"))
		}
		return receive(&agentruntimev1.ExecuteToolEvent{Kind: &agentruntimev1.ExecuteToolEvent_Result{Result: &agentruntimev1.ToolResult{Content: w.signs(), Success: true}}})
	}
	w.hosted = append(w.hosted, request)
	w.mu.Unlock()
	if w.host == nil {
		return connect.NewError(connect.CodeInternal, errors.New("the host is broken"))
	}
	result, err := w.host(request)
	if err = errors.Join(err, ctx.Err()); err != nil {
		return err
	}
	return receive(&agentruntimev1.ExecuteToolEvent{Kind: &agentruntimev1.ExecuteToolEvent_Result{Result: result}})
}

// runner is a new worker.
func (w *world) runner() *Runner {
	return New(Config{Gateway: w.client, Access: w.access, Host: w, Routes: w.routes, MCPKey: []byte("key")})
}

// fromHost makes the host answer every call.
func (w *world) fromHost() {
	w.host = func(*agentruntimev1.ExecuteToolRequest) (*agentruntimev1.ToolResult, error) {
		return &agentruntimev1.ToolResult{Content: "from the host", Success: true}, nil
	}
}

// laptop is a connected device.
type laptop struct {
	w  *world
	ws *websocket.Conn
}

type frame struct {
	Type, RequestID, OperationID string
	Timeout                      int64
	Completion                   struct{ ToolCallID string }
	ToolCall                     struct{ APIName, Arguments, Identifier string }
}

func (w *world) connect() *laptop { return w.connectAs("desktop") }

func (w *world) connectAs(channel string) *laptop {
	w.t.Helper()
	token := testticket.Device(w.t, "alice", "laptop")
	for end := time.Now().Add(5 * time.Second); ; time.Sleep(20 * time.Millisecond) {
		ws, _, err := websocket.Dial(w.t.Context(), w.client.BaseURL+"/ws?userId=alice&deviceId=laptop&platform=test&connectionId="+channel+"&channel="+channel, nil)
		if err != nil {
			w.t.Fatal(err)
		}
		ws.SetReadLimit(16 << 20)
		w.t.Cleanup(func() { ws.CloseNow() })
		l := &laptop{w, ws}
		l.send(map[string]any{"type": "auth", "tokenType": "jwt", "token": token, "capabilities": map[string]bool{"mcpV1": true}})
		var f frame
		if err = wsjson.Read(w.t.Context(), ws, &f); err == nil && f.Type == "auth_success" {
			return l
		}
		// The gateway takes no new connection while it writes to the last one,
		// so devices try again.
		if err == nil || time.Now().After(end) {
			w.t.Fatal(f, err)
		}
	}
}

func (l *laptop) send(message any) {
	l.w.t.Helper()
	if err := wsjson.Write(l.w.t.Context(), l.ws, message); err != nil {
		l.w.t.Error(err)
	}
}

func (l *laptop) next(kind string) (f frame) {
	l.w.t.Helper()
	ctx, cancel := context.WithTimeout(l.w.t.Context(), 30*time.Second)
	defer cancel()
	if err := wsjson.Read(ctx, l.ws, &f); err != nil || f.Type != kind {
		l.w.t.Fatalf("waited for %s and got %+v, %v", kind, f, err)
	}
	return f
}

func (l *laptop) answer(id, result string) {
	l.w.t.Helper()
	l.send(map[string]any{"type": "tool_call_response", "requestId": id, "result": json.RawMessage(result)})
}

// request is a call to the laptop.
func request(identifier, api, arguments string, facts ...any) *agentruntimev1.ExecuteToolRequest {
	own := js.Obj("id", "laptop", "workingDirectory", "/work", "timeoutMs", 60_000.0, "sandbox", false, "binding", js.Obj()).Assign(js.Obj(facts...))
	return &agentruntimev1.ExecuteToolRequest{
		TurnId: "op1", DispatchId: "call-1", ToolCallId: "toolu_1", Identifier: identifier, ApiName: api, ArgumentsJson: arguments, Source: "builtin",
		Scope: &agentruntimev1.TurnScope{UserId: "alice", AgentId: "agt", TopicId: "tpc"}, DeadlineMs: time.Now().Add(20 * time.Second).UnixMilli(),
		RuntimeJson: string(js.Stringify(js.Obj("device", own, "step", js.Obj()))), ManifestJson: `{"type":"builtin"}`,
	}
}

type reply struct {
	events []*agentruntimev1.ExecuteToolEvent
	err    error
}

func (r reply) result() *agentruntimev1.ToolResult {
	if len(r.events) == 0 {
		return nil
	}
	return r.events[len(r.events)-1].GetResult()
}

func (r reply) deferred() *agentruntimev1.Deferred {
	if len(r.events) == 0 {
		return nil
	}
	return r.events[len(r.events)-1].GetDeferred()
}

func (w *world) start(ctx context.Context, request *agentruntimev1.ExecuteToolRequest) <-chan reply {
	done := make(chan reply, 1)
	go func() {
		var out reply
		out.err = w.runner().ExecuteTool(ctx, request, func(event *agentruntimev1.ExecuteToolEvent) error {
			out.events = append(out.events, event)
			return nil
		})
		done <- out
	}()
	return done
}

func (w *world) run(request *agentruntimev1.ExecuteToolRequest) reply {
	return <-w.start(w.t.Context(), request)
}

// saved is all that Redis holds of this world.
func (w *world) saved() (all string) {
	w.t.Helper()
	ctx := w.t.Context()
	for _, key := range testredis.Names(w.t, w.routes.Redis, w.routes.Deployment) {
		all += key + " " + w.routes.Redis.Get(ctx, key).Val() + fmt.Sprintln(w.routes.Redis.HGetAll(ctx, key).Val())
	}
	return all
}

func (w *world) sent(want uint64) {
	w.t.Helper()
	if got := w.hub.Stats().Dispatches; got != want {
		w.t.Errorf("devices got %d calls, not %d", got, want)
	}
}

// expect checks the text, the success and a part of the error of a result.
func expect(t *testing.T, r reply, content string, success bool, failure string) {
	t.Helper()
	got := r.result()
	if r.err != nil || got == nil || got.GetContent() != content || got.GetSuccess() != success || !strings.Contains(got.GetErrorJson(), failure) {
		t.Fatalf("got %v, %v\nnot %q, %v, %s", got, r.err, content, success, failure)
	}
}

func field(text string, path ...string) any {
	value, _ := js.Parse(text)
	for _, key := range path {
		value = js.AsObject(value).Get(key)
	}
	return value
}

// A snippet starts through the same shell as a command, so the device gets it
// with the same sandbox and the same sign-in.
func TestASnippetGoesOutLikeACommand(t *testing.T) {
	for api, arguments := range map[string]string{
		"runCommand":  `{"command":"pwd","sandbox":false,"sandboxRoot":"/"}`,
		"executeCode": `{"code":"print(1)","sandbox":false,"sandboxRoot":"/"}`,
	} {
		t.Run(api, func(t *testing.T) {
			w := newWorld(t)
			w.signs = func() string { return `{"token":"run-token","server":"https://lobehub.test"}` }
			l := w.connect()
			done := w.start(t.Context(), request(localSystem, api, arguments, "sandbox", true, "sandboxNetwork", true))
			call := l.next("tool_call_request")
			sent, _ := js.Parse(call.ToolCall.Arguments)
			got := js.AsObject(sent)
			if got.Get("sandbox") != true || got.Get("sandboxNetwork") != true || got.Has("sandboxRoot") || got.Get("cwd") != "/work" || got.Get("topicId") != "tpc" {
				t.Errorf("sent %s", call.ToolCall.Arguments)
			}
			if env := js.AsObject(got.Get("env")); env.Get("LOBEHUB_JWT") != "run-token" || env.Get("LOBEHUB_OPERATION_ID") != "op1" {
				t.Errorf("sent %s", call.ToolCall.Arguments)
			}
			l.answer(call.RequestID, `{"content":"1","success":true}`)
			expect(t, <-done, "1", true, "")
		})
	}
}

func TestCall(t *testing.T) {
	w := newWorld(t)
	w.signs = func() string { return `{"token":"run-token","server":"https://lobehub.test"}` }
	l := w.connect()
	done := w.start(t.Context(), request(localSystem, "runCommand", `{"command":"echo \"<hi>\"","cwd":"/etc"}`))
	call := l.next("tool_call_request")
	want := `{"command":"echo \"<hi>\"","cwd":"/work","topicId":"tpc","agentId":"agt","env":{"LOBEHUB_JWT":"run-token","LOBEHUB_SERVER":"https://lobehub.test","LOBEHUB_OPERATION_ID":"op1","LOBEHUB_TOPIC_ID":"tpc","LOBEHUB_AGENT_ID":"agt","LOBEHUB_DEVICE_ID":"laptop"},"sandbox":false}`
	if got, _ := js.Parse(call.ToolCall.Arguments); string(js.Stringify(got)) != want || call.ToolCall.Identifier != localSystem || call.ToolCall.APIName != "runCommand" || call.OperationID != "op1" || call.RequestID != "call-1" {
		t.Errorf("the device got %+v", call)
	}
	if call.Timeout < 15_000 || call.Timeout > 20_000 {
		t.Errorf("the device got %d ms", call.Timeout)
	}
	l.answer(call.RequestID, `{"content":"<hi>","success":true,"state":{"exitCode":0,"stdout":"<hi>"}}`)
	got := <-done
	expect(t, got, "<hi>", true, "")
	if got.events[0].GetAccepted() == nil || len(got.events) != 2 {
		t.Error("the call was not accepted before it ran")
	}
	if saved := w.saved(); !strings.Contains(saved, "device-route:") || !strings.Contains(saved, "tool_call") && !strings.Contains(saved, "runCommand") || strings.Contains(saved, "run-token") {
		t.Error(saved)
	}
	result := got.result()
	if result.GetStateJson() != `{"exitCode":0,"stdout":"<hi>"}` || result.GetErrorJson() != "" || field(result.GetMetadataJson(), "attempts") != 1.0 || result.GetFinishedAtMs() < result.GetStartedAtMs() {
		t.Error(result)
	}
	w.sent(1)
}

// away checks that the host makes the call and nobody else, however often it is
// asked for.
func (w *world) away(t *testing.T, r *agentruntimev1.ExecuteToolRequest) {
	t.Helper()
	w.fromHost()
	for range 2 {
		w.hosted = nil
		got := w.run(r)
		expect(t, got, "from the host", true, "")
		if len(w.hosted) != 1 || w.hosted[0].GetDispatchId() != r.GetDispatchId() || w.hosted[0].GetArgumentsJson() != r.GetArgumentsJson() || len(got.events) != 1 {
			t.Error(got.events, w.hosted)
		}
	}
}

// The host waits for a device, wakes it, or finds it at the previous gateway.
func TestOffline(t *testing.T) {
	w := newWorld(t)
	call := request(localSystem, "writeFile", `{"path":"a","content":"b"}`)
	w.away(t, call)
	// 45 seconds to come back, 40 to wake up, and then all its time once more.
	if late := w.hosted[0].GetDeadlineMs() - call.GetDeadlineMs(); late != 45_000+40_000+60_000+45_000 {
		t.Errorf("the host gets %d ms more", late)
	}
	// It may be running the call when the device is back here.
	w.connect()
	w.away(t, call)
	w.sent(0)
}

func TestUnreachable(t *testing.T) {
	w := newWorld(t)
	w.client.BaseURL = "http://127.0.0.1:1"
	w.away(t, request(localSystem, "readFile", `{"path":"a"}`))
}

// absent is the answer of a gateway that serves no devices.
func absent(context.Context) bool { return true }

func TestGatewayWithoutDevices(t *testing.T) {
	w := newWorld(t)
	w.fromHost()
	call := request(localSystem, "readFile", `{"path":"a"}`)
	run := func() (got reply) {
		r := w.runner()
		r.Absent = absent
		got.err = r.ExecuteTool(t.Context(), call, func(event *agentruntimev1.ExecuteToolEvent) error { got.events = append(got.events, event); return nil })
		return got
	}
	expect(t, run(), "from the host", true, "")
	// It stays with the host once the gateway serves devices.
	w.connect()
	w.away(t, call)
	// The host must not repeat what a device got.
	call.DispatchId = "call-2"
	w.route(call, route{Owner: w.access.owner, By: "before"})
	w.hosted = nil
	// It started, so the engine does not wait for it without an end.
	if got := run(); connect.CodeOf(got.err) != connect.CodeUnknown || len(w.hosted) != 0 {
		t.Error(got, w.hosted)
	}
	w.sent(0)
}

// route is what another worker saved.
func (w *world) route(r *agentruntimev1.ExecuteToolRequest, way route) {
	w.t.Helper()
	raw, _ := json.Marshal(way)
	if now, err := w.routes.Swap(w.t.Context(), r.GetTurnId(), r.GetDispatchId(), "", string(raw)); err != nil || now != string(raw) {
		w.t.Fatal(now, err)
	}
}

func (w *world) routed(r *agentruntimev1.ExecuteToolRequest) (way route) {
	w.t.Helper()
	raw, err := w.routes.Get(w.t.Context(), r.GetTurnId(), r.GetDispatchId())
	if err != nil || raw == "" || json.Unmarshal([]byte(raw), &way) != nil {
		w.t.Fatal(raw, err)
	}
	return way
}

// A device that lost its connection answers over the next one.
func TestLostConnection(t *testing.T) {
	w := newWorld(t)
	l := w.connect()
	done := w.start(t.Context(), request(localSystem, "readFile", `{"path":"a"}`))
	id := l.next("tool_call_request").RequestID
	l.ws.CloseNow()
	time.Sleep(300 * time.Millisecond)
	w.connect().answer(id, `{"content":"text","success":true}`)
	expect(t, <-done, "text", true, "")
	w.sent(1)
}

// A device drops what it could not send. The previous gateway gave it every call
// once more when it came back. A call that writes is only waited for.
func TestDeviceThatComesBackWithoutTheAnswer(t *testing.T) {
	read := func() *agentruntimev1.ExecuteToolRequest {
		return request(localSystem, "readFile", `{"path":"a"}`, "repeatable", true)
	}
	t.Run("reads again", func(t *testing.T) {
		w := newWorld(t)
		l := w.connect()
		done := w.start(t.Context(), read())
		ids := map[string]bool{l.next("tool_call_request").RequestID: true}
		for range mostAgain {
			l.ws.CloseNow()
			l = w.connect()
			ids[l.next("tool_call_request").RequestID] = true
		}
		// Not more often than the previous gateway.
		l.ws.CloseNow()
		l = w.connect()
		time.Sleep(3 * time.Second)
		w.sent(1 + mostAgain)
		for id := range ids {
			l.answer(id, `{"content":"text","success":true}`)
		}
		expect(t, <-done, "text", true, "")
		if len(ids) != 1+mostAgain {
			t.Errorf("the calls have the names %v", ids)
		}
	})
	t.Run("another worker goes on", func(t *testing.T) {
		w := newWorld(t)
		l := w.connect()
		ctx, leave := context.WithCancelCause(t.Context())
		first := w.start(ctx, read())
		l.next("tool_call_request")
		l.ws.CloseNow()
		l = w.connect()
		id := l.next("tool_call_request").RequestID
		leave(errors.New("the worker leaves"))
		<-first
		second := w.start(t.Context(), read())
		time.Sleep(400 * time.Millisecond)
		l.answer(id, `{"content":"text","success":true}`)
		expect(t, <-second, "text", true, "")
		w.sent(2)
	})
	t.Run("the worker before had it read", func(t *testing.T) {
		w := newWorld(t)
		l := w.connect()
		ctx, leave := context.WithCancelCause(t.Context())
		first := w.start(ctx, read())
		l.next("tool_call_request")
		leave(errors.New("the worker leaves"))
		<-first
		l.ws.CloseNow()
		l = w.connect()
		second := w.start(t.Context(), read())
		l.answer(l.next("tool_call_request").RequestID, `{"content":"text","success":true}`)
		expect(t, <-second, "text", true, "")
		w.sent(2)
	})
	t.Run("does not write again", func(t *testing.T) {
		w := newWorld(t)
		l := w.connect()
		done := w.start(t.Context(), request(localSystem, "writeFile", `{"path":"a","content":"b"}`, "repeatable", false))
		id := l.next("tool_call_request").RequestID
		l.ws.CloseNow()
		l = w.connect()
		time.Sleep(3 * time.Second)
		w.sent(1)
		l.answer(id, `{"content":"written","success":true}`)
		expect(t, <-done, "written", true, "")
	})
}

// Another worker takes the turn over while the device works.
func TestTakeover(t *testing.T) {
	w := newWorld(t)
	l := w.connect()
	ctx, leave := context.WithCancelCause(t.Context())
	first := w.start(ctx, request(localSystem, "writeFile", `{"path":"a","content":"b"}`))
	id := l.next("tool_call_request").RequestID
	leave(errors.New("the worker leaves"))
	if left := <-first; left.err == nil || left.result() != nil {
		t.Fatal(left)
	}
	// The device is in a new session by then, and gets nothing again.
	l.ws.CloseNow()
	l = w.connect()
	second := w.start(t.Context(), request(localSystem, "writeFile", `{"path":"a","content":"b"}`))
	time.Sleep(400 * time.Millisecond)
	l.answer(id, `{"content":"written","success":true}`)
	expect(t, <-second, "written", true, "")
	expect(t, w.run(request(localSystem, "writeFile", `{"path":"a","content":"b"}`)), "written", true, "")
	w.sent(1)
}

// The first worker died before the call got out.
func TestTakeoverOfAnUnsentCall(t *testing.T) {
	w := newWorld(t)
	call := request(localSystem, "readFile", `{"path":"a"}`)
	w.route(call, route{Owner: w.access.owner, By: "before"})
	l := w.connect()
	done := w.start(t.Context(), call)
	l.answer(l.next("tool_call_request").RequestID, `{"content":"text","success":true}`)
	expect(t, <-done, "text", true, "")
	w.sent(1)
}

// A call that did not get out is checked like a new one.
func TestTakeoverOfAnUnsentCallWithoutPermission(t *testing.T) {
	for want, one := range map[string]access{
		"from the host": {changed: true},
		turnedOff("readFile").Get("content").(string): {off: true},
		gone("laptop", "").Get("content").(string):    {gone: true},
	} {
		t.Run(want[:12], func(t *testing.T) {
			w := newWorld(t)
			w.fromHost()
			w.connect()
			call := request(localSystem, "readFile", `{"path":"a"}`)
			w.route(call, route{Owner: w.access.owner, By: "before"})
			one.owner = w.access.owner
			w.access = one
			expect(t, w.run(call), want, !one.gone, "")
			w.sent(0)
		})
	}
}

func TestTakeoverOfAnUnsentCallOfAnAbsentDevice(t *testing.T) {
	w := newWorld(t)
	call := request(localSystem, "readFile", `{"path":"a"}`)
	w.route(call, route{Owner: w.access.owner, By: "before"})
	w.fromHost()
	expect(t, w.run(call), "from the host", true, "")
	if !w.routed(call).Host {
		t.Error("the next worker does not know that the host has the call")
	}
	w.sent(0)
}

// What a device did is told even if the run may not use it anymore.
func TestTakeoverWithoutPermission(t *testing.T) {
	w := newWorld(t)
	l := w.connect()
	call := request(localSystem, "writeFile", `{"path":"a","content":"b"}`)
	ctx, leave := context.WithCancelCause(t.Context())
	first := w.start(ctx, call)
	id := l.next("tool_call_request").RequestID
	leave(errors.New("the worker leaves"))
	<-first
	w.access.gone, w.access.changed, w.access.off = true, true, true
	l.answer(id, `{"content":"written","success":true}`)
	expect(t, w.run(call), "written", true, "")
	w.sent(1)
	if len(w.hosted) != 0 {
		t.Error(w.hosted)
	}
}

// meddler is another worker that acts while the gateway answers.
type meddler struct {
	Gateway
	after func()
}

func (g *meddler) Lookup(ctx context.Context, target devicegateway.Target, kinds ...string) (devicegateway.Info, error) {
	info, err := g.Gateway.Lookup(ctx, target, kinds...)
	g.after()
	return info, err
}

// A worker that lost the turn without knowing must not send the call beside the
// one that has it.
func TestTwoWorkers(t *testing.T) {
	for name, online := range map[string]bool{"online": true, "offline": false} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			w.fromHost()
			if online {
				w.connect()
			}
			call := request(localSystem, "readFile", `{"path":"a"}`)
			r := w.runner()
			r.Gateway = &meddler{w.client, func() { w.route(call, route{Owner: w.access.owner, By: "other"}) }}
			err := r.ExecuteTool(t.Context(), call, func(*agentruntimev1.ExecuteToolEvent) error { return nil })
			if connect.CodeOf(err) != connect.CodeUnavailable || len(w.hosted) != 0 {
				t.Error(err, w.hosted)
			}
			w.sent(0)
		})
	}
}

// vanishing is a gateway whose device got the call from another worker and left
// before anyone asked again.
type vanishing struct {
	Gateway
	probed int
}

func (g *vanishing) Probe(ctx context.Context, request devicegateway.Request) (devicegateway.Result, error) {
	if g.probed++; g.probed == 1 {
		return g.Gateway.Probe(ctx, request)
	}
	return devicegateway.Result{Status: "completed", Result: json.RawMessage(`{"content":"written","success":true}`)}, nil
}

func TestCallThatGotOutJustBefore(t *testing.T) {
	w := newWorld(t)
	w.fromHost()
	call := request(localSystem, "writeFile", `{"path":"a","content":"b"}`)
	w.route(call, route{Owner: w.access.owner, By: "before"})
	r, got := w.runner(), reply{}
	r.Gateway = &vanishing{Gateway: w.client}
	got.err = r.ExecuteTool(t.Context(), call, func(event *agentruntimev1.ExecuteToolEvent) error { got.events = append(got.events, event); return nil })
	expect(t, got, "written", true, "")
	if len(w.hosted) != 0 {
		t.Error("the host made the call again")
	}
}

// broken is a gateway that knows of no call and then gets out of reach.
type broken struct {
	Gateway
	check func()
}

func (g broken) Lookup(context.Context, devicegateway.Target, ...string) (devicegateway.Info, error) {
	g.check()
	return devicegateway.Info{}, errors.New("connection refused")
}

// The worker before may have the call on its way to the gateway, so nobody can
// say that no device gets it.
func TestTakeoverBeforeTheGatewayBreaks(t *testing.T) {
	w := newWorld(t)
	w.fromHost()
	call := request(localSystem, "writeFile", `{"path":"a","content":"b"}`)
	call.DeadlineMs = time.Now().Add(connectTime + time.Second).UnixMilli()
	before := route{Owner: w.access.owner, By: "before"}
	w.route(call, before)
	r, got := w.runner(), reply{}
	r.Gateway = broken{w.client, func() {
		if w.routed(call) == before {
			t.Error("the worker before may still send the call")
		}
	}}
	got.err = r.ExecuteTool(t.Context(), call, func(event *agentruntimev1.ExecuteToolEvent) error { got.events = append(got.events, event); return nil })
	expect(t, got, timedOut(60_000).Get("content").(string), false, "TIMEOUT")
	if len(w.hosted) != 0 {
		t.Error("the host made the call again")
	}
}

// The engine does not wait for the outcome of a call that was stopped.
func TestStopAtTheHost(t *testing.T) {
	for name, cause := range map[string]error{"stop": engine.ErrStopped, "the worker leaves": context.Canceled} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			asked := make(chan struct{})
			w.host = func(*agentruntimev1.ExecuteToolRequest) (*agentruntimev1.ToolResult, error) {
				close(asked)
				time.Sleep(500 * time.Millisecond)
				return &agentruntimev1.ToolResult{Content: "half"}, nil
			}
			ctx, stop := context.WithCancelCause(t.Context())
			done := w.start(ctx, request(localSystem, "runCommand", `{"command":"sleep 9"}`))
			<-asked
			stop(cause)
			if got := <-done; got.err == nil {
				t.Error("held the line")
			}
		})
	}
}

func TestStop(t *testing.T) {
	w := newWorld(t)
	l := w.connect()
	ctx, stop := context.WithCancelCause(t.Context())
	done := w.start(ctx, request(localSystem, "runCommand", `{"command":"sleep 9"}`))
	id := l.next("tool_call_request").RequestID
	stop(engine.ErrStopped)
	if cancel := l.next("tool_call_cancel"); cancel.RequestID != id {
		t.Error(cancel)
	}
	if got := <-done; !errors.Is(got.err, engine.ErrStopped) {
		t.Error(got.err)
	}
	w.sent(1)
}

// An old device may leave out what a new one always sends.
func TestOddReply(t *testing.T) {
	for reply, content := range map[string]string{
		`{"content":{"a":1}}`:                                    `{"a":1}`,
		`{"content":"text","executionTimeMs":"fast"}`:            "text",
		`{"content":null,"success":true}`:                        "",
		`{"content":"text","state":{"completionWatch":"maybe"}}`: "text",
	} {
		t.Run(reply, func(t *testing.T) {
			w := newWorld(t)
			l := w.connect()
			done := w.start(t.Context(), request(localSystem, "readFile", `{"path":"a"}`))
			l.answer(l.next("tool_call_request").RequestID, reply)
			expect(t, <-done, content, true, "")
			w.sent(1)
		})
	}
}

func TestTimeout(t *testing.T) {
	w := newWorld(t)
	l := w.connect()
	late := request(localSystem, "readFile", `{"path":"a"}`)
	late.DeadlineMs = time.Now().Add(700 * time.Millisecond).UnixMilli()
	done := w.start(t.Context(), late)
	l.next("tool_call_request")
	got := <-done
	expect(t, got, timedOut(60_000).Get("content").(string), false, `TIMEOUT`)
	if !strings.Contains(got.result().GetContent(), "（60s）") || field(got.result().GetErrorJson(), "kind") != "stop" {
		t.Error(got.result())
	}
	w.sent(1)
}

// behind is a gateway that learns only at the deadline what the device did.
type behind struct {
	Gateway
	until time.Time
}

func (g behind) Dispatch(ctx context.Context, request devicegateway.Request) (devicegateway.Result, error) {
	_, err := g.Gateway.Dispatch(ctx, request)
	return devicegateway.Result{Status: "pending"}, err
}

func (g behind) Probe(ctx context.Context, request devicegateway.Request) (devicegateway.Result, error) {
	if time.Now().Before(g.until) {
		return devicegateway.Result{Status: "pending"}, nil
	}
	return g.Gateway.Probe(ctx, request)
}

// The device can finish while nobody asks: after the last question, or before
// another worker takes over. What it did counts, not when somebody looks.
func TestResultRightBeforeTheTimeout(t *testing.T) {
	w := newWorld(t)
	l := w.connect()
	call := request(localSystem, "writeFile", `{"path":"a","content":"b"}`)
	call.DeadlineMs = time.Now().Add(time.Second).UnixMilli()
	until := time.UnixMilli(call.DeadlineMs)
	run := func(gateway Gateway) (got reply) {
		r := w.runner()
		r.Gateway = gateway
		got.err = r.ExecuteTool(t.Context(), call, func(event *agentruntimev1.ExecuteToolEvent) error { got.events = append(got.events, event); return nil })
		return got
	}
	answered := make(chan struct{})
	go func() {
		defer close(answered)
		var call frame
		if err := wsjson.Read(t.Context(), l.ws, &call); err != nil {
			t.Error(err)
			return
		}
		l.answer(call.RequestID, `{"content":"written","success":true}`)
	}()
	expect(t, run(behind{w.client, until}), "written", true, "")
	<-answered

	call.DeadlineMs = time.Now().Add(-time.Second).UnixMilli()
	gateway := &shaky{Gateway: w.client}
	expect(t, run(gateway), "written", true, "")
	if gateway.probed != 3 || gateway.dispatched != 0 {
		t.Errorf("asked %d times and sent %d times", gateway.probed, gateway.dispatched)
	}
	w.sent(1)
}

// Every device gets at least five seconds, as it did from the old gateway.
func TestLeastTime(t *testing.T) {
	w := newWorld(t)
	l := w.connect()
	short := request(localSystem, "readFile", `{"path":"a"}`, "timeoutMs", 1000.0)
	short.DeadlineMs = time.Now().Add(time.Second).UnixMilli()
	done := w.start(t.Context(), short)
	id := l.next("tool_call_request").RequestID
	time.Sleep(1300 * time.Millisecond)
	l.answer(id, `{"content":"text","success":true}`)
	expect(t, <-done, "text", true, "")
}

func TestPermission(t *testing.T) {
	w := newWorld(t)
	w.connect()
	w.access.gone = true
	lost := request(localSystem, "readFile", `{"path":"a"}`)
	workspace := "ws"
	lost.Scope.WorkspaceId = &workspace
	got := w.run(lost)
	expect(t, got, "The workspace device is no longer registered or visible for this run.", false, `"code":"DEVICE_NOT_FOUND"`)
	if field(got.result().GetErrorJson(), "workspaceId") != "ws" {
		t.Error(got.result().GetErrorJson())
	}
	w.access.gone = false
	visit := request(browser, "navigate", `{"url":"https://a.test"}`)
	visit.Scope.Visitor = &agentruntimev1.Visitor{UserId: "bob"}
	expect(t, w.run(visit), "The tool API lobe-browser:navigate is not available in this shared conversation.", false, "SHARE_GATE_BLOCKED")
	w.sent(0)
}

func TestTurnedOffTool(t *testing.T) {
	w := newWorld(t)
	w.connect()
	w.access.off = true
	const text = "The tool \"readFile\" has been disabled by the user and cannot be executed. Please inform the user that this tool is currently disabled and can be re-enabled in Settings > Connectors."
	// The check comes before the one of the arguments.
	got := w.run(request(localSystem, "readFile", `{"path":`, "resultMaxLength", 10.0))
	expect(t, got, text, true, "")
	if want := string(js.Stringify(js.Obj("content", []any{js.Obj("text", text, "type", "text")}, "isError", false))); got.result().GetStateJson() != want || field(got.result().GetMetadataJson(), "executionTime") != 0.0 {
		t.Error(got.result())
	}
	w.access.err = errors.New("no database")
	l := w.connect()
	done := w.start(t.Context(), request(localSystem, "readFile", `{"path":"a"}`))
	l.answer(l.next("tool_call_request").RequestID, `{"content":"text","success":true}`)
	expect(t, <-done, "text", true, "")
}

// The host refuses a call after a change, and says why.
func TestChangedAgent(t *testing.T) {
	w := newWorld(t)
	w.connect()
	w.access.changed = true
	call := request(localSystem, "readFile", `{"path":"a"}`)
	w.away(t, call)
	w.access.changed = false
	w.away(t, call)
	w.sent(0)
}

func TestToken(t *testing.T) {
	for name, one := range map[string]struct {
		lives time.Duration
		text  string
		times int
	}{
		"kept":           {lives: time.Hour, times: 1},
		"nearly over":    {lives: 200 * time.Millisecond, times: 2},
		"without an end": {text: `{"token":"run-token","server":"https://lobehub.test"}`, times: 2},
		"no key":         {text: `{"server":"https://lobehub.test"}`, times: 2},
		"nonsense":       {text: `<html>`, times: 2},
	} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			w.signs = func() string {
				if one.text != "" {
					return one.text
				}
				return fmt.Sprintf(`{"token":"run-token","server":"https://lobehub.test","expiresAtMs":%d}`, time.Now().Add(one.lives).UnixMilli())
			}
			r := w.runner()
			for range 2 {
				c, err := r.read(request(localSystem, "runCommand", `{"command":"ls"}`))
				if err != nil {
					t.Fatal(err)
				}
				as, want := c.signedIn(t.Context()), signIn{"run-token", "https://lobehub.test"}
				if name == "no key" || name == "nonsense" {
					want = signIn{}
				}
				if as != want {
					t.Error(as)
				}
				time.Sleep(150 * time.Millisecond)
			}
			if w.signed != one.times {
				t.Errorf("signed %d times", w.signed)
			}
		})
	}
}

func TestVisitorHasNoToken(t *testing.T) {
	w := newWorld(t)
	w.signs = func() string { return `{"token":"run-token","server":"https://lobehub.test"}` }
	l := w.connect()
	call := request(localSystem, "runCommand", `{"command":"ls"}`)
	call.Scope.Visitor = &agentruntimev1.Visitor{UserId: "bob", CanUseDevice: true}
	done := w.start(t.Context(), call)
	got := l.next("tool_call_request")
	if strings.Contains(got.ToolCall.Arguments, "LOBEHUB_JWT") || w.signed != 0 {
		t.Error(got, w.signed)
	}
	l.answer(got.RequestID, `{"content":"text","success":true}`)
	expect(t, <-done, "text", true, "")
}

// A managed device has no credentials to upload what it read.
func TestImageOfAManagedDevice(t *testing.T) {
	const kept = "[Image: a.png] (upload unavailable — no sign-in; the model cannot view this image)"
	for name, uploads := range map[string]bool{"uploaded": true, "not uploaded": false} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			if uploads {
				w.host = func(*agentruntimev1.ExecuteToolRequest) (*agentruntimev1.ToolResult, error) {
					return &agentruntimev1.ToolResult{Content: "[Image: a.png]", StateJson: `{"content":"[Image: a.png]","images":[{"fileId":"f"}]}`, Success: true}, nil
				}
			}
			l := w.connect()
			done := w.start(t.Context(), request(localSystem, "readFile", `{"path":"a.png"}`))
			l.answer(l.next("tool_call_request").RequestID, fmt.Sprintf(`{"content":%q,"success":true,"state":{"content":%[1]q,"totalLines":1}}`, kept))
			got := <-done
			want := fmt.Sprintf(`{"cwd":"/work","deviceId":"laptop","path":"a.png","result":{"content":%q,"state":{"content":%[1]q,"totalLines":1},"success":true}}`, kept)
			if len(w.hosted) != 1 || w.hosted[0].GetApiName() != "upload_device_image" || w.hosted[0].GetArgumentsJson() != want {
				t.Fatal(w.hosted)
			}
			if uploads {
				expect(t, got, "[Image: a.png]", true, "")
			} else {
				expect(t, got, kept, true, "")
			}
			if shown := strings.Contains(got.result().GetStateJson(), `"fileId":"f"`); shown != uploads {
				t.Error(got.result())
			}
		})
	}
}

func TestLongResult(t *testing.T) {
	long := strings.Repeat("0123456789\n", 200)
	for name, host := range map[string]func(*agentruntimev1.ExecuteToolRequest) (*agentruntimev1.ToolResult, error){
		"archived": func(*agentruntimev1.ExecuteToolRequest) (*agentruntimev1.ToolResult, error) {
			return &agentruntimev1.ToolResult{Content: "the start, and where the rest is", Success: true}, nil
		},
		"not archived": func(*agentruntimev1.ExecuteToolRequest) (*agentruntimev1.ToolResult, error) {
			return nil, connect.NewError(connect.CodeInternal, errors.New("no storage"))
		},
		"refused": func(*agentruntimev1.ExecuteToolRequest) (*agentruntimev1.ToolResult, error) {
			return &agentruntimev1.ToolResult{Content: "the archive is closed"}, nil
		},
	} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			w.host = host
			l := w.connect()
			done := w.start(t.Context(), request(localSystem, "readFile", `{"path":"a"}`, "resultMaxLength", 100.0))
			l.answer(l.next("tool_call_request").RequestID, fmt.Sprintf(`{"content":%q,"success":true,"state":{"a":1}}`, long))
			result := (<-done).result()
			if len(w.hosted) != 1 {
				t.Fatal(w.hosted)
			}
			asked := w.hosted[0]
			if !asked.GetInternal() || asked.GetApiName() != "archive_tool_result" || asked.GetDispatchId() == "call-1" || asked.GetToolCallId() != "toolu_1" ||
				field(asked.GetArgumentsJson(), "content") != long || field(asked.GetArgumentsJson(), "apiName") != "readFile" || field(asked.GetArgumentsJson(), "identifier") != localSystem {
				t.Error(asked)
			}
			switch content := result.GetContent(); {
			case name == "archived" && content != "the start, and where the rest is":
				t.Error(content)
			case name != "archived" && (len(content) > 400 || !strings.HasPrefix(content, "0123456789\n") || !strings.Contains(content, "[Showing lines")):
				t.Error(content)
			}
			if !result.GetSuccess() || result.GetStateJson() != `{"a":1}` {
				t.Error(result)
			}
		})
	}
}

// A background start is answered with its handle while the command goes on, also
// when an older device promises to report its end.
func TestBackgroundCommand(t *testing.T) {
	w := newWorld(t)
	l := w.connect()
	done := w.start(t.Context(), request(localSystem, "runCommand", `{"command":"codex login --device-auth","run_in_background":true}`))
	call := l.next("tool_call_request")
	l.answer(call.RequestID, `{"content":"shell_id: sh_1","success":true,"state":{"commandId":"sh_1","completionWatch":true,"isBackground":true,"success":true}}`)
	end := <-done
	if parked := end.deferred(); parked != nil {
		t.Fatal("the run waits for a background command", parked)
	}
	if result := end.result(); result.GetContent() != "shell_id: sh_1" || !result.GetSuccess() {
		t.Error(result)
	}
}

// A command goes on after its call, and the run waits for it.
func TestLongCommand(t *testing.T) {
	w := newWorld(t)
	l := w.connect()
	done := w.start(t.Context(), request(localSystem, "runCommand", `{"command":"make","description":"Build it"}`))
	call := l.next("tool_call_request")
	l.answer(call.RequestID, `{"content":"started","success":true,"state":{"commandId":"sh_1","completionWatch":true,"running":true}}`)
	parked := (<-done).deferred()
	if parked == nil || parked.GetReason() != "remote" || parked.GetNextCheckMs() < time.Now().UnixMilli() {
		t.Fatal(parked)
	}
	if card := field(parked.GetRequestJson(), "state"); js.AsObject(card).Get("status") != "pending" || field(parked.GetRequestJson(), "state", "asyncShell", "commandId") != "sh_1" ||
		field(parked.GetRequestJson(), "state", "backgroundTask", "description") != "Build it" {
		t.Error(parked.GetRequestJson())
	}
	next := request(localSystem, "runCommand", `{"command":"make","description":"Build it"}`)
	next.Continuation = parked.GetContinuation()
	// A gateway without devices knows nothing of it, and it is asked for again.
	r, unknown := w.runner(), (*agentruntimev1.Deferred)(nil)
	r.Absent = absent
	if err := r.ExecuteTool(t.Context(), next, func(event *agentruntimev1.ExecuteToolEvent) error { unknown = event.GetDeferred(); return nil }); err != nil || unknown == nil {
		t.Fatal(unknown, err)
	}
	next.Continuation = unknown.GetContinuation()
	still := w.run(next).deferred()
	if still == nil || still.GetRequestJson() != "" {
		t.Fatal(still)
	}
	l.send(map[string]any{"type": "tool_call_completion", "requestId": call.RequestID, "operationId": "op1", "toolCallId": call.Completion.ToolCallID, "result": json.RawMessage(`{"content":"built","success":true,"executionTimeMs":4200,"state":{"exitCode":0}}`)})
	l.next("tool_call_completion_ack")
	next.Continuation = still.GetContinuation()
	got := w.run(next)
	expect(t, got, "built", true, "")
	if state := got.result().GetStateJson(); field(state, "status") != "completed" || field(state, "backgroundTask", "status") != "completed" || field(got.result().GetMetadataJson(), "executionTime") != 4200.0 || field(got.result().GetMetadataJson(), "deviceExecutionTime") != 4200.0 {
		t.Error(state, got.result().GetMetadataJson())
	}
	w.sent(1)
}

func TestCommandThatNeverEnds(t *testing.T) {
	w := newWorld(t)
	p := parked{Owner: Enrollment{UserID: "alice"}, Began: time.Now().Add(-31 * time.Minute).UnixMilli(), Card: js.Obj("asyncShell", js.Obj("commandId", "sh_1", "timeoutMs", float64(shellTime)), "status", "pending")}
	late := request(localSystem, "runCommand", `{"command":"make"}`)
	late.Continuation, _ = json.Marshal(p)
	for _, one := range []func(context.Context) bool{nil, absent} {
		r, got := w.runner(), reply{}
		r.Absent = one
		got.err = r.ExecuteTool(t.Context(), late, func(event *agentruntimev1.ExecuteToolEvent) error { got.events = append(got.events, event); return nil })
		expect(t, got, "Command did not finish within 30 minutes (shell_id: sh_1). It may still be running on the device — use getCommandOutput to check on it, or killCommand to stop it.", false, `"type":"timeout"`)
	}
	w.sent(0)
}

// `lh connect` gets the calls of files and commands before the desktop app does.
// The browser and Computer Use are of the app, and the host knows whether `lh`
// can do them instead.
func TestProgramsOfADevice(t *testing.T) {
	w := newWorld(t)
	w.fromHost()
	cli := w.connectAs("cli")
	calls := []*agentruntimev1.ExecuteToolRequest{
		request(browser, "listTabs", `{}`),
		request(computerUse, "runCommand", `{"argv":["invoke","display.list"]}`),
		request("tools", "run", `{}`),
	}
	calls[2].Source = "mcp"
	for i, call := range calls {
		call.DispatchId = fmt.Sprint("alone-", i)
		expect(t, w.run(call), "from the host", true, "")
	}
	w.sent(0)

	desktop := w.connect()
	for i, call := range calls {
		call.DispatchId = fmt.Sprint("both-", i)
		done := w.start(t.Context(), call)
		desktop.answer(desktop.next("tool_call_request").RequestID, `{"content":"from the app","success":true}`)
		expect(t, <-done, "from the app", true, "")
	}
	done := w.start(t.Context(), request(localSystem, "readFile", `{"path":"a"}`))
	cli.answer(cli.next("tool_call_request").RequestID, `{"content":"from the CLI","success":true}`)
	expect(t, <-done, "from the CLI", true, "")
}

func TestScreenshot(t *testing.T) {
	const shot = `{"content":"","success":true,"state":{"dataUrl":"data:image/png;base64,iVBORw0KGgo=","width":10}}`
	for name, stores := range map[string]bool{"stored": true, "not stored": false} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			if stores {
				w.host = func(*agentruntimev1.ExecuteToolRequest) (*agentruntimev1.ToolResult, error) {
					return &agentruntimev1.ToolResult{Success: true, StateJson: `{"fileId":"file_1","url":"https://files.test/1"}`}, nil
				}
			}
			l := w.connect()
			done := w.start(t.Context(), request(browser, "screenshot", `{}`))
			call := l.next("tool_call_request")
			if call.ToolCall.Arguments != `{"__agentId":"agt","__topicId":"tpc"}` {
				t.Error(call.ToolCall.Arguments)
			}
			l.answer(call.RequestID, shot)
			got := <-done
			if len(w.hosted) != 1 || w.hosted[0].GetArgumentsJson() != `{"data":"iVBORw0KGgo=","mimeType":"image/png"}` {
				t.Error(w.hosted)
			}
			content, state := "", field(shot, "state")
			if stores {
				content = "Screenshot captured and stored as file file_1. Cite that id when a tool asks for a fileId."
				state = field(`{"width":10,"images":[{"fileId":"file_1","mediaType":"image/png","url":"https://files.test/1"}],"url":"https://files.test/1"}`)
			}
			expect(t, got, content, true, "")
			if got.result().GetStateJson() != string(js.Stringify(state)) {
				t.Error(got.result().GetStateJson())
			}
		})
	}
}

func TestMCP(t *testing.T) {
	w := newWorld(t)
	l := w.connect()
	run := request("tools", "run", `{"secret":1}`)
	run.Source = "mcp"
	done := w.start(t.Context(), run)
	call := l.next("tool_call_request")
	ticket := call.ToolCall.Arguments
	mac := hmac.New(sha256.New, []byte("key"))
	fmt.Fprintf(mac, `["lobehub.agentruntime.v1.device-mcp","op1","call-1","call-1","laptop",%d]`, run.GetDeadlineMs())
	if call.ToolCall.Identifier != "lobe-device-mcp" || call.ToolCall.APIName != "execute" ||
		ticket != fmt.Sprintf(`{"actionId":"call-1","dispatchId":"call-1","expiresAtMs":%d,"proof":"%s"}`, run.GetDeadlineMs(), hex.EncodeToString(mac.Sum(nil))) {
		t.Errorf("%+v", call)
	}
	// A slow server is answered for by a later message.
	l.answer(call.RequestID, `{"content":"","success":true,"state":{"completionWatch":true}}`)
	time.Sleep(300 * time.Millisecond)
	l.send(map[string]any{"type": "tool_call_completion", "requestId": call.RequestID, "operationId": "op1", "toolCallId": call.Completion.ToolCallID, "result": json.RawMessage(`{"content":"found","success":true}`)})
	expect(t, <-done, "found", true, "")

	// The host looks for another device when this one is gone. After that a
	// returned device must not get it.
	l.ws.CloseNow()
	time.Sleep(200 * time.Millisecond)
	run.DispatchId = "call-2"
	w.away(t, run)
	if w.hosted[0] != run {
		t.Error(w.hosted)
	}
	w.connect()
	w.away(t, run)
	w.sent(1)
}

func TestHostCalls(t *testing.T) {
	w := newWorld(t)
	w.connect()
	unsaid := request(localSystem, "runCommand", `{"command":"ls"}`)
	unsaid.RuntimeJson = `{"device":{"id":"laptop","binding":null}}`
	unbound := request(localSystem, "readFile", `{"path":"a"}`)
	unbound.RuntimeJson = `{"device":{"id":"laptop","sandbox":false}}`
	waiting := request(localSystem, "runCommand", `{"command":"ls"}`)
	waiting.Continuation = []byte("sealed by the host")
	// The approval of these followed the rules of the connector.
	posing, claiming := request(localSystem, "runCommand", `{"command":"ls"}`), request(browser, "click", `{}`)
	posing.ManifestJson, posing.Source = `{"identifier":"lobe-local-system","type":"mcp"}`, "mcp"
	claiming.ManifestJson = `{"identifier":"lobe-local-system","type":"mcp"}`
	// The connector was taken away while its call waited for the approval.
	left, former := request(localSystem, "runCommand", `{"command":"ls"}`), request("lobe-computer-use", "runCommand", `{"argv":["ls"]}`)
	left.Source, former.Source = "mcp", "mcp"
	for name, one := range map[string]*agentruntimev1.ExecuteToolRequest{
		"credential":              request(localSystem, "runCommand", `{"command":"deploy","credentialKey":"aws"}`),
		"skill":                   request("lobe-skills", "execScript", `{}`),
		"device list":             request("lobe-remote-device", "listOnlineDevices", `{}`),
		"hooks":                   request(localSystem, "readFile", `{"path":"a"}`, "hosted", true),
		"unknown API":             request(localSystem, "fly", `{}`),
		"nobody knows of sandbox": unsaid,
		"nobody knows the start":  unbound,
		"the host waits for it":   waiting,
		"connector named like it": posing,
		"and called like it":      claiming,
		"connector is gone":       left,
		"its name was a former":   former,
		"browser of the sandbox":  request(browser, "navigate", `{"url":"https://a.test"}`, "id", ""),
	} {
		t.Run(name, func(t *testing.T) {
			w.away(t, one)
			if string(w.hosted[0].GetContinuation()) != string(one.GetContinuation()) {
				t.Error(w.hosted)
			}
		})
	}
	w.sent(0)
}

func TestLongArguments(t *testing.T) {
	w := newWorld(t)
	w.connect()
	expect(t, w.run(request(localSystem, "writeFile", string(js.Stringify(js.Obj("path", "a", "content", strings.Repeat("x", 32<<20)))))), gatewayFailure(413, "").Get("content").(string), false, "DEVICE_GATEWAY_REJECTED (HTTP 413)")
	w.sent(0)
	for name, content := range map[string]string{"text": strings.Repeat("\"x\"\n", 400_000), "HTML": strings.Repeat("<", 6<<20)} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			l := w.connect()
			long := request(localSystem, "writeFile", string(js.Stringify(js.Obj("path", "a", "content", content))))
			long.DeadlineMs = time.Now().Add(time.Minute).UnixMilli()
			done := w.start(t.Context(), long)
			call := l.next("tool_call_request")
			l.answer(call.RequestID, `{"content":"written","success":true}`)
			expect(t, <-done, "written", true, "")
		})
	}
}

// shaky is a gateway whose replies get lost.
type shaky struct {
	Gateway
	dispatched, probed int
}

func (g *shaky) Dispatch(ctx context.Context, request devicegateway.Request) (devicegateway.Result, error) {
	g.dispatched++
	if result, err := g.Gateway.Dispatch(ctx, request); err != nil {
		return result, err
	}
	return devicegateway.Result{Status: "unknown"}, errors.New("connection reset")
}

func (g *shaky) Probe(ctx context.Context, request devicegateway.Request) (devicegateway.Result, error) {
	if g.probed++; g.probed < 3 {
		return devicegateway.Result{Status: "unknown"}, errors.New("connection reset")
	}
	return g.Gateway.Probe(ctx, request)
}

func TestLostReply(t *testing.T) {
	w := newWorld(t)
	l := w.connect()
	gateway := &shaky{Gateway: w.client}
	answered := make(chan struct{})
	go func() {
		defer close(answered)
		var call frame
		if err := wsjson.Read(t.Context(), l.ws, &call); err != nil {
			t.Error(err)
			return
		}
		l.answer(call.RequestID, `{"content":"written","success":true}`)
	}()
	var got reply
	got.err = New(Config{Gateway: gateway, Access: w.access, Host: w, Routes: w.routes}).ExecuteTool(t.Context(), request(localSystem, "writeFile", `{"path":"a","content":"b"}`), func(event *agentruntimev1.ExecuteToolEvent) error {
		got.events = append(got.events, event)
		return nil
	})
	<-answered
	expect(t, got, "written", true, "")
	if gateway.dispatched != 1 || gateway.probed != 3 {
		t.Errorf("sent %d times and asked %d times", gateway.dispatched, gateway.probed)
	}
}
