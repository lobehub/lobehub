package devicegateway

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/redis/go-redis/v9"

	"github.com/lobehub/lobehub/go/internal/testutil/testredis"
)

func pair(t *testing.T, callback http.HandlerFunc) (*fixture, *fixture) {
	t.Helper()
	return configuredPair(t, callback, nil)
}

func configuredPair(t *testing.T, callback http.HandlerFunc, configure func(string, *Config)) (*fixture, *fixture) {
	t.Helper()
	endpoint := os.Getenv("GO_TEST_REDIS_URL")
	if endpoint == "" {
		t.Skip("set GO_TEST_REDIS_URL for multi-replica tests")
	}
	opt, err := redis.ParseURL(endpoint)
	if err != nil {
		t.Fatal(err)
	}
	db := redis.NewClient(opt)
	t.Cleanup(func() { db.Close() })
	base := setup(t, callback)
	members := map[string]string{}
	servers := map[string]*httptest.Server{}
	for _, id := range []string{"a", "b"} {
		srv := httptest.NewUnstartedServer(nil)
		members[id] = "http://" + srv.Listener.Addr().String()
		servers[id] = srv
	}
	shared := ClusterConfig{DB: db, Deployment: rand.Text(), PeerToken: secret(), Peers: members}
	replicas := map[string]*fixture{}
	for id, srv := range servers {
		cfg := base
		config := shared
		config.InstanceID = id
		cfg.Cluster = &config

		if configure != nil {
			configure(id, &cfg)
		}
		hub, err := New(cfg)
		if err != nil {
			t.Fatal(err)
		}
		mux := http.NewServeMux()
		hub.Register(mux, mux)
		srv.Config.Handler = mux
		srv.Start()
		ctx, stop := context.WithTimeout(t.Context(), 10*time.Second)
		replicas[id] = &fixture{hub, Client{BaseURL: srv.URL, ServiceToken: secret()}, ctx, func() {
			stop()
			if hub.ctx.Err() == nil {
				hub.Close()
			}
			srv.Close()
		}}
		t.Cleanup(replicas[id].close)
	}
	return replicas["a"], replicas["b"]
}

func TestDeviceReplicasTakeoverWithLostRouteAndLateReceipt(t *testing.T) {
	var callbacks atomic.Int32
	home, other := pair(t, func(w http.ResponseWriter, r *http.Request) {
		var msg struct {
			Target
			DispatchID string
		}
		if json.NewDecoder(r.Body).Decode(&msg) != nil || msg.Target != owner || msg.DispatchID != "disp" {
			t.Error("wrong receipt target")
		}
		callbacks.Add(1)
		w.WriteHeader(200)
	})
	ws, req := other.device(t)
	info, err := home.Lookup(home.ctx, owner)
	if err != nil || info.SessionEpoch != req.SessionEpoch {
		t.Fatal(info, err)
	}
	for _, target := range []Target{{"alice", "workspace", "laptop"}, {"other", "", "laptop"}} {
		if v, err := home.Lookup(home.ctx, target); err != nil || v.Online {
			t.Fatal("cross-account route", err)
		}
	}
	pending := make(chan Result, 1)
	go func() { got, _ := home.Dispatch(home.ctx, req); pending <- got }()
	cmd := other.read(t, ws, "tool_call_request")
	if cmd["requestId"] != req.DispatchID {
		t.Fatal(cmd)
	}
	_ = send(other.ctx, ws, envelope{Type: "tool_call_response", RequestID: req.DispatchID, Result: json.RawMessage(`{"success":true,"content":"","state":{"completionWatch":true}}`)})
	if result := <-pending; result.Status != "pending" {
		t.Fatal(result)
	}
	if result, err := home.Dispatch(home.ctx, req); err != nil || result.Status != "pending" {
		t.Fatal(result, err)
	}
	route := home.replicas
	// Remove only our synthetic routing key. Never flush a shared test service.
	if err := route.cfg.DB.Del(home.ctx, route.routeKey(owner)).Err(); err != nil {
		t.Fatal(err)
	}
	if result, err := other.Probe(other.ctx, req); err != nil || result.Status != "pending" {
		t.Fatal(result, err)
	}
	if info, err := home.Lookup(home.ctx, owner); err != nil || info.Online {
		t.Fatal("route silently revived", err)
	}
	newer, active := home.device(t)
	if active.SessionEpoch <= req.SessionEpoch {
		t.Fatal("epoch reset")
	}
	if _, err := other.Dispatch(other.ctx, req); err == nil {
		t.Fatal("stale dispatch allowed")
	}
	if _, err := other.Dispatch(other.ctx, active); err == nil {
		t.Fatal("conflicting dispatch allowed")
	}
	for range 2 {
		_ = send(home.ctx, newer, envelope{Type: "tool_call_completion", OperationID: req.OperationID, ToolCallID: req.ToolCallID, Result: json.RawMessage(`{"success":true,"content":"ok"}`)})
		if ack := home.read(t, newer, "tool_call_completion_ack"); ack["status"] != "delivered" {
			t.Fatal(ack)
		}
	}
	if callbacks.Load() != 1 || other.Stats().Dispatches != 1 || home.Stats().Dispatches != 0 {
		t.Fatal("execution repeated")
	}
	_ = send(other.ctx, ws, envelope{Type: "heartbeat"})
	if _, _, e := ws.Read(other.ctx); e == nil {
		t.Fatal("old heartbeat survived takeover")
	}
	if got, e := other.Probe(other.ctx, req); e != nil || got.Status != "completed" {
		t.Fatal(got, e)
	}
}

