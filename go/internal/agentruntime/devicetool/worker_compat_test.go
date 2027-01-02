package devicetool

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentruntime/engine"
	"github.com/lobehub/lobehub/go/internal/bridge"
	"github.com/lobehub/lobehub/go/internal/devicegateway"
	"github.com/lobehub/lobehub/go/internal/redisdb"
	"github.com/lobehub/lobehub/go/internal/testutil/testpeer"
	"github.com/lobehub/lobehub/go/internal/testutil/testredis"
	"github.com/lobehub/lobehub/go/pkg/js"
)

// edge is a world whose devices are connected to the Device Gateway Worker,
// the way released clients do it. The Go gateway reaches them over the bridge.
type edge struct {
	*world
	options testpeer.Options
	users   testpeer.Users
	peer    *testpeer.Peer
	pool    *bridge.Pool

	inbox    sync.Mutex
	receipts []string // late results that LobeHub got
	redeemed []string // tickets that LobeHub got
}

func newEdge(t *testing.T) *edge {
	t.Helper()
	testpeer.Fixtures(t)
	w := &edge{users: testpeer.NewUsers(t)}
	lobehub := httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		w.inbox.Lock()
		defer w.inbox.Unlock()
		if r.Header.Get("Authorization") != "Bearer "+w.peer.ReceiptToken {
			t.Error("LobeHub got a request without the token of the gateway")
		}
		switch r.URL.Path {
		case "/api/agent/device-tool-completion":
			w.receipts = append(w.receipts, string(body))
		case "/api/agent-runtime/v1/internal/device-mcp":
			w.redeemed = append(w.redeemed, string(body))
			_, _ = rw.Write([]byte(`{"apiName":"list","arguments":"{\"dir\":\"/\"}","identifier":"files","params":{"type":"stdio","name":"files","command":"npx","args":["-y","files"]}}`))
		default:
			t.Error("unexpected request", r.URL.Path)
		}
	}))
	t.Cleanup(lobehub.Close)
	redis, deployment := testredis.URL(t), rand.Text()
	db, err := redisdb.Open(redis, deployment, 4)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	w.world = &world{t: t, access: access{owner: Enrollment{UserID: "alice"}}, routes: SharedRoutes{db, deployment}}
	w.options = testpeer.Options{Role: "device", Users: w.users, Dir: t.TempDir(), LobeHub: lobehub.URL}
	w.restart()
	return w
}

// restart ends the Worker, if there is one, and starts it with the same storage
// at the same place. No memory and no connection is left.
func (w *edge) restart() {
	t := w.t // The Worker outlives a subtest.
	t.Helper()
	// The new Worker may deliver a late result before its token is known here.
	w.inbox.Lock()
	defer w.inbox.Unlock()
	if w.peer != nil {
		w.peer.Stop()
	}
	w.peer = testpeer.Start(t, w.options)
	w.options.Addr = w.peer.Addr
	pool, err := bridge.New(w.peer.Config)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	w.pool = pool
	mux, token := http.NewServeMux(), rand.Text()+rand.Text()
	devicegateway.RegisterRemote(t.Context(), mux, pool)
	server := httptest.NewServer(mux)
	t.Cleanup(server.Close)
	w.client = devicegateway.Client{BaseURL: server.URL, ServiceToken: token}
}

// login connects a client that knows nothing of the new engine, unless it
// declares something.
func (w *edge) login(connection, channel string, capabilities map[string]bool) *laptop {
	t := w.t // The connection outlives a subtest.
	t.Helper()
	ws, _, err := websocket.Dial(t.Context(), w.peer.URL+"/ws?userId=alice&deviceId=laptop&platform=darwin&connectionId="+connection+"&channel="+channel, nil)
	if err != nil {
		t.Fatal(err)
	}
	ws.SetReadLimit(100 << 20)
	t.Cleanup(func() { ws.CloseNow() })
	auth := map[string]any{"type": "auth", "token": w.users.Token(t, "alice"), "tokenType": "jwt"}
	if capabilities != nil {
		auth["capabilities"] = capabilities
	}
	l := &laptop{w.world, ws}
	l.send(auth)
	l.next("auth_success")
	return l
}

