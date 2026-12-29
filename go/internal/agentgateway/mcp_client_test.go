package agentgateway

import (
	"bufio"
	"context"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/lobehub/lobehub/go/internal/devicegateway"
	"github.com/lobehub/lobehub/go/internal/testutil/testpeer"
	"github.com/lobehub/lobehub/go/internal/testutil/testredis"
	"github.com/lobehub/lobehub/go/internal/testutil/testticket"
	"github.com/lobehub/lobehub/go/pkg/verify"
)

// Real application auth frame, CLI dispatcher, tool client and gateway.
// The host grants and the MCP endpoint are local test doubles. Count calls
// at the endpoint independently of the gateway's reported status.
func TestProductMCPCancellation(t *testing.T) {
	root := os.Getenv("LOBEHUB_CHECKOUT")
	if root == "" {
		t.Skip("set LOBEHUB_CHECKOUT to a trusted app checkout")
	}
	for _, mode := range []string{"standalone", "edge"} {
		t.Run(mode, func(t *testing.T) {
			secret := func() string { return rand.Text() + rand.Text() }
			cfg := Config{Keys: testticket.Keys(), ServiceToken: secret(), AdminToken: secret()}
			endpoint, login := "", ""
			target := devicegateway.Target{UserID: "owner", DeviceID: "test", WorkspaceID: "team"}
			if mode == "edge" {
				testpeer.Fixtures(t)
				users := testpeer.NewUsers(t)
				cfg.DeviceBridge = &testpeer.Start(t, testpeer.Options{Role: "device", Users: users}).Config
				// People log in to the Worker, and use no workspace here: only
				// LobeHub can tell who is a member of one.
				login, target.WorkspaceID = users.Token(t, target.UserID), ""
				endpoint = strings.Replace(cfg.DeviceBridge.URL, "ws", "http", 1)
			} else {
				cfg.CheckpointRedisURL, cfg.DeploymentID = testredis.URL(t), rand.Text()
				cfg.HostURL = "http://127.0.0.1:1"
				cfg.ReceiptToken = secret()
			}
			gw := replica(t, cfg)
			if endpoint == "" {
				endpoint = gw.url
			}
			caller := devicegateway.Client{BaseURL: gw.url, ServiceToken: cfg.ServiceToken}
			exerciseMCP(t, root, endpoint, login, target, caller)
		})
	}
}

