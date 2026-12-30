package agentgateway

import (
	"crypto/rand"
	"encoding/json"
	"errors"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/lobehub/lobehub/go/internal/bridge"
	"github.com/lobehub/lobehub/go/internal/devicegateway"
	"github.com/lobehub/lobehub/go/internal/testutil/testpeer"
	"github.com/lobehub/lobehub/go/internal/testutil/testticket"
)

// Use the same local object storage across three independent peer starts. The
// Workers of the cutover are copies with the next route version in their code.
// No bridge, Go in-memory state or previous device session survives a restart.
func TestLocalGatewayPeerRolloutAndRollback(t *testing.T) {
	testpeer.Fixtures(t)
	secret := func() string { return rand.Text() + rand.Text() }
	agentState, deviceState := t.TempDir(), t.TempDir()
	users := testpeer.NewUsers(t)
	target := devicegateway.Target{DeviceID: "laptop", UserID: "owner"}
	origin := Init{AgentAuthority: "edge", OperationID: "op_1798459200000_agt_a_tpc_rollover_go_0123456789abcdef", StreamID: "stream", UserID: target.UserID, TopicID: "topic", AgentID: "agent", RouteVersion: 1, Epoch: 1}
	data := func(operation, typ string) json.RawMessage {
		return encode(map[string]any{"type": typ, "operationId": operation, "timestamp": 1, "stepIndex": 0, "data": map[string]string{"content": "delta", "reason": "done"}})
	}
	var req devicegateway.Request
	for step, revision := range []uint64{1, 2, 1} {
		if !t.Run([]string{"before", "cutover", "rollback"}[step], func(t *testing.T) {
			agent := testpeer.Start(t, testpeer.Options{Role: "agent", Dir: agentState, Version: revision})
			dev := testpeer.Start(t, testpeer.Options{Role: "device", Users: users, Dir: deviceState, Version: revision})
			if step < 2 {
				refuseAnotherVersion(t, agent.Config, dev.Config, origin, target)
			}
			s := replica(t, Config{ServiceToken: secret(), Keys: testticket.Keys(), AgentBridge: &agent.Config, DeviceBridge: &dev.Config})
			client := devicegateway.Client{BaseURL: s.url, ServiceToken: s.cfg.ServiceToken}
			route := s.routeDescriptor()
			if route.AgentRouteVersion != revision || route.DeviceRouteVersion != revision {
				t.Fatal("incorrect revision", route)
			}
			info, err := client.Lookup(t.Context(), target)
			if err != nil || info.Online || info.Authority != "edge" || info.RouteVersion != revision {
				t.Fatal("stale device survived a restart", info, err)
			}
			if step > 0 {
				want := []string{"", "pending", "completed"}[step]
				if got, err := client.Probe(t.Context(), req); err != nil || got.Status != want {
					t.Fatal("lost an earlier receipt", got.Status, err)
				}
			}
			if step == 2 {
				// A repeated request has the original event ID, never a second ordinal.
				pub := s.publisher(t, origin)
				publish(t, pub, "first", data(origin.OperationID, "stream_chunk"))
				if err := pub.End(t.Context(), "last", data(origin.OperationID, "agent_runtime_end")); err != nil {
					t.Fatal(err)
				}
				token := testticket.Browser(t, target.UserID)
				page, _, err := websocket.Dial(t.Context(), agent.URL+browserPath+"?clientId=returning&token="+token, nil)
				if err != nil {
					t.Fatal(err)
				}
				defer page.CloseNow()
				read(t, page, "ready")
				write(t, page, request{Type: "subscribe", OperationID: origin.OperationID})
				for _, kind := range []string{"stream_chunk", "agent_runtime_end"} {
					if out := receiveKind(t, page, "agent_event"); out["event"].(map[string]any)["type"] != kind {
						t.Fatal("duplicate or lost event", out)
					}
				}
				receiveKind(t, page, "session_complete")
				return
			}
			socket, _, err := websocket.Dial(t.Context(), dev.URL+"/ws?deviceId=laptop&userId=owner", nil)
			if err != nil {
				t.Fatal(err)
			}
			defer socket.CloseNow()
			write(t, socket, map[string]string{"type": "auth", "tokenType": "jwt", "token": users.Token(t, target.UserID)})
			read(t, socket, "auth_success")
			info, err = client.Lookup(t.Context(), target)
			if err != nil || !info.Online || info.SessionEpoch <= req.SessionEpoch {
				t.Fatal("device epoch did not advance", info, err)
			}
			if step == 0 {
				pub := s.publisher(t, origin)
				publish(t, pub, "first", data(origin.OperationID, "stream_chunk"))
				req = devicegateway.Request{Target: target, Authority: "edge", RouteVersion: 1, SessionEpoch: info.SessionEpoch, ActionID: "action", DispatchID: "dispatch", OperationID: origin.OperationID, ToolCallID: "call", ToolName: "runCommand", Identifier: "lobe-local-system", Arguments: json.RawMessage(`{}`), DeadlineMS: time.Now().Add(3 * time.Minute).UnixMilli()}
				sent := make(chan devicegateway.Result, 1)
				go func() { got, _ := client.Dispatch(t.Context(), req); sent <- got }()
				call := read(t, socket, "tool_call_request")
				write(t, socket, map[string]any{"type": "tool_call_response", "requestId": call["requestId"], "result": map[string]any{"success": true, "content": "", "state": map[string]bool{"completionWatch": true}}})
				if got := <-sent; got.Status != "pending" {
					t.Fatal(got.Status)
				}
				return
			}
			wrong := origin
			wrong.RouteVersion = revision
			if pub, err := Open(t.Context(), s.url, s.cfg.ServiceToken, "", nil, wrong); err == nil {
				_ = pub.Close()
				t.Fatal("second authority claimed a live operation")
			}
			wrong.OperationID = "op_1798459200000_agt_a_tpc_other_revision_go_0123456789abcdef"
			publish(t, s.publisher(t, wrong), "another", data(wrong.OperationID, "stream_chunk"))
			if _, err := client.Dispatch(t.Context(), req); err == nil {
				t.Fatal("old dispatch crossed a route")
			}
			duplicate := req
			duplicate.RouteVersion = revision
			duplicate.SessionEpoch = info.SessionEpoch
			// The new connection does not get the call. The next frame that the
			// device reads below is the acknowledgement.
			if got, err := client.Dispatch(t.Context(), duplicate); err != nil || got.Status != "pending" {
				t.Fatal("earlier dispatch was rebound", got.Status, err)
			}
			write(t, socket, map[string]any{"type": "tool_call_completion", "operationId": req.OperationID, "toolCallId": req.ToolCallID, "result": map[string]any{"success": true, "content": "done"}})
			// The configured callback is deliberately unreachable. The device must
			// retry that receipt, never its write, and a probe must see the result.
			if ack := read(t, socket, "tool_call_completion_ack"); ack["status"] != "retry" {
				t.Fatal("unexpected ACK", ack["status"])
			}
			if got, err := client.Probe(t.Context(), req); err != nil || got.Status != "completed" {
				t.Fatal("missing completion after failed callback", got.Status, err)
			}
		}) {
			break
		}
	}
}

