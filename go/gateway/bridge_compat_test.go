package gateway

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/golang-jwt/jwt/v5"

	"github.com/lobehub/lobehub/go/agent/device"
	"github.com/lobehub/lobehub/go/agent/testpeer"
)

// Everything here runs against the real Workers, see testpeer. A device logs in
// the way released clients do, and serves both engines on that connection.
func TestLocalGatewayPeers(t *testing.T) {
	testpeer.Fixtures(t)
	users, now, ticketSecret := testpeer.NewUsers(t), time.Now(), rand.Text()+rand.Text()
	agent := testpeer.Start(t, testpeer.Options{Role: "agent", Users: users, TicketSecret: ticketSecret})
	dev := testpeer.Start(t, testpeer.Options{Role: "device", Users: users})
	cfg := Config{ServiceToken: rand.Text() + rand.Text(), AdminToken: rand.Text() + rand.Text(), JWTSecret: ticketSecret, AgentBridge: &agent.Config, DeviceBridge: &dev.Config}
	gw, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewServer(gw)
	defer ts.Close()
	defer gw.Close()
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	dial := func(addr string) *websocket.Conn {
		ws, _, err := websocket.Dial(ctx, addr, nil)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { ws.CloseNow() })
		return ws
	}
	sign := func(scope, operationID, subject string) string {
		t.Helper()
		auth := jwt.MapClaims{"aud": ticketAudience, "iss": ticketIssuer, "sub": subject, "iat": now.Unix(), "exp": now.Add(5 * time.Minute).Unix()}
		if scope != "" {
			auth["scope"] = scope
			auth["operationId"] = operationID
		}
		raw, err := jwt.NewWithClaims(jwt.SigningMethodHS256, auth).SignedString([]byte(ticketSecret))
		if err != nil {
			t.Fatal(err)
		}
		return raw
	}
	browser := dial(agent.URL + "/v2/ws?clientId=test&token=" + sign("", "", "alice"))
	read(t, browser, "ready")
	executor := dial(dev.URL + "/ws?deviceId=laptop&userId=alice&platform=test")
	write(t, executor, map[string]string{"type": "auth", "token": users.Token(t, "alice"), "tokenType": "jwt"})
	read(t, executor, "auth_success")
	if gw.stats()["bridges"] != 0 {
		t.Fatal("online users opened a bridge")
	}
	write(t, executor, map[string]string{"type": "heartbeat"})
	read(t, executor, "heartbeat_ack")
	client := device.Client{BaseURL: ts.URL, ServiceToken: cfg.ServiceToken}
	target := device.Target{UserID: "alice", DeviceID: "laptop"}

	init := Init{OperationID: "op_go_peer", StreamID: "s1", Epoch: 1, UserID: "alice", AgentID: "agent", TopicID: "topic", RouteVersion: 1}
	p, err := Open(ctx, ts.URL, cfg.ServiceToken, "", init)
	if err != nil {
		t.Fatal(err)
	}
	defer p.Close()
	payload := func(typ string) json.RawMessage {
		return encode(map[string]any{"operationId": init.OperationID, "type": typ, "timestamp": 42, "stepIndex": 0, "data": map[string]string{"content": "ok", "reason": "done"}})
	}
	publish(t, p, "delta", payload("stream_chunk"))
	publish(t, p, "delta", payload("stream_chunk"))
	publish(t, p, "history", json.RawMessage(`{"operationId":"op_go_peer","type":"loop_view","data":{"scope":"workspace","turn":"op_go_peer","generation":1,"epoch":1,"viewSeq":1,"eventId":"history","baseRev":2,"entity":"private","entityVersion":1,"kind":"history.committed","payload":{"historyRev":3,"args":"private"}}}`))
	member := dial(agent.URL + "/v2/ws?clientId=member&token=" + sign("workspace", init.OperationID, "reader"))
	read(t, member, "ready")
	write(t, member, request{Type: "subscribe", OperationID: init.OperationID})
	projected := string(encode(read(t, member, "agent_event")))
	if strings.Contains(projected, "private") || !strings.Contains(projected, "historyRev") {
		t.Fatalf("invalid workspace projection: %s", projected)
	}
	if err = p.End(ctx, "terminal", payload("agent_runtime_end")); err != nil {
		t.Fatal(err)
	}
	write(t, browser, request{Type: "subscribe", OperationID: init.OperationID})
	var events int
	for {
		_, data, err := browser.Read(ctx)
		if err != nil {
			t.Fatal(err)
		}
		var msg struct{ Type, OperationID string }
		if json.Unmarshal(data, &msg) != nil {
			t.Fatal("invalid browser payload")
		}
		if msg.OperationID != init.OperationID {
			continue
		}
		if msg.Type == "agent_event" {
			events++
		}
		if msg.Type == "session_complete" {
			break
		}
	}
	if events != 2 {
		t.Fatalf("unexpected agent events %d", events)
	}
	info, err := client.Lookup(ctx, target)
	if err != nil || !info.Online {
		t.Fatal(info, err)
	}
	r := device.Request{Target: target, SessionEpoch: info.SessionEpoch, CapabilitiesHash: info.CapabilitiesHash, ActionID: "a", DispatchID: "d", OperationID: init.OperationID, ToolCallID: "t", ToolName: "query", Identifier: "local", Arguments: json.RawMessage(`{}`), DeadlineMS: time.Now().Add(time.Minute).UnixMilli()}
	result := make(chan device.Result, 1)
	go func() { res, _ := client.Dispatch(ctx, r); result <- res }()
	call := read(t, executor, "tool_call_request")
	write(t, executor, map[string]any{"type": "tool_call_response", "requestId": call["requestId"], "result": map[string]any{"success": true, "content": "done"}})
	if got := <-result; got.Status != "completed" {
		t.Fatal(got)
	}
	if got, e := client.Dispatch(ctx, r); e != nil || got.Status != "completed" {
		t.Fatal(got, e)
	}
	deadline := time.Now().Add(3 * time.Second)
	for gw.stats()["bridges"] > 0 || gw.stats()["bridge_idle_closes"] < 2 {
		if time.Now().After(deadline) {
			t.Fatal("idle bridge not reclaimed")
		}
		time.Sleep(25 * time.Millisecond)
	}
	stats := gw.stats()
	metrics := string(adminRead(t, &testServer{Server: gw, url: ts.URL}, "/metrics", "", 200))
	for _, role := range []string{"agent", "device"} {
		prefix := "bridge_" + role + "_"
		if stats[prefix+"handshakes"] == 0 || stats[prefix+"idle_closes"] == 0 || stats[prefix+"sent_frames"] == 0 ||
			stats[prefix+"acknowledged"] != stats[prefix+"sent_frames"] || stats[prefix+"received_bytes"] == 0 ||
			stats[prefix+"window_capacity_bytes"] != 0 || stats[prefix+"idle_milliseconds"] == 0 {
			t.Fatal("invalid per-role budget", stats)
		}
		if !strings.Contains(metrics, `loop_gateway_peer_sent_frames_total{engine="go-v1",role="`+role+`"} `) || strings.Contains(metrics, init.OperationID) {
			t.Fatal("invalid metric dimensions")
		}
	}
	if got, e := client.Probe(ctx, r); e != nil || got.Status != "completed" {
		t.Fatal(got, e)
	}
	// WebSocket.Close waits for the reciprocal close frame. Force-closing
	// the TCP socket or terminating the application would mask a stuck peer.
	peers := map[string]*websocket.Conn{"owner": browser, "workspace": member}
	for _, side := range []*testpeer.Peer{agent, dev} {
		resource := init.OperationID
		if side.Role == "device" {
			resource = "user:alice"
		}
		path := "/internal/loop/v1/ws?protocol=1&routeVersion=1&scope=alice&target=" + resource
		ws, _, e := websocket.Dial(ctx, side.URL+path, &websocket.DialOptions{HTTPHeader: http.Header{"Authorization": {"Bearer " + side.Token}}})
		if e != nil {
			t.Fatal(e)
		}
		t.Cleanup(func() { ws.CloseNow() })
		read(t, ws, "hello")
		peers[side.Role+"-bridge"] = ws
	}
	done := make(chan struct{}, len(peers))
	closePeer := func(name string, ws *websocket.Conn) {
		started := time.Now()
		err := ws.Close(websocket.StatusNormalClosure, "done")
		elapsed := time.Since(started)
		if err != nil || elapsed > time.Second*2 {
			t.Errorf("%s close handshake: %v after %s", name, err, elapsed)
		} else {
			t.Logf("%s closed in %s", name, elapsed)
		}
	}
	for name, conn := range peers {
		go func() { closePeer(name, conn); done <- struct{}{} }()
	}
	for range peers {
		<-done
	}
}
