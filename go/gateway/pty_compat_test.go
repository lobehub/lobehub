package gateway

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/golang-jwt/jwt/v5"

	"github.com/lobehub/lobehub/go/agent/device"
	"github.com/lobehub/lobehub/go/agent/testredis"
)

// Devices that connect to this gateway itself, in a deployment without the
// Worker. The host must see the capabilities of the endpoint it targets. The
// authorized directory marker needs the explicit opt-in of the connection.
func TestDirectoryAndTerminalTransports(t *testing.T) {
	secret := func() string { return rand.Text() + rand.Text() }
	key := secret()
	cfg := Config{Mode: "standalone", JWTSecret: key, ServiceToken: secret(), AdminToken: secret()}
	cfg.CheckpointRedisURL, cfg.DeploymentID = testredis.URL(t), rand.Text()
	cfg.HostURL = "http://127.0.0.1:1"
	cfg.ReceiptToken = secret()
	gw := replica(t, cfg)
	endpoint := gw.url
	target := device.Target{UserID: "pty-user", DeviceID: "test-machine"}
	client := device.Client{BaseURL: gw.url, ServiceToken: cfg.ServiceToken}
	proof := func(aud, body string) string {
		now := time.Now().Unix()
		claims := jwt.MapClaims{"iss": ticketIssuer, "aud": ticketIssuer + ":" + aud, "sub": target.UserID, "deviceId": target.DeviceID, "iat": now, "exp": now + 30, "jti": rand.Text()}
		if body != "" {
			s := sha256.Sum256([]byte(body))
			claims["bodyDigest"] = hex.EncodeToString(s[:])
		}
		auth, err := jwt.NewWithClaims(jwt.SigningMethodHS256, claims).SignedString([]byte(key))
		if err != nil {
			t.Fatal(err)
		}
		return auth
	}
	connect := func(capabilities map[string]any) *websocket.Conn {
		ws, _, err := websocket.Dial(t.Context(), endpoint+"/ws?engine=go-v1&deviceId="+target.DeviceID+"&userId="+target.UserID+"&channel=cli", nil)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { ws.CloseNow() })
		write(t, ws, map[string]any{"type": "auth", "tokenType": "jwt", "token": proof("device", ""), "capabilities": capabilities})
		read(t, ws, "auth_success")
		return ws
	}
	lookup := func() string {
		items, err := client.LookupMany(t.Context(), target.UserID, "", []string{target.DeviceID, "offline"})
		if err != nil || len(items) != 2 || !items[0].Online || items[1].Online || items[1].Channel != "" {
			t.Fatal("unbound directory", err)
		}
		return string(device.PublicCapabilities(items[0].Capabilities, items[0].Channel))
	}
	const body = `{"method":"createTerminalSession","params":{"cols":80,"rows":20}}`
	post := func(token string) (int, string) {
		req, err := http.NewRequestWithContext(t.Context(), "POST", strings.Replace(endpoint, "ws", "http", 1)+"/loop/v1/terminal-rpc", bytes.NewBufferString(body))
		if err != nil {
			return 0, ""
		}
		req.Header.Set("Authorization", "Bearer "+token)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			return 0, ""
		}
		defer resp.Body.Close()
		var opened struct{ Data struct{ ID string } }
		if resp.StatusCode == 200 {
			_ = json.NewDecoder(resp.Body).Decode(&opened)
		}
		return resp.StatusCode, opened.Data.ID
	}
	old := connect(map[string]any{"loopPtyV1": "cli", "TERMINALRPC": true, "LOOPMCPV1": true, "loopDirectoryV1": "true", "LOOPDIRECTORYV1": true, "private": "hide"})
	if got := lookup(); got != "{}" {
		t.Fatal("older client advertised capabilities", got)
	}
	grant := func() device.Request {
		info, err := client.Lookup(t.Context(), target)
		if err != nil || !info.Online {
			t.Fatal("lost session", err)
		}
		return device.Request{
			Target: target, SessionEpoch: info.SessionEpoch, CapabilitiesHash: info.CapabilitiesHash,
			OperationID: "op_go_scoped", ActionID: "a", DispatchID: "d", ToolCallID: "t",
			Identifier: "lobe-local-system", ToolName: "readFile",
			Arguments:  json.RawMessage(`{"__loopDirectory":{"root":"/demo","path":"/demo/docs"},"path":"/demo/docs/readme"}`),
			DeadlineMS: time.Now().Add(time.Minute).UnixMilli(),
		}
	}
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	if _, err := client.Dispatch(ctx, grant()); err == nil || ctx.Err() != nil {
		t.Fatal("directory dispatch was not explicitly rejected on older client", err)
	}
	if status, _ := post(proof("terminal-rpc", body)); status != 412 {
		t.Fatal("ungated terminal", status)
	}
	old.CloseNow()
	ws := connect(map[string]any{"loopPtyV1": "desktop", "loopDirectoryV1": true, "terminalRpc": true, "loopMcpV1": true, "private": "hide"})
	if got := lookup(); got != `{"loopDirectoryV1":true,"loopMcpV1":true,"loopPtyV1":"cli"}` {
		t.Fatal("incorrect public projection", got)
	}
	req := grant()
	completed := make(chan device.Result, 1)
	go func() { res, _ := client.Dispatch(t.Context(), req); completed <- res }()
	call := read(t, ws, "tool_call_request")
	args := call["toolCall"].(map[string]any)["arguments"]
	if args != string(req.Arguments) {
		t.Fatal("directory grant changed in transit")
	}
	write(t, ws, map[string]any{"type": "tool_call_response", "requestId": call["requestId"], "result": map[string]any{"success": true, "content": "done"}})
	if got := <-completed; got.Status != "completed" {
		t.Fatal("valid directory invocation failed", got.Status)
	}
	token := proof("terminal-rpc", body)
	result := make(chan bool, 1)
	go func() { code, id := post(token); result <- code == 200 && strings.HasPrefix(id, "pty_") }()
	msg := read(t, ws, "rpc_request")
	if msg["method"] != "createTerminalSession" {
		t.Fatal("unexpected method")
	}
	write(t, ws, map[string]any{"type": "rpc_response", "requestId": msg["requestId"], "result": map[string]any{"success": true, "data": map[string]any{"id": "raw-device-id", "client": "cli", "cwd": "/demo", "shell": "sh", "pid": 42}}})
	if !<-result {
		t.Fatal("missing bound session")
	}
	if code, _ := post(token); code != 409 {
		t.Fatal("replayed terminal creation", code)
	}
}
