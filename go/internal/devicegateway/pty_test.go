package devicegateway

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"github.com/coder/websocket"

	"github.com/lobehub/lobehub/go/internal/testutil/testticket"
	"github.com/lobehub/lobehub/go/pkg/verify"
)

func (f *fixture) ptyTicket(t *testing.T, target Target, subject, revision, body string) string {
	t.Helper()
	return requestTicket(t, verify.LoopTerminalRPC, target, subject, revision, body)
}

// requestTicket is for one request with this body.
func requestTicket(t *testing.T, kind verify.Expect, target Target, subject, revision, body string) string {
	t.Helper()
	claims := map[string]any{"device_id": target.DeviceID, "device_workspace_id": target.WorkspaceID, "body_digest": digest([]byte(body))}
	if revision != "" {
		claims["device_owner_id"], claims["device_grant_revision"] = target.UserID, revision
	}
	return testticket.Sign(t, kind, subject, claims)
}

func TestInteractivePTY(t *testing.T) {
	const startBody = `{"method":"createTerminalSession","params":{"cols":80,"rows":24,"cwd":"/demo"}}`
	for _, mode := range []string{"personal", "shared", "replicas"} {
		t.Run(mode, func(t *testing.T) {
			var caller, edge *fixture
			target := owner
			subject, revision := owner.UserID, ""
			if mode == "replicas" {
				caller, edge = pair(t, nil)
			} else {
				cfg := setup(t, nil)
				if mode == "shared" {
					target.WorkspaceID = "ws"
					subject, revision = "actor", strings.Repeat("f", 64)
					cfg.GrantToken = secret()
				}
				edge = start(t, cfg)
				caller = edge
			}
			ticket := func(body string) string { return caller.ptyTicket(t, target, subject, revision, body) }
			addr := "/ws?deviceId=laptop&userId=alice"
			if mode == "shared" {
				addr = "/ws?deviceId=laptop&workspaceId=ws"
			}
			ws := edge.dial(t, addr+"&channel=cli", "")
			if err := send(edge.ctx, ws, envelope{Type: "auth", TokenType: "jwt", Token: edge.ticket(t, target, ""), Capabilities: json.RawMessage(`{"terminalRpc":true,"loopDirectoryV1":true}`)}); err != nil {
				t.Fatal(err)
			}
			edge.read(t, ws, "auth_success")
			info, err := caller.Lookup(caller.ctx, target)
			if err != nil || info.Channel != "cli" || string(PublicCapabilities(info.Capabilities, info.Channel)) != `{"loopDirectoryV1":true,"loopPtyV1":"cli"}` {
				t.Fatal("missing PTY capability", err)
			}
			caller.request(t, ptyPath, caller.ticket(t, target, "write"), 0, startBody, 401)
			begin := ticket(startBody)
			caller.request(t, ptyPath, begin, 0, startBody+" ", 403)
			bad := `{"method":"listFiles","params":{}}`
			caller.request(t, ptyPath, ticket(bad), 0, bad, 400)
			call := func(token, method, body, reply string) []byte {
				t.Helper()
				done := make(chan []byte, 1)
				go func() { done <- caller.request(t, ptyPath, token, 0, body, 200) }()
				cmd := edge.read(t, ws, "rpc_request")
				if cmd["method"] != method || cmd["timeout"] != float64(15000) {
					t.Fatal("invalid device RPC")
				}
				params := cmd["params"].(map[string]any)
				if method == ptyCreate {
					if params["cwd"] != "/demo" {
						t.Fatal("lost cwd")
					}
				} else if params["id"] != "device-id" {
					t.Fatal("device ID leaked or not mapped")
				}
				if method == ptyWrite {
					if params["data"] != "aGk=" {
						t.Fatal("bad input")
					}
					caller.request(t, ptyPath, ticket(body), 0, body, 409)
				}
				if err := send(edge.ctx, ws, envelope{Type: "rpc_response", RequestID: cmd["requestId"].(string), Result: json.RawMessage(reply)}); err != nil {
					t.Fatal(err)
				}
				select {
				case out := <-done:
					return out
				case <-caller.ctx.Done():
					t.Fatal("RPC lost")
					return nil
				}
			}
			opened := call(begin, ptyCreate, startBody, `{"success":true,"data":{"id":"device-id","pid":12,"cwd":"/demo","client":"cli","shell":"shell"}}`)
			var result struct{ Data struct{ ID, Client string } }
			if json.Unmarshal(opened, &result) != nil || !strings.HasPrefix(result.Data.ID, "pty_") || result.Data.Client != "cli" || strings.Contains(string(opened), "device-id") {
				t.Fatal("raw session exposed")
			}
			edge.request(t, ptyPath, begin, 0, startBody, 409)
			id := result.Data.ID
			write := fmt.Sprintf(`{"method":"writeTerminal","params":{"id":%q,"data":"aGk="},"client":"cli"}`, id)
			wrongClient := strings.Replace(write, `:"cli"`, `:"desktop"`, 1)
			caller.request(t, ptyPath, ticket(wrongClient), 0, wrongClient, 403)
			if mode == "shared" {
				caller.request(t, ptyPath, caller.ptyTicket(t, target, subject, strings.ToUpper(revision), write), 0, write, 401)
				caller.request(t, ptyPath, caller.ptyTicket(t, target, "other", revision, write), 0, write, 403)
				caller.request(t, ptyPath, caller.ptyTicket(t, target, subject, strings.Repeat("e", 64), write), 0, write, 403)
				caller.request(t, ptyPath, caller.ptyTicket(t, target, target.UserID, "", write), 0, write, 403)
			}
			typing := ticket(write)
			call(typing, ptyWrite, write, `{"success":true}`)
			edge.request(t, ptyPath, typing, 0, write, 409)
			resize := fmt.Sprintf(`{"method":"resizeTerminal","params":{"id":%q,"cols":99,"rows":42}}`, id)
			call(ticket(resize), ptyResize, resize, `{"success":true}`)
			read := fmt.Sprintf(`{"method":"readTerminal","params":{"id":%q,"cursor":0}}`, id)
			if got := call(ticket(read), ptyRead, read, `{"success":true,"data":{"chunk":"aGk=","nextCursor":2,"exited":false}}`); !strings.Contains(string(got), "aGk=") {
				t.Fatal("lost output")
			}
			closeBody := fmt.Sprintf(`{"method":"closeTerminal","params":{"id":%q}}`, id)
			call(ticket(closeBody), ptyClose, closeBody, `{"success":true,"data":{"closed":true}}`)
			caller.request(t, ptyPath, ticket(write), 0, write, 403)
		})
	}
}

