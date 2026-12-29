package agentgateway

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

	"github.com/lobehub/lobehub/go/internal/devicegateway"
	"github.com/lobehub/lobehub/go/internal/testutil/testredis"
	"github.com/lobehub/lobehub/go/internal/testutil/testticket"
	"github.com/lobehub/lobehub/go/pkg/verify"
)

// Devices that connect to this gateway itself, in a deployment without the
// Worker. The host must see the capabilities of the endpoint it targets. The
// authorized directory marker needs the explicit opt-in of the connection.
func TestDirectoryAndTerminalTransports(t *testing.T) {
	secret := func() string { return rand.Text() + rand.Text() }
	cfg := Config{Keys: testticket.Keys(), ServiceToken: secret(), AdminToken: secret()}
	cfg.CheckpointRedisURL, cfg.DeploymentID = testredis.URL(t), rand.Text()
	cfg.HostURL = "http://127.0.0.1:1"
	cfg.ReceiptToken = secret()
	gw := replica(t, cfg)
	endpoint := gw.url
	target := devicegateway.Target{UserID: "pty-user", DeviceID: "test-machine"}
	client := devicegateway.Client{BaseURL: gw.url, ServiceToken: cfg.ServiceToken}
	proof := func(kind verify.Expect, body string) string {
		s := sha256.Sum256([]byte(body))
		return testticket.Sign(t, kind, target.UserID, map[string]any{"device_id": target.DeviceID, "body_digest": hex.EncodeToString(s[:])})
	}
	connect := func(capabilities map[string]any) *websocket.Conn {
		ws, _, err := websocket.Dial(t.Context(), endpoint+"/ws?engine=go-v1&deviceId="+target.DeviceID+"&userId="+target.UserID+"&channel=cli", nil)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { ws.CloseNow() })
		write(t, ws, map[string]any{"type": "auth", "tokenType": "jwt", "token": testticket.Device(t, target.UserID, target.DeviceID), "capabilities": capabilities})
		read(t, ws, "auth_success")
		return ws
	}
	lookup := func() string {
		items, err := client.LookupMany(t.Context(), target.UserID, "", []string{target.DeviceID, "offline"})
		if err != nil || len(items) != 2 || !items[0].Online || items[1].Online || items[1].Channel != "" {
			t.Fatal("unbound directory", err)
		}
		return string(devicegateway.PublicCapabilities(items[0].Capabilities, items[0].Channel))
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
	grant := func() devicegateway.Request {
		info, err := client.Lookup(t.Context(), target)
		if err != nil || !info.Online {
			t.Fatal("lost session", err)
		}
		return devicegateway.Request{
			Target: target, SessionEpoch: info.SessionEpoch, CapabilitiesHash: info.CapabilitiesHash,
			OperationID: "op_1798459200000_agt_a_tpc_scoped_go_0123456789abcdef", ActionID: "a", DispatchID: "d", ToolCallID: "t",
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
	if status, _ := post(proof(verify.LoopTerminalRPC, body)); status != 412 {
		t.Fatal("ungated terminal", status)
	}
	old.CloseNow()
	ws := connect(map[string]any{"loopPtyV1": "desktop", "loopDirectoryV1": true, "terminalRpc": true, "loopMcpV1": true, "private": "hide"})
	if got := lookup(); got != `{"loopDirectoryV1":true,"loopMcpV1":true,"loopPtyV1":"cli"}` {
		t.Fatal("incorrect public projection", got)
	}
	req := grant()
	completed := make(chan devicegateway.Result, 1)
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
	token := proof(verify.LoopTerminalRPC, body)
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
