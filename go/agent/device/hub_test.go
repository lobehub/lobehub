package device

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"github.com/golang-jwt/jwt/v5"

	"github.com/lobehub/lobehub/go/agent/testredis"
)

type fixture struct {
	*Hub
	Client
	ctx   context.Context
	close func()
}

var owner = Target{UserID: "alice", DeviceID: "laptop"}

func secret() string { return rand.Text() + rand.Text() }

func setup(t *testing.T, callback http.HandlerFunc) Config {
	if callback == nil {
		callback = func(w http.ResponseWriter, _ *http.Request) { t.Error("unexpected callback"); w.WriteHeader(500) }
	}
	host := httptest.NewServer(callback)
	t.Cleanup(host.Close)
	return Config{CheckpointRedisURL: testredis.URL(t), DeploymentID: rand.Text(), HostURL: host.URL, ServiceToken: secret(), ReceiptToken: secret(), JWTSecret: secret()}
}

func start(t *testing.T, cfg Config) *fixture {
	t.Helper()
	hub, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	hub.Register(mux)
	srv := httptest.NewServer(mux)
	ctx, cancel := context.WithTimeout(t.Context(), 40*time.Second)
	f := &fixture{hub, Client{BaseURL: srv.URL, ServiceToken: cfg.ServiceToken}, ctx, nil}
	f.close = func() {
		if ctx.Err() == nil {
			cancel()
		}
		if hub.ctx.Err() == nil {
			if err := hub.Close(); err != nil {
				t.Error(err)
			}
			srv.Close()
		}
	}
	t.Cleanup(f.close)
	return f
}

func (f *fixture) ticket(t *testing.T, target Target, access string) string {
	t.Helper()
	aud := deviceAudience
	if access != "" {
		aud = terminalAudience
	}
	now := time.Now()
	c := claims{RegisteredClaims: jwt.RegisteredClaims{Issuer: issuer, Audience: jwt.ClaimStrings{aud}, Subject: target.UserID, IssuedAt: jwt.NewNumericDate(now), ExpiresAt: jwt.NewNumericDate(now.Add(time.Minute))}, DeviceID: target.DeviceID, WorkspaceID: target.WorkspaceID, TerminalID: "tem", Access: access}
	token, err := jwt.NewWithClaims(jwt.SigningMethodHS256, c).SignedString([]byte(f.cfg.JWTSecret))
	if err != nil {
		t.Fatal(err)
	}
	return token
}

func (f *fixture) dial(t *testing.T, path, token string) *websocket.Conn {
	t.Helper()
	h := http.Header{}
	if token != "" {
		h.Set("Authorization", "Bearer "+token)
	}
	ws, _, err := websocket.Dial(f.ctx, f.BaseURL+path, &websocket.DialOptions{HTTPHeader: h})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ws.CloseNow() })
	return ws
}

func (f *fixture) read(t *testing.T, ws *websocket.Conn, kind string) map[string]any {
	t.Helper()
	var m map[string]any
	if err := wsjson.Read(f.ctx, ws, &m); err != nil || m["type"] != kind {
		t.Fatalf("%s got %v, %v", kind, m, err)
	}
	return m
}

// device connects as a device does: it tries again when it is turned away, which
// happens while a call is still being written to its previous connection.
func (f *fixture) device(t *testing.T) (*websocket.Conn, Request) {
	t.Helper()
	var ws *websocket.Conn
	var ack map[string]any
	for ; ack == nil; time.Sleep(10 * time.Millisecond) {
		ws = f.dial(t, "/ws?userId=alice&deviceId=laptop&platform=test", "")
		if err := send(f.ctx, ws, envelope{Type: "auth", TokenType: "jwt", Token: f.ticket(t, owner, "")}); err != nil {
			t.Fatal(err)
		}
		if err := wsjson.Read(f.ctx, ws, &ack); err != nil && f.ctx.Err() != nil {
			t.Fatal(err)
		}
	}
	if ack["type"] != "auth_success" {
		t.Fatal(ack)
	}
	epoch := uint64(ack["sessionEpoch"].(float64))
	return ws, Request{Target: owner, OperationID: "op", ActionID: "act", DispatchID: "disp", ToolCallID: "tool", SessionEpoch: epoch, ToolName: "query", Identifier: "local", Arguments: json.RawMessage(`{"n":1}`), DeadlineMS: time.Now().Add(time.Minute).UnixMilli()}
}