// legacy has the Worker make a call the way LobeHub Server does.
func (w *edge) legacy(t *testing.T, call string) <-chan string {
	done := make(chan string, 1)
	go func() {
		request, _ := http.NewRequestWithContext(t.Context(), http.MethodPost, "http://"+w.peer.Addr+"/api/device/tool-call", strings.NewReader(call))
		request.Header.Set("Authorization", "Bearer "+w.peer.ServiceToken)
		request.Header.Set("Content-Type", "application/json")
		response, err := http.DefaultClient.Do(request)
		if err != nil {
			done <- err.Error()
			return
		}
		defer response.Body.Close()
		body, _ := io.ReadAll(response.Body)
		done <- string(body)
	}()
	return done
}

// raw is the next frame as it came.
func (l *laptop) raw(t *testing.T) (all map[string]any, f frame) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	_, text, err := l.ws.Read(ctx)
	if err != nil || json.Unmarshal(text, &all) != nil || json.Unmarshal(text, &f) != nil {
		t.Fatal(err)
	}
	return all, f
}

func numbered(r *agentruntimev1.ExecuteToolRequest, id string) *agentruntimev1.ExecuteToolRequest {
	r.DispatchId, r.TurnId = id, "op_1798459200000_agt_a_tpc_"+id+"_go_0123456789abcdef"
	return r
}