// A terminal belongs to the program that opened it, whatever connects afterwards.
func TestATerminalStaysWithItsProgram(t *testing.T) {
	for _, mode := range []string{"one gateway", "replicas"} {
		t.Run(mode, func(t *testing.T) {
			first := start(t, setup(t, nil))
			second := first
			if mode == "replicas" {
				first, second = pair(t, nil)
			}
			connect := func(f *fixture, channel string) (*websocket.Conn, uint64) {
				t.Helper()
				ws := f.dial(t, "/ws?deviceId=laptop&userId=alice&connectionId=of-"+channel+"&channel="+channel, "")
				if err := send(f.ctx, ws, envelope{Type: "auth", TokenType: "jwt", Token: f.ticket(t, owner, ""), Capabilities: json.RawMessage(`{"terminalRpc":true}`)}); err != nil {
					t.Fatal(err)
				}
				return ws, uint64(f.read(t, ws, "auth_success")["sessionEpoch"].(float64))
			}
			call := func(f, holder *fixture, ws *websocket.Conn, body, reply string) string {
				t.Helper()
				done := make(chan []byte, 1)
				go func() {
					defer close(done)
					done <- f.request(t, ptyPath, f.ptyTicket(t, owner, owner.UserID, "", body), 0, body, 200)
				}()
				id := holder.read(t, ws, "rpc_request")["requestId"].(string)
				if err := send(holder.ctx, ws, envelope{Type: "rpc_response", RequestID: id, Result: json.RawMessage(reply)}); err != nil {
					t.Fatal(err)
				}
				return string(<-done)
			}
			const create = `{"method":"createTerminalSession","params":{"cols":80,"rows":24}}`
			open := func(holder *fixture, ws *websocket.Conn) string {
				t.Helper()
				var opened struct{ Data struct{ ID string } }
				if err := json.Unmarshal([]byte(call(first, holder, ws, create, `{"success":true,"data":{"id":"shell","pid":1,"cwd":"/","shell":"sh"}}`)), &opened); err != nil {
					t.Fatal(err)
				}
				return opened.Data.ID
			}
			desktop, epoch := connect(second, "desktop")
			terminal := open(second, desktop)
			cli, _ := connect(first, "cli")
			other := open(first, cli)
			for _, f := range []*fixture{first, second} {
				call(f, second, desktop, fmt.Sprintf(`{"method":"writeTerminal","params":{"id":%q,"data":"aGk="},"client":"desktop"}`, terminal), `{"success":true}`)
				call(f, second, desktop, fmt.Sprintf(`{"method":"resizeTerminal","params":{"id":%q,"cols":9,"rows":9}}`, terminal), `{"success":true}`)
				call(f, first, cli, fmt.Sprintf(`{"method":"resizeTerminal","params":{"id":%q,"cols":9,"rows":9}}`, other), `{"success":true}`)
			}
			// The other program cannot use it after its own one left.
			desktop.CloseNow()
			within(t, func() bool {
				if first.replicas != nil {
					route, err := first.replicas.resolve(first.ctx, owner, epoch)
					return err == nil && route.Epoch != epoch
				}
				first.mu.Lock()
				defer first.mu.Unlock()
				return first.online.at(owner, epoch) == nil
			})
			body := fmt.Sprintf(`{"method":"closeTerminal","params":{"id":%q}}`, terminal)
			first.request(t, ptyPath, first.ptyTicket(t, owner, owner.UserID, "", body), 0, body, 403)
		})
	}
}