func (f *fixture) request(t *testing.T, path, token string, epoch uint64, body string, want int) []byte {
	t.Helper()
	method := "GET"
	if body != "" {
		method = "POST"
	}
	req, err := http.NewRequestWithContext(f.ctx, method, f.BaseURL+path, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("X-Session-Epoch", fmt.Sprint(epoch))
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	out, err := io.ReadAll(res.Body)
	if err != nil || res.StatusCode != want {
		t.Fatalf("%s got HTTP %d, want %d, err %v", path, res.StatusCode, want, err)
	}
	return out
}

func TestTargetAuthorizationAndTakeover(t *testing.T) {
	f := start(t, setup(t, nil))
	for _, token := range []string{"bad", f.ticket(t, owner, "write"), f.ticket(t, Target{"alice", "ws", "laptop"}, "")} {
		ws := f.dial(t, "/ws?deviceId=laptop&userId=alice", "")
		_ = send(f.ctx, ws, envelope{Type: "auth", Token: token, TokenType: "jwt"})
		f.read(t, ws, "auth_failed")
	}
	if _, err := (Client{BaseURL: f.BaseURL, ServiceToken: secret()}).Lookup(f.ctx, owner); err == nil {
		t.Fatal("invalid service token")
	}
	if info, err := f.Lookup(f.ctx, owner); err != nil || info.Online {
		t.Fatal(info, err)
	}
	a, old := f.device(t)
	b, r := f.device(t)
	if r.SessionEpoch <= old.SessionEpoch {
		t.Fatal("generation did not advance")
	}
	if _, _, err := a.Read(f.ctx); websocket.CloseStatus(err) != websocket.StatusNormalClosure {
		t.Fatal(err)
	}
	if _, err := f.Dispatch(f.ctx, old); err == nil {
		t.Fatal("old generation could dispatch")
	}
	if info, err := f.Lookup(f.ctx, owner); err != nil || info.SessionEpoch != r.SessionEpoch {
		t.Fatal(info, err)
	}
	if info, err := f.Lookup(f.ctx, Target{"other", "", "laptop"}); err != nil || info.Online {
		t.Fatal("subject leak")
	}
	_ = send(f.ctx, b, envelope{Type: "heartbeat"})
	f.read(t, b, "heartbeat_ack")
}

// A socket is open before its ticket is read, so only so many may wait for one.
func TestDevicesThatHaveNotShownATicketAreBounded(t *testing.T) {
	f := start(t, setup(t, nil))
	path := "/ws?deviceId=laptop&userId=alice"
	f.handshakes.waiting.Add(maxWaiting - 2)
	silent := []*websocket.Conn{f.dial(t, path, ""), f.dial(t, path, "")}
	ws, res, err := websocket.Dial(f.ctx, f.BaseURL+path, nil)
	if err == nil {
		ws.CloseNow()
		t.Fatal("one more device was let in")
	}
	if res == nil || res.StatusCode != http.StatusServiceUnavailable || res.Header.Get("Retry-After") == "" {
		t.Fatal(res, err)
	}
	for _, ws := range silent {
		ws.CloseNow()
	}
	// A device that is through leaves its place to the next one.
	for range 3 {
		var next *websocket.Conn
		for ; next == nil; time.Sleep(10 * time.Millisecond) {
			next, _, err = websocket.Dial(f.ctx, f.BaseURL+path+"&platform=test", nil)
			if f.ctx.Err() != nil {
				t.Fatal(err)
			}
		}
		t.Cleanup(func() { next.CloseNow() })
		if err := send(f.ctx, next, envelope{Type: "auth", TokenType: "jwt", Token: f.ticket(t, owner, "")}); err != nil {
			t.Fatal(err)
		}
		f.read(t, next, "auth_success")
	}
}

func TestCompletionReceiptIdentity(t *testing.T) {
	for _, raw := range []string{
		`{"Success":true,"Content":"invalid aliases"}`,
		`{"success":true,"content":null}`,
		`{"success":true,"content":"","state":{"completionWatch":"true"}}`,
		`{"success":true,"content":"","executionTimeMs":-1}`,
		`{"success":true,"content":"","executionTimeMs":null}`,
	} {
		if _, ok := validateResult(json.RawMessage(raw)); ok {
			t.Fatalf("unexpectedly accepted %s", raw)
		}
	}
	raw := json.RawMessage(`{"success":false,"content":"x","error":{"code":"bad","items":[1,2]},"state":null}`)
	same := json.RawMessage(`{"error":{"items":[1,2],"code":"bad"},"content":"x","success":false,"executionTimeMs":3}`)
	if !sameReceipt(raw, same) {
		t.Fatal("equivalent error result rejected")
	}
	for _, source := range []string{
		strings.Replace(string(same), "[1,2]", "[2,1]", 1),
		strings.Replace(string(same), "false", "true", 1),
		strings.Replace(string(same), "bad", "other", 1),
	} {
		if sameReceipt(raw, json.RawMessage(source)) {
			t.Fatal("different receipt treated as a retry")
		}
	}
}

func TestAtMostOnceDispatchAndLateEvidence(t *testing.T) {
	var callbacks atomic.Int32
	var cfg Config
	cfg = setup(t, func(w http.ResponseWriter, r *http.Request) {
		var msg struct{ Engine, UserID, DeviceID, OperationID, ToolCallID, DispatchID, ActionID string }
		if !authenticated(r, cfg.ReceiptToken) || r.URL.Path != "/api/agent/device-tool-completion" || json.NewDecoder(r.Body).Decode(&msg) != nil ||
			msg.Engine != "go-v1" || msg.OperationID != "op" || msg.ActionID != "act" || msg.UserID != "alice" || msg.DeviceID != "laptop" || msg.ToolCallID != "tool" || msg.DispatchID != "disp" {
			t.Error("misrouted callback")
		}
		if callbacks.Add(1) == 1 {
			w.WriteHeader(503)
			return
		}
		w.WriteHeader(204)
	})
	f := start(t, cfg)
	ws, r := f.device(t)
	done := make(chan Result, 1)
	go func() { res, _ := f.Dispatch(f.ctx, r); done <- res }()
	frame := f.read(t, ws, "tool_call_request")
	if frame["requestId"] != "disp" || frame["toolCall"].(map[string]any)["apiName"] != "query" {
		t.Fatal(frame)
	}
	_ = send(f.ctx, ws, envelope{Type: "tool_call_response", RequestID: r.DispatchID, Result: json.RawMessage(`{"content":"started","success":true,"state":{"completionWatch":true}}`)})
	if res := <-done; res.Status != "pending" {
		t.Fatal(res)
	}
	if res, err := f.Dispatch(f.ctx, r); err != nil || res.Status != "pending" {
		t.Fatal(res, err)
	}
	edited := r
	edited.Arguments = json.RawMessage(`{"n":2}`)
	if _, err := f.Dispatch(f.ctx, edited); err == nil {
		t.Fatal("changed parameters")
	}
	// Another Worker knows the call, not the session it was sent over.
	open := r
	open.SessionEpoch, open.RouteVersion = 0, 0
	if res, err := f.Probe(f.ctx, open); err != nil || res.Status != "pending" {
		t.Fatal(res, err)
	}
	if _, err := f.Dispatch(f.ctx, open); err == nil {
		t.Fatal("dispatched without a session")
	}
	open.ActionID = "other"
	if _, err := f.Probe(f.ctx, open); err == nil {
		t.Fatal("probe answered for another action")
	}
	edited = r
	edited.DispatchID = "second"
	if _, err := f.Dispatch(f.ctx, edited); err == nil {
		t.Fatal("ambiguous callback allowed")
	}
	if f.Stats().Dispatches != 1 {
		t.Fatal("re-dispatched")
	}
	f.close()

	resumed := start(t, cfg)
	current, newReq := resumed.device(t)
	if newReq.SessionEpoch <= r.SessionEpoch {
		t.Fatal("reused epoch after restart")
	}
	original := json.RawMessage(`{"success":true,"content":"done<&>","executionTimeMs":10,"state":{"parts":[{"a":1,"b":2}]}}`)
	completion := envelope{Type: "tool_call_completion", OperationID: r.OperationID, ToolCallID: r.ToolCallID}
	for _, check := range []struct{ want, raw string }{
		{"retry", string(original)},
		{"delivered", `{"content":"done<&>","success":true,"state":{"parts":[{"b":2,"a":1}]},"executionTimeMs":21}`},
		{"delivered", string(original)},
		{"rejected", `{"content":"done<&>","success":true,"state":{"parts":[{"b":3,"a":1}]}}`},
		{"rejected", `{"content":"changed","success":true}`},
	} {
		completion.Result = json.RawMessage(check.raw)
		if err := send(resumed.ctx, current, completion); err != nil {
			t.Fatal(err)
		}
		if ack := resumed.read(t, current, "tool_call_completion_ack"); ack["status"] != check.want {
			t.Fatal(ack)
		}
	}
	if callbacks.Load() != 2 || resumed.Stats().Receipts != 1 {
		t.Fatal("receipt ACK not bound to host persistence")
	}
	stored, _ := json.Marshal(original)
	if res, err := resumed.Probe(resumed.ctx, r); err != nil || res.Status != "completed" || string(res.Result) != string(stored) {
		t.Fatal(res, err)
	}
	k := resumed.keys(r.Target)
	for _, key := range []string{k.dispatch(r.DispatchID), k.call(r.OperationID, r.ToolCallID)} {
		ttl, err := resumed.db.PTTL(resumed.ctx, key).Result()
		if err != nil || ttl < 23*time.Hour || ttl > 25*time.Hour {
			t.Fatal("invalid evidence TTL", ttl, err)
		}
	}
	if ttl, err := resumed.db.PTTL(resumed.ctx, k.base).Result(); err != nil || ttl < known-time.Minute || ttl > known {
		t.Fatal("invalid lifetime of the session metadata", ttl, err)
	}
}