// The Go gateway, the runner and the Worker as they are deployed. Only the
// device and LobeHub are played by the test.
func TestWorker(t *testing.T) {
	w := newEdge(t)
	// The runs below are not parallel: they share the device.
	l := w.login("cli", "cli", nil)

	t.Run("both engines send the same frames", func(t *testing.T) {
		desktop := w.login("desktop", "desktop", nil)
		defer desktop.ws.CloseNow()
		for _, c := range []struct{ id, identifier, api, args, legacy string }{
			{"file", localSystem, "readFile", `{"path":"a.txt"}`, `"toolCall":{"apiName":"readFile","identifier":"lobe-local-system","type":"tool"}`},
			{"command", localSystem, "runCommand", `{"command":"echo \"<é>\" && ls"}`, `"completion":{"callbackUrl":"http://127.0.0.1:1/","toolCallId":"command","ttlMs":60000},"toolCall":{"apiName":"runCommand","identifier":"lobe-local-system","type":"tool"}`},
			{"mcp", "files", "list", `{"dir":"/"}`, ""},
		} {
			call := numbered(request(c.identifier, c.api, c.args), c.id)
			l := l
			if c.legacy == "" {
				call.Source, l = "mcp", desktop
			}
			done := w.start(t.Context(), call)
			fresh, f := l.raw(t)
			l.answer(f.RequestID, `{"content":"text","success":true,"executionTimeMs":7}`)
			reply := <-done
			expect(t, reply, "text", true, "")
			if own := field(reply.result().GetMetadataJson(), "deviceExecutionTime"); own != 7.0 {
				t.Errorf("%s: the device took %v", c.id, own)
			}

			var old map[string]any
			if c.legacy == "" {
				old = map[string]any{"toolCall": map[string]any{"apiName": "list", "arguments": `{"dir":"/"}`, "identifier": "files", "type": "mcp", "params": map[string]any{"type": "stdio", "name": "files", "command": "npx", "args": []string{"-y", "files"}}}, "clientKinds": []string{"desktop"}}
			} else if err := json.Unmarshal([]byte("{"+c.legacy+"}"), &old); err != nil {
				t.Fatal(err)
			} else {
				old["operationId"] = call.TurnId
				old["toolCall"].(map[string]any)["arguments"] = fresh["toolCall"].(map[string]any)["arguments"]
			}
			old["userId"], old["deviceId"], old["timeout"] = "alice", "laptop", 60000
			body, _ := json.Marshal(old)
			answer := w.legacy(t, string(body))
			before, f := l.raw(t)
			l.answer(f.RequestID, `{"content":"text","success":true}`)
			<-answer
			delete(before, "requestId")
			delete(fresh, "requestId")
			got, want := js.Stringify(plain(t, fresh)), js.Stringify(plain(t, before))
			if !bytes.Equal(got, want) {
				t.Errorf("%s\nnew %s\nold %s", c.id, got, want)
			}
			t.Logf("%s: %s", c.id, got)
		}
		w.inbox.Lock()
		defer w.inbox.Unlock()
		if len(w.redeemed) != 1 {
			t.Fatal(w.redeemed)
		}
		ticket := js.AsObject(field(w.redeemed[0]))
		facts := facts{turn: "op_1798459200000_agt_a_tpc_mcp_go_0123456789abcdef", dispatch: "mcp", id: "laptop"}
		expires, _ := ticket.Get("expiresAtMs").(float64)
		if want := facts.ticket([]byte("key"), int64(expires)); ticket.Get("proof") != want.Get("proof") || ticket.Get("turnId") != "op_1798459200000_agt_a_tpc_mcp_go_0123456789abcdef" || ticket.Get("userId") != "alice" || ticket.Get("deviceId") != "laptop" || ticket.Get("toolCallId") != "mcp" {
			t.Error(w.redeemed)
		}
	})

	t.Run("a command outlives its call", func(t *testing.T) {
		call := numbered(request(localSystem, "runCommand", `{"command":"make"}`), "long")
		done := w.start(t.Context(), call)
		f := l.next("tool_call_request")
		l.answer(f.RequestID, `{"content":"still running","success":true,"state":{"running":true,"completionWatch":true,"commandId":"sh_1","shellId":"sh_1"}}`)
		parked := (<-done).deferred()
		if parked == nil {
			t.Fatal("the run does not wait")
		}
		// Meanwhile the legacy engine uses the device.
		answer := w.legacy(t, `{"userId":"alice","operationId":"op_old","toolCall":{"apiName":"readFile","arguments":"{}","identifier":"lobe-local-system","type":"tool"}}`)
		l.answer(l.next("tool_call_request").RequestID, `{"content":"old engine","success":true}`)
		if got := <-answer; !strings.Contains(got, "old engine") {
			t.Fatal(got)
		}
		l.send(map[string]any{"type": "tool_call_completion", "operationId": f.OperationID, "toolCallId": f.Completion.ToolCallID, "result": json.RawMessage(`{"content":"built","success":true,"state":{"exitCode":0}}`)})
		ack, _ := l.raw(t)
		if ack["status"] != "delivered" {
			t.Fatal(ack)
		}
		w.inbox.Lock()
		receipts := strings.Join(w.receipts, "\n")
		w.inbox.Unlock()
		if want := `{"actionId":"long","deviceId":"laptop","dispatchId":"long","engine":"go-v1","operationId":"op_1798459200000_agt_a_tpc_long_go_0123456789abcdef","toolCallId":"long","userId":"alice","result":{"success":true,"content":"built","state":{"exitCode":0}}}`; receipts != want {
			t.Error(receipts)
		}
		next := numbered(request(localSystem, "runCommand", `{"command":"make"}`), "long")
		next.Continuation = parked.GetContinuation()
		expect(t, w.run(next), "built", true, "")
	})

	t.Run("a stop", func(t *testing.T) {
		stop := func(l *laptop, id string) (frame, reply) {
			ctx, stop := context.WithCancelCause(t.Context())
			done := w.start(ctx, numbered(request(localSystem, "runCommand", `{"command":"sleep 9"}`), id))
			f := l.next("tool_call_request")
			stop(engine.ErrStopped)
			if id == "stop-new" {
				if cancel := l.next("tool_call_cancel"); cancel.RequestID != f.RequestID {
					t.Error(cancel)
				}
			}
			return f, <-done
		}
		// An old client is not told, and may finish later.
		f, got := stop(l, "stop-old")
		if !errors.Is(got.err, engine.ErrStopped) {
			t.Error(got.err)
		}
		l.answer(f.RequestID, `{"content":"finished anyway","success":true}`)
		name := devicegateway.Request{Target: devicegateway.Target{UserID: "alice", DeviceID: "laptop"}, OperationID: "op_1798459200000_agt_a_tpc_stop-old_go_0123456789abcdef", ToolCallID: "stop-old", ActionID: "stop-old", DispatchID: "stop-old"}
		for end := time.Now().Add(3 * time.Second); ; time.Sleep(20 * time.Millisecond) {
			if late, err := w.client.Probe(t.Context(), name); err == nil && late.Status == "completed" {
				break
			} else if time.Now().After(end) {
				t.Fatal(late, err)
			}
		}
		recent := w.login("cli", "cli", map[string]bool{"toolCallCancelV1": true})
		_, got = stop(recent, "stop-new")
		if !errors.Is(got.err, engine.ErrStopped) {
			t.Error(got.err)
		}
		l = w.login("cli", "cli", nil)
	})

	t.Run("the desktop app beside the CLI", func(t *testing.T) {
		desktop := w.login("desktop", "desktop", nil)
		done := w.start(t.Context(), numbered(request(localSystem, "readFile", `{"path":"a"}`), "both"))
		l.answer(l.next("tool_call_request").RequestID, `{"content":"from the CLI","success":true}`)
		expect(t, <-done, "from the CLI", true, "")
		done = w.start(t.Context(), numbered(request(browser, "listTabs", `{}`), "tabs"))
		desktop.answer(desktop.next("tool_call_request").RequestID, `{"content":"no tabs","success":true}`)
		expect(t, <-done, "no tabs", true, "")
		l.ws.CloseNow()
		time.Sleep(300 * time.Millisecond)
		done = w.start(t.Context(), numbered(request(localSystem, "readFile", `{"path":"a"}`), "alone"))
		desktop.answer(desktop.next("tool_call_request").RequestID, `{"content":"from the app","success":true}`)
		expect(t, <-done, "from the app", true, "")
		desktop.ws.CloseNow()
		l = w.login("cli", "cli", nil)
	})

	t.Run("a device that reconnects", func(t *testing.T) {
		done := w.start(t.Context(), numbered(request(localSystem, "writeFile", `{"path":"a","content":"b"}`), "lost"))
		id := l.next("tool_call_request").RequestID
		l.ws.CloseNow()
		time.Sleep(300 * time.Millisecond)
		l = w.login("cli", "cli", nil)
		l.answer(id, `{"content":"written","success":true}`)
		expect(t, <-done, "written", true, "")

		// It reconnects between the lookup and the call. The call is not sent to
		// a connection that Go did not see, and then goes to the new one.
		runner := w.runner()
		moved := &moving{Client: w.client, move: func() { l = w.login("cli", "cli", nil) }}
		runner.Gateway = moved
		call := numbered(request(localSystem, "writeFile", `{"path":"a","content":"b"}`), "moved")
		var got reply
		ended := make(chan struct{})
		go func() {
			defer close(ended)
			got.err = runner.ExecuteTool(t.Context(), call, func(event *agentruntimev1.ExecuteToolEvent) error { got.events = append(got.events, event); return nil })
		}()
		for end := time.Now().Add(5 * time.Second); moved.dispatches() < 2; time.Sleep(20 * time.Millisecond) {
			if time.Now().After(end) {
				t.Fatal("the call was given up")
			}
		}
		l.answer(l.next("tool_call_request").RequestID, `{"content":"written once","success":true}`)
		<-ended
		expect(t, got, "written once", true, "")
	})

	t.Run("another worker and another Worker", func(t *testing.T) {
		ctx, leave := context.WithCancelCause(t.Context())
		call := numbered(request(localSystem, "writeFile", `{"path":"a","content":"b"}`), "takeover")
		first := w.start(ctx, call)
		id := l.next("tool_call_request").RequestID
		leave(errors.New("the worker leaves"))
		<-first
		w.restart()
		l = w.login("cli", "cli", nil)
		second := w.start(t.Context(), call)
		time.Sleep(400 * time.Millisecond)
		l.answer(id, `{"content":"written before the restart","success":true}`)
		expect(t, <-second, "written before the restart", true, "")
		// Nobody waited for the first reply that came after the restart.
		expect(t, w.run(call), "written before the restart", true, "")
	})

	t.Run("the result of a call that takes long", func(t *testing.T) {
		ctx, leave := context.WithCancelCause(t.Context())
		call := numbered(request(localSystem, "writeFile", `{"path":"a","content":"b"}`), "waits")
		first := w.start(ctx, call)
		id := l.next("tool_call_request").RequestID
		leave(errors.New("the worker leaves"))
		<-first
		counting := &counting{Client: w.client}
		runner, got, ended := w.runner(), reply{}, make(chan time.Time, 1)
		runner.Gateway = counting
		go func() {
			got.err = runner.ExecuteTool(t.Context(), call, func(event *agentruntimev1.ExecuteToolEvent) error { got.events = append(got.events, event); return nil })
			ended <- time.Now()
		}()
		time.Sleep(3 * time.Second)
		answered := time.Now()
		l.answer(id, `{"content":"written slowly","success":true}`)
		late := (<-ended).Sub(answered)
		expect(t, got, "written slowly", true, "")
		// A Worker from before probes could wait is asked again and again.
		if asked := counting.probes.Load(); asked == 1 && late > time.Second || asked > 10 {
			t.Errorf("came %s after the answer of the device, asked %d times", late, asked)
		} else {
			t.Logf("came %s after the answer of the device, asked %d times", late, asked)
		}
	})

	t.Run("large files", func(t *testing.T) {
		// A line break is escaped twice on the way, so that the second frame is
		// close to the 32 MiB that a Worker can receive.
		for _, size := range []int{2 << 20, 27 << 20} {
			text := strings.Repeat("0123456789abcde\n", size/16)
			started := time.Now()
			id := "large-" + js.String(float64(size))
			args, _ := json.Marshal(map[string]string{"path": "a", "content": text})
			call := numbered(request(localSystem, "writeFile", string(args)), id)
			done := w.start(t.Context(), call)
			f := l.next("tool_call_request")
			if field(f.ToolCall.Arguments, "content") != text {
				t.Fatal("the device got another text")
			}
			l.answer(f.RequestID, `{"content":"ok","success":true,"state":{"echo":`+string(js.Stringify(text))+`}}`)
			got := <-done
			expect(t, got, "ok", true, "")
			if field(got.result().GetStateJson(), "echo") != text {
				t.Fatal("lost a part of the result")
			}
			expect(t, w.run(call), "ok", true, "")
			t.Logf("%d MiB there and back, and read again, in %s", size>>20, time.Since(started).Round(time.Millisecond))
		}
	})

	t.Run("nothing stays connected", func(t *testing.T) {
		for end := time.Now().Add(5 * time.Second); w.pool.Budget().Connections > 0; time.Sleep(20 * time.Millisecond) {
			if time.Now().After(end) {
				t.Fatal("the bridge is still open")
			}
		}
	})

	t.Run("without a device the host has the call", func(t *testing.T) {
		l.ws.CloseNow()
		time.Sleep(300 * time.Millisecond)
		w.away(t, numbered(request(localSystem, "readFile", `{"path":"a"}`), "offline"))
	})
}

