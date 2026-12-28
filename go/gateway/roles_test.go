package gateway

import (
	"crypto/rand"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/golang-jwt/jwt/v5"

	"github.com/lobehub/lobehub/go/agent/device"
	"github.com/lobehub/lobehub/go/agent/testpeer"
	"github.com/lobehub/lobehub/go/agent/testredis"
)

// Exercise independent role selection against real edge peers. Both routes
// remain usable while a stale dispatch is rejected at the private ingress.
func TestLocalIndependentGatewayRoles(t *testing.T) {
	testpeer.Fixtures(t)
	secret := func() string { return rand.Text() + rand.Text() }
	key := secret()
	agent := &testpeer.Start(t, testpeer.Options{Role: "agent", TicketSecret: key}).Config
	devicePeer := &testpeer.Start(t, testpeer.Options{Role: "device"}).Config
	target := device.Target{UserID: "owner", DeviceID: "laptop"}
	now := time.Now().Unix()
	ticket, err := jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.MapClaims{
		"iss": ticketIssuer, "aud": ticketIssuer + ":device", "sub": target.UserID, "deviceId": target.DeviceID,
		"iat": now, "exp": now + 240,
	}).SignedString([]byte(key))
	if err != nil {
		t.Fatal(err)
	}
	endpoint := "/ws?engine=go-v1&deviceId=laptop&userId=owner"
	ensureDisabled := func(t *testing.T, url string) {
		t.Helper()
		conn, res, err := websocket.Dial(t.Context(), url, nil)
		if err == nil || conn != nil || res == nil || res.StatusCode != 404 {
			t.Fatal("unexpected local authority")
		}
	}
	cfg := Config{Mode: "hybrid", JWTSecret: key, ServiceToken: secret(), AdminToken: secret(), AgentBridge: agent,
		CheckpointRedisURL: testredis.URL(t), DeploymentID: rand.Text(), HostURL: "http://127.0.0.1:1", ReceiptToken: secret()}
	s := replica(t, cfg)
	ensureDisabled(t, s.url+browserPath)
	client := device.Client{BaseURL: s.url, ServiceToken: cfg.ServiceToken}
	ws, _, err := websocket.Dial(t.Context(), s.url+endpoint, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer ws.CloseNow()
	write(t, ws, map[string]string{"type": "auth", "tokenType": "jwt", "token": ticket})
	read(t, ws, "auth_success")
	info, err := client.Lookup(t.Context(), target)
	if err != nil || !info.Online || info.RouteVersion != 1 || s.stats()["bridges"] != 0 {
		t.Fatal(info, err)
	}
	init := s.init
	init.OperationID = "op_go_remote_only"
	publish(t, s.publisher(t, init), "e", json.RawMessage(`{"operationId":"op_go_remote_only","type":"stream_start","timestamp":1,"stepIndex":0,"data":{}}`))
	if s.stats()["retained"] != 0 || s.stats()["bridge_connections"] != 1 {
		t.Fatal(s.stats())
	}
	observe := "/operations/" + init.OperationID + "/ticket"
	adminRead(t, s, observe, `{"userId":"other","actorId":"dc"}`, http.StatusNotFound)
	auth := adminRead(t, s, observe, `{"userId":"owner","actorId":"dc"}`, http.StatusOK)
	var grant struct{ Token string }
	if json.Unmarshal(auth, &grant) != nil || grant.Token == "" {
		t.Fatal("missing edge grant")
	}
	if _, ok := s.authClaims(grant.Token); ok {
		t.Fatal("observer grant can act as an unrestricted user")
	}
	observer, _, err := websocket.Dial(t.Context(), agent.URL+browserPath+"?token="+grant.Token, nil)
	if err != nil {
		t.Fatal("edge rejected the scoped grant")
	}
	defer observer.CloseNow()
	read(t, observer, "ready")
	write(t, observer, request{Type: "subscribe", OperationID: "op_go_other"})
	read(t, observer, "subscribe_failed")
	write(t, observer, request{Type: "subscribe", OperationID: init.OperationID})
	// The Worker names an event after the time it came.
	if msg := read(t, observer, "agent_event"); msg["id"] == nil || msg["id"] == "" {
		t.Fatal(msg)
	}
	read(t, observer, "resume_complete")

	other := Config{Mode: "hybrid", JWTSecret: key, ServiceToken: secret(), DeviceBridge: devicePeer,
		AllowedOrigins: []string{"https://example.test"}}
	d := replica(t, other)
	ensureDisabled(t, d.url+endpoint)
	page := d.dial(t, "owner")
	p := d.publisher(t, d.init)
	write(t, page, request{Type: "subscribe", OperationID: "op1"})
	receiveKind(t, page, "resume_complete")
	remote := device.Client{BaseURL: d.url, ServiceToken: other.ServiceToken}
	offline, err := remote.Lookup(t.Context(), target)
	if err != nil || offline.Online || offline.RouteVersion != 1 {
		t.Fatal("cross-route device lookup", offline, err)
	}
	before := d.stats()["forwarded"]
	req := device.Request{Target: target, RouteVersion: 2, SessionEpoch: info.SessionEpoch,
		OperationID: "op_go_remote_only", ActionID: "action", ToolCallID: "tool", DispatchID: "dispatch",
		DeadlineMS: time.Now().Add(time.Minute).UnixMilli(), ToolName: "read", Arguments: json.RawMessage(`{}`)}
	if _, err := remote.Dispatch(t.Context(), req); err == nil || before != d.stats()["forwarded"] {
		t.Fatal("wrong revision reached edge")
	}
	publish(t, p, "next", event("stream_chunk", "ok"))
	receiveKind(t, page, "agent_event")
	if s.stats()["devices"] != 1 || d.stats()["devices"] != 0 || d.stats()["retained"] != 1 {
		t.Fatal("role switch affected unrelated authority")
	}
}