func TestPTYReplayAfterRestart(t *testing.T) {
	cfg := setup(t, nil)
	const body = `{"method":"createTerminalSession","params":{"rows":24,"cols":80}}`
	f := start(t, cfg)
	token := f.ptyTicket(t, owner, owner.UserID, "", body)
	f.device(t)
	f.request(t, ptyPath, token, 0, body, 412)
	const path = "/ws?deviceId=laptop&userId=alice&channel=desktop"
	ws := f.dial(t, path, "")
	if err := send(f.ctx, ws, envelope{Type: "auth", TokenType: "jwt", Token: f.ticket(t, owner, ""), Capabilities: json.RawMessage(`{"terminalRpc":true}`)}); err != nil {
		t.Fatal(err)
	}
	f.read(t, ws, "auth_success")
	done := make(chan struct{})
	go func() { f.request(t, ptyPath, token, 0, body, 412); close(done) }()
	f.read(t, ws, "rpc_request")
	ws.CloseNow()
	select {
	case <-done:
	case <-f.ctx.Done():
		t.Fatal("no close")
	}
	f.close()
	again := start(t, cfg)
	ready := again.dial(t, path, "")
	if err := send(again.ctx, ready, envelope{Type: "auth", TokenType: "jwt", Token: again.ticket(t, owner, ""), Capabilities: json.RawMessage(`{"terminalRpc":true}`)}); err != nil {
		t.Fatal(err)
	}
	again.read(t, ready, "auth_success")
	again.request(t, ptyPath, token, 0, body, 409)
}

func TestPTYRejectsReplyAfterRouteLoss(t *testing.T) {
	home, edge := pair(t, nil)
	const body = `{"method":"createTerminalSession","params":{"rows":24,"cols":80}}`
	token := home.ptyTicket(t, owner, owner.UserID, "", body)
	ws := edge.dial(t, "/ws?deviceId=laptop&userId=alice&channel=cli-dev", "")
	if err := send(edge.ctx, ws, envelope{Type: "auth", TokenType: "jwt", Token: edge.ticket(t, owner, ""), Capabilities: json.RawMessage(`{"terminalRpc":true}`)}); err != nil {
		t.Fatal(err)
	}
	edge.read(t, ws, "auth_success")
	done := make(chan struct{})
	go func() {
		defer close(done)
		home.request(t, ptyPath, token, 0, body, 412)
	}()
	request := edge.read(t, ws, "rpc_request")
	// Simulate a lost or expired route before a delayed successful response.
	// The socket remains open, so local connection state alone is insufficient.
	if err := edge.replicas.cfg.DB.Del(edge.ctx, edge.replicas.routeKey(owner)).Err(); err != nil {
		t.Fatal(err)
	}
	if err := send(edge.ctx, ws, envelope{Type: "rpc_response", RequestID: request["requestId"].(string), Result: json.RawMessage(`{"success":true,"data":{"id":"private","client":"cli"}}`)}); err != nil {
		t.Fatal(err)
	}
	<-done
	home.request(t, ptyPath, home.ptyTicket(t, owner, owner.UserID, "", body), 0, body, 412)
}

func TestPTYParams(t *testing.T) {
	sessions := ptySessions{open: map[string]*ptyBinding{}}
	q := ptyCall{method: ptyCreate}
	claimed := json.RawMessage(`{"success":true,"data":{"id":"test","client":"desktop"}}`)
	if _, ok := sessions.finish(q, claims{}, &session{Info: Info{Channel: "cli"}}, claimed); ok || len(sessions.open) != 0 {
		t.Fatal("accepted a different PTY client")
	}
	if _, ok := sessions.finish(q, claims{}, &session{Info: Info{Channel: "desktop-dev"}}, claimed); !ok {
		t.Fatal("rejected matching PTY client")
	}
	if string(PublicCapabilities(json.RawMessage(`{"loopPtyV1":"cli"}`), "foreign")) != "{}" {
		t.Fatal("untrusted PTY capability")
	}
	for _, body := range []string{
		`{"method":"writeTerminal","params":{"id":"pty_x","data":"!"}}`,
		`{"method":"writeTerminal","params":{"id":"pty_x","data":"aGk=","extra":"x"}}`,
		`{"method":"createTerminalSession","params":{"cols":1,"rows":1001}}`,
		`{"method":"createTerminalSession","params":{"cols":2,"rows":2,"env":{}}}`,
		`{"method":"readTerminal","params":{"id":"pty_x","cursor":-1}}`,
		`{"method":"readTerminal","params":{"id":"pty_x","cursor":2},"userId":"other"}`,
		`{"method":"closeTerminal","params":{"id":"device-id"}}`,
		`{"method":"runCommand","params":{}}`,
	} {
		if _, ok := parsePTY([]byte(body)); ok {
			t.Fatal("accepted invalid RPC")
		}
	}
}