// Both peers are up, and turn away a gateway with another version. The gateway
// says so instead of taking over.
func refuseAnotherVersion(t *testing.T, agent, dev bridge.Config, origin Init, target devicegateway.Target) {
	t.Helper()
	agent.Version++
	dev.Version++
	s := replica(t, Config{ServiceToken: rand.Text() + rand.Text(), Keys: testticket.Keys(), AgentBridge: &agent, DeviceBridge: &dev})
	origin.OperationID, origin.RouteVersion = "op_1798459200000_agt_a_tpc_mismatch_go_0123456789abcdef", agent.Version
	if pub, err := Open(t.Context(), s.url, s.cfg.ServiceToken, "", nil, origin); err == nil {
		_ = pub.Close()
		t.Fatal("published to a peer with another version")
	}
	if _, err := (devicegateway.Client{BaseURL: s.url, ServiceToken: s.cfg.ServiceToken}).Lookup(t.Context(), target); err == nil {
		t.Fatal("looked a device up at a peer with another version")
	}
	for to, pool := range map[string]*bridge.Pool{origin.OperationID: s.agentPeer, "user:" + target.UserID: s.devicePeer} {
		stream, err := pool.Acquire(to, target.UserID, rand.Text(), 1)
		if err != nil {
			t.Fatal(err)
		}
		if err = stream.Call(t.Context(), "lookup", nil, nil); !errors.Is(err, bridge.ErrProtocol) {
			t.Errorf("the peer of %s did not refuse the version: %v", to, err)
		}
		stream.Close()
	}
}