func adminRead(t *testing.T, s *testServer, path, body string, code int) []byte {
	t.Helper()
	method := http.MethodGet
	if body != "" {
		method = http.MethodPost
	}
	req, err := http.NewRequestWithContext(t.Context(), method, s.url+"/internal/v1/admin"+path, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer "+s.cfg.AdminToken)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	raw, err := io.ReadAll(res.Body)
	if err != nil || res.StatusCode != code {
		t.Fatal("admin request failed", res.StatusCode, err)
	}
	return raw
}

func TestReplicaAdminSources(t *testing.T) {
	cfg := replicaConfig(t)
	a, b := replica(t, cfg), replica(t, cfg)
	p := a.publisher(t, a.init)
	// An expired row in the discovery index cannot count as a running turn.
	a.cluster.index(t.Context(), "expired")
	check := func(running, retained int) {
		t.Helper()
		var data struct {
			AgentAuthority, DeviceAuthority string
			Running, Retained, Publishers   int
		}
		if json.Unmarshal(adminRead(t, b, "/stats", "", 200), &data) != nil || data.AgentAuthority != "cluster" || data.DeviceAuthority != "disabled" || data.Running != running || data.Retained != retained || data.Publishers != 0 {
			t.Fatal(data)
		}
		raw := string(adminRead(t, b, "/metrics", "", 200))
		if !strings.Contains(raw, fmt.Sprintf("loop_gateway_running{engine=\"go-v1\"} %d\n", running)) || !strings.Contains(raw, fmt.Sprintf("loop_gateway_retained{engine=\"go-v1\"} %d\n", retained)) {
			t.Fatal(raw)
		}
	}
	check(1, 1)
	if err := p.End(t.Context(), "e", json.RawMessage(done)); err != nil {
		t.Fatal(err)
	}
	check(0, 1)
	if err := a.cluster.db.Del(t.Context(), a.cluster.prefix+"view:{"+fingerprint(a.init.OperationID)+"}").Err(); err != nil {
		t.Fatal(err)
	}
	check(0, 0)
}

func TestFullGoDoesNotRequireOutboundService(t *testing.T) {
	// A DO endpoint is never created on the independent path. An authenticated
	// subscriber must see the unchanged canonical terminal pair.
	s := newTestServer(t)
	p := s.publisher(t, s.init)
	if err := p.End(t.Context(), "end", json.RawMessage(done)); err != nil {
		t.Fatal(err)
	}
	page := s.dial(t, "owner")
	write(t, page, request{Type: "subscribe", OperationID: "op1"})
	receiveKind(t, page, "agent_event")
	receiveKind(t, page, "session_complete")
	if s.agentPeer != nil || s.devicePeer != nil || s.stats()["forwarded"] != 0 {
		t.Fatal("unexpected outbound route")
	}
	res := httptest.NewRecorder()
	s.ServeHTTP(res, httptest.NewRequest(http.MethodPost, "/api/exec/open", nil))
	if res.Code != 404 {
		t.Fatal("unconfigured device authority")
	}
}