func plain(t *testing.T, value map[string]any) any {
	t.Helper()
	raw, err := json.Marshal(value) // Sorts the keys.
	if err != nil {
		t.Fatal(err)
	}
	parsed, err := js.Parse(string(raw))
	if err != nil {
		t.Fatal(err)
	}
	return parsed
}

// counting counts the probes.
type counting struct {
	devicegateway.Client
	probes atomic.Int32
}

func (c *counting) Probe(ctx context.Context, request devicegateway.Request) (devicegateway.Result, error) {
	c.probes.Add(1)
	return c.Client.Probe(ctx, request)
}

// moving is a gateway whose device reconnects after the first lookup.
type moving struct {
	devicegateway.Client
	move func()

	mu   sync.Mutex
	sent int
	once sync.Once
}

func (m *moving) Lookup(ctx context.Context, target devicegateway.Target, kinds ...string) (devicegateway.Info, error) {
	info, err := m.Client.Lookup(ctx, target, kinds...)
	m.once.Do(m.move)
	return info, err
}

func (m *moving) Dispatch(ctx context.Context, request devicegateway.Request) (devicegateway.Result, error) {
	m.mu.Lock()
	m.sent++
	m.mu.Unlock()
	return m.Client.Dispatch(ctx, request)
}

func (m *moving) dispatches() int {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.sent
}