func TestDeviceReplicasNativeProbeAndPeerAuth(t *testing.T) {
	home, other := pair(t, func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(200) })
	const base = "/agent-runtime/v1/devices/laptop/"
	create := func(f *fixture) (string, uint64) {
		raw := f.request(t, base+"sessions", f.ticket(t, owner, ""), 0, `{"version":1}`, 201)
		var res struct {
			SessionID    string
			SessionEpoch uint64
		}
		if err := json.Unmarshal(raw, &res); err != nil {
			t.Fatal(err)
		}
		return res.SessionID, res.SessionEpoch
	}
	token, epoch := create(home)
	other.request(t, peerPath, home.cfg.ReceiptToken, 0, `{}`, 401)
	other.request(t, base+"heartbeat", token, epoch, `{}`, 204)
	req := Request{Target: owner, OperationID: "op", ToolCallID: "tc", ActionID: "ac", DispatchID: "disp", SessionEpoch: epoch, ToolName: "run", Arguments: json.RawMessage(`{"private":true}`), DeadlineMS: time.Now().Add(time.Minute).UnixMilli()}
	if result, err := other.Dispatch(other.ctx, req); err != nil || result.Status != "pending" {
		t.Fatal(result, err)
	}
	raw := string(other.request(t, base+"tasks?poll=1", token, epoch, "", 200))
	if !strings.Contains(raw, `"type":"offer"`) || strings.Contains(raw, "private") {
		t.Fatal(raw)
	}
	replacement, newEpoch := create(other)
	home.request(t, base+"heartbeat", token, epoch, `{}`, 401)
	raw = string(home.request(t, base+"tasks?poll=1", replacement, newEpoch, "", 200))
	if !strings.Contains(raw, `"type":"probe"`) || strings.Contains(raw, "offer") {
		t.Fatal(raw)
	}
	home.request(t, base+"receipt", replacement, newEpoch, `{"dispatchId":"disp","operationId":"op","toolCallId":"tc","result":{"content":"ok","success":true}}`, 200)
	if result, err := home.Probe(home.ctx, req); err != nil || result.Status != "completed" {
		t.Fatal(result, err)
	}
}