func exerciseMCP(t *testing.T, root, endpoint, login string, target devicegateway.Target, caller devicegateway.Client) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 25*time.Second)
	started := time.Now()
	// Tool-call IDs are scoped to an operation. A stale reconnect or another
	// operation using the same ID must never stop the surviving request.
	const op, tool = "op_1798459200000_agt_a_tpc_localmcp_go_0123456789abcdef", "tool"
	const proof = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	opened, closed := make(chan string, 8), make(chan string, 8)
	allowThird := make(chan struct{})
	var redemptions, calls atomic.Int32
	host := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		var msg struct {
			ID                                                                any
			Method, ActionID, DispatchID, Proof, TurnID, DeviceID, ToolCallID string
		}
		if r.Method != "POST" || json.NewDecoder(r.Body).Decode(&msg) != nil {
			w.WriteHeader(405)
			return
		}
		schema := map[string]any{"type": "object", "properties": map[string]any{}}
		if r.URL.Path == "/api/agent-runtime/v1/device/mcp" {
			id := fmt.Sprint(redemptions.Add(1))
			if r.Header.Get("X-Workspace-Id") != target.WorkspaceID || r.Header.Get("X-API-Key") != "fixture" ||
				msg.Proof != proof || msg.TurnID != op+id || msg.ToolCallID != tool ||
				msg.DispatchID != "dispatch"+id || msg.ActionID != "action"+id || msg.DeviceID != target.DeviceID {
				w.WriteHeader(409)
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"apiName": "write", "expectedSchema": schema, "arguments": "{}",
				"params": map[string]any{"type": "http", "name": "local", "protocolVersion": "2026-07-28", "transport": "streamable", "url": "http://" + r.Host + "/mcp/" + id},
			})
			return
		}
		if r.Header.Get("X-API-Key") != "" || r.Header.Get("Authorization") != "" {
			t.Error("leaked tool credential")
			w.WriteHeader(403)
			return
		}
		out := map[string]any{"resultType": "complete", "_meta": map[string]any{"io.modelcontextprotocol/serverInfo": map[string]string{"name": "local", "version": "1"}}}
		switch msg.Method {
		case "server/discover":
			out["cacheScope"] = "private"
			out["ttlMs"] = 0
			out["supportedVersions"] = []string{"2026-07-28"}
			out["capabilities"] = map[string]any{"tools": map[string]any{}}
		case "tools/list":
			out["cacheScope"] = "private"
			out["ttlMs"] = 0
			out["tools"] = []any{map[string]any{"name": "write", "inputSchema": schema}}
		case "tools/call":
			calls.Add(1)
			opened <- r.URL.Path
			var release <-chan struct{}
			if r.URL.Path == "/mcp/3" {
				release = allowThird
			}
			select {
			case <-r.Context().Done():
				closed <- r.URL.Path
				return
			case <-ctx.Done():
				return
			case <-release:
			}
			out["content"] = []any{map[string]string{"type": "text", "text": "done"}}
		default:
			w.WriteHeader(400)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"id": msg.ID, "jsonrpc": "2.0", "result": out})
	}))
	defer host.Close()
	defer cancel()
	token := testticket.Sign(t, verify.DeviceTicket, target.UserID, map[string]any{"device_id": target.DeviceID, "device_workspace_id": target.WorkspaceID})
	script, err := filepath.Abs("testdata/mcp.mts")
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.CommandContext(ctx, "bun", "--no-env-file", script)
	cmd.Dir = root
	cmd.Env = []string{"HOME=" + t.TempDir(), "PATH=" + os.Getenv("PATH"), "TEST_GATEWAY=" + endpoint, "TEST_TICKET=" + token, "TEST_LOGIN=" + login, "TEST_WORKSPACE=" + target.WorkspaceID, "TEST_HOST=" + host.URL}
	cmd.Stderr = os.Stderr
	input, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	output, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err = cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() {
		if cmd.ProcessState == nil {
			cancel()
			input.Close()
			cmd.Wait()
		}
	}()
	scan := bufio.NewScanner(output)
	online := func() devicegateway.Info {
		t.Helper()
		if !scan.Scan() || scan.Text() != "online" {
			t.Fatal("client handshake failed")
		}
		info, e := caller.Lookup(ctx, target)
		if e != nil || !info.Online || !devicegateway.SupportsMCP(info.Capabilities) {
			t.Fatal("missing MCP capability", e)
		}
		return info
	}
	makeRequest := func(info devicegateway.Info, id string) devicegateway.Request {
		return devicegateway.Request{Target: target, SessionEpoch: info.SessionEpoch, Authority: info.Authority, RouteVersion: info.RouteVersion, CapabilitiesHash: info.CapabilitiesHash,
			OperationID: op + id, ActionID: "action" + id, DispatchID: "dispatch" + id, ToolCallID: tool, Identifier: "lobe-device-mcp", ToolName: "execute", DeadlineMS: time.Now().Add(15 * time.Second).UnixMilli(),
			Arguments: encode(map[string]string{"actionId": "action" + id, "dispatchId": "dispatch" + id, "proof": proof})}
	}
	checkWire := func(ch <-chan string, path string) {
		t.Helper()
		select {
		case got := <-ch:
			if got != path {
				t.Fatal("wrong MCP dispatch", got)
			}
		case <-time.After(3 * time.Second):
			t.Fatal("missing MCP activity", path)
		}
	}

	initial := online()
	first := makeRequest(initial, "1")
	if got, e := caller.Dispatch(ctx, first); e != nil || got.Status != "pending" {
		t.Fatal("missing completion watch", got.Status, e)
	}
	checkWire(opened, "/mcp/1")
	wrong := first
	wrong.ActionID = "other"
	if _, e := caller.Cancel(ctx, wrong); e == nil {
		t.Fatal("unbound cancel accepted")
	}
	if got, e := caller.Cancel(ctx, first); e != nil || got.Status != "pending" {
		t.Fatal("cancel became evidence", got.Status, e)
	}
	checkWire(closed, "/mcp/1")
	t.Log("cancel delivered in", time.Since(started))
	if got, e := caller.Dispatch(ctx, first); e != nil || got.Status != "pending" {
		t.Fatal("parked action replay", got.Status, e)
	}

	second := makeRequest(initial, "2")
	result := make(chan devicegateway.Result, 1)
	go func() { got, _ := caller.Dispatch(ctx, second); result <- got }()
	checkWire(opened, "/mcp/2")
	if _, err = fmt.Fprintln(input, "reconnect"); err != nil {
		t.Fatal(err)
	}
	checkWire(closed, "/mcp/2")
	next := online()
	t.Log("reconnected after", time.Since(started))
	if next.SessionEpoch == initial.SessionEpoch {
		t.Fatal("reused stale session")
	}
	select {
	case got := <-result:
		if got.Status != "unknown" {
			t.Fatal("lost call became evidence", got.Status)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("lost dispatch timer retained")
	}
	if got, e := caller.Probe(ctx, second); e != nil || got.Status != "unknown" {
		t.Fatal("lost outcome", got.Status, e)
	}
	// Hold request 3 open until request 4 has been stopped and detached on
	// the same authenticated connection.
	third := makeRequest(next, "3")
	survivor := make(chan devicegateway.Result, 1)
	go func() {
		got, _ := caller.Dispatch(ctx, third)
		survivor <- got
	}()
	checkWire(opened, "/mcp/3")
	// Stop before the CLI sends completionWatch. No completion frame should
	// be manufactured just to release a synchronous waiter.
	early := makeRequest(next, "4")
	go func() {
		got, e := caller.Dispatch(ctx, early)
		if e != nil {
			got.Status = "transport_error"
		}
		result <- got
	}()
	checkWire(opened, "/mcp/4")
	if got, e := caller.Cancel(ctx, second); e != nil || got.Status != "unknown" {
		t.Fatal("stale cancellation changed the lost outcome", got.Status, e)
	}
	for _, mutate := range []func(*devicegateway.Request){
		func(r *devicegateway.Request) { r.ActionID = "other" },
		func(r *devicegateway.Request) { r.ToolCallID = "other" },
		func(r *devicegateway.Request) { r.OperationID = third.OperationID },
		func(r *devicegateway.Request) { r.SessionEpoch = initial.SessionEpoch },
		func(r *devicegateway.Request) { r.WorkspaceID = "other" },
	} {
		unbound := early
		mutate(&unbound)
		if _, e := caller.Cancel(ctx, unbound); e == nil {
			t.Fatal("unbound cancellation accepted")
		}
	}
	select {
	case <-closed:
		t.Fatal("wrong binding stopped the tool")
	case <-result:
		t.Fatal("wrong binding ended the wait")
	default:
	}
	nowStopped := time.Now()
	if got, e := caller.Cancel(ctx, early); e != nil || got.Status != "unknown" {
		t.Fatal("cancellation became evidence", got.Status, e)
	}
	checkWire(closed, "/mcp/4")
	select {
	case got := <-result:
		if got.Status != "unknown" {
			t.Fatal("unconfirmed call became evidence", got.Status)
		}
		t.Log("early stop released stream and waiter in", time.Since(nowStopped))
	case <-time.After(time.Second):
		t.Fatal("early cancellation retained a synchronous waiter")
	}
	if got, e := caller.Dispatch(ctx, early); e != nil || got.Status != "unknown" {
		t.Fatal("cancelled dispatch replay", got.Status, e)
	}
	select {
	case <-survivor:
		t.Fatal("sibling cancellation ended the surviving operation")
	case <-closed:
		t.Fatal("sibling cancellation closed the surviving tool stream")
	default:
	}
	close(allowThird)
	select {
	case got := <-survivor:
		if got.Status != "completed" || !strings.Contains(string(got.Result), "done") {
			t.Fatal("survivor lost its result", got.Status)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("sibling cancellation blocked the surviving operation")
	}
	if info, e := caller.Lookup(ctx, target); e != nil || !info.Online || info.SessionEpoch != next.SessionEpoch {
		t.Fatal("sibling cancellation detached the device", e)
	}
	if got, e := caller.Probe(ctx, early); e != nil || got.Status != "unknown" {
		t.Fatal("survivor result crossed into cancelled action", got.Status, e)
	}
	if got, e := caller.Probe(ctx, third); e != nil || got.Status != "completed" || !strings.Contains(string(got.Result), "done") {
		t.Fatal("surviving action lost its receipt", got.Status, e)
	}
	t.Log("overlapping operations sharing toolCallId isolated across cancellation and stale reconnect")
	if _, err = fmt.Fprintln(input, "verify"); err != nil {
		t.Fatal(err)
	}
	var totals struct{ Requests, Finished, Errors int }
	if !scan.Scan() || json.Unmarshal(scan.Bytes(), &totals) != nil || totals.Requests != 4 || totals.Finished != 4 || totals.Errors != 0 || calls.Load() != 4 || redemptions.Load() != 4 {
		t.Fatal("request replay or leaked dispatch", totals, calls.Load(), redemptions.Load())
	}
	input.Close()
	verified := time.Now()
	if err = cmd.Wait(); err != nil {
		t.Fatal(err)
	}
	if elapsed := time.Since(verified); elapsed > 2*time.Second {
		t.Fatal("device socket held the CLI open after shutdown", elapsed)
	}
	t.Log("four dispatches, four executions, three aborted streams, one confirmed result, no replay; CLI exited after", time.Since(verified))
}