func TestDeviceReplicasTerminalRelays(t *testing.T) {
	home, other := pair(t, nil)
	ws, _ := other.device(t)
	raw := home.request(t, "/api/exec/open", home.ticket(t, owner, "write"), 0, `{"deviceId":"laptop"}`, 200)
	var opened struct{ RelayPath, ClientToken string }
	if err := json.Unmarshal(raw, &opened); err != nil {
		t.Fatal(err)
	}
	ctl := other.read(t, ws, "exec_session_open")
	executor := home.dial(t, opened.RelayPath+"?role=device", ctl["deviceToken"].(string))
	caller := other.dial(t, opened.RelayPath+"?role=client", opened.ClientToken)
	if err := executor.Write(home.ctx, websocket.MessageBinary, []byte("hello")); err != nil {
		t.Fatal(err)
	}
	if _, data, err := caller.Read(other.ctx); err != nil || string(data) != "hello" {
		t.Fatal(string(data), err)
	}
	reader := home.dial(t, opened.RelayPath+"?role=reader", home.ticket(t, owner, "read"))
	if frame := home.read(t, reader, "output"); frame["seq"] != float64(1) {
		t.Fatal(frame)
	}
	home.device(t)
	if _, _, err := caller.Read(other.ctx); err == nil || other.ctx.Err() != nil {
		t.Fatal("terminal survived takeover", err)
	}
}

// The gateway of an old connection may never hear that the device connected to
// another one. No call goes there, and the connection ends with its next
// heartbeat.
func TestAReplacementNobodyIsToldOf(t *testing.T) {
	home, other := pair(t, nil)
	old, _ := home.connect(t, "cli", "one")
	testredis.Mute(home.replicas.cfg.DB)
	_, epoch := other.connect(t, "cli", "one")
	home.chosen(t, epoch)
	other.chosen(t, epoch)
	if n := other.Stats().Unheard; n != 1 {
		t.Fatalf("%d gateways were not told", n)
	}
	if err := send(home.ctx, old, envelope{Type: "heartbeat"}); err != nil {
		t.Fatal(err)
	}
	if _, _, err := old.Read(home.ctx); err == nil || home.ctx.Err() != nil {
		t.Fatalf("the old connection goes on: %v", err)
	}
}

// quitting stops a gateway as soon as Redis has run a script for it.
type quitting struct{ stop context.CancelFunc }

func (quitting) DialHook(next redis.DialHook) redis.DialHook { return next }

func (quitting) ProcessPipelineHook(next redis.ProcessPipelineHook) redis.ProcessPipelineHook {
	return next
}

func (q quitting) ProcessHook(next redis.ProcessHook) redis.ProcessHook {
	return func(ctx context.Context, cmd redis.Cmder) error {
		err := next(ctx, cmd)
		if strings.HasPrefix(cmd.Name(), "eval") && err == nil {
			q.stop()
		}
		return err
	}
}

// The place of the old connection is taken by then, whatever happens to the
// gateway that took it.
func TestAReplacementIsToldByAGatewayThatStops(t *testing.T) {
	home, other := pair(t, nil)
	home.connect(t, "cli", "one")
	home.mu.Lock()
	var old *session
	for _, all := range home.online {
		for _, one := range all {
			old = one
		}
	}
	home.mu.Unlock()
	ctx, stop := context.WithCancel(t.Context())
	defer stop()
	next := &session{Info: old.Info, link: old.link, id: rand.Text(), ctx: ctx, socket: old.socket}
	next.SessionEpoch++
	db := other.replicas.cfg.DB
	if err := claimRoute.Load(t.Context(), db).Err(); err != nil {
		t.Fatal(err)
	}
	db.AddHook(quitting{stop})
	_ = other.replicas.take(next)
	if next.ctx.Err() == nil {
		t.Fatal("the gateway did not stop in between")
	}
	if n := other.Stats().Unheard; n != 0 {
		t.Fatalf("%d gateways were not told", n)
	}
	select {
	case <-old.ctx.Done():
	case <-time.After(5 * time.Second):
		t.Fatal("the old connection goes on")
	}
}
