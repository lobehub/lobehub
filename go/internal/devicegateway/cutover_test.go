package devicegateway

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func rollingPair(t *testing.T, callback http.HandlerFunc) (*fixture, *fixture) {
	t.Helper()
	first, second := configuredPair(t, callback, func(id string, c *Config) {
		if id == "b" {
			c.RouteVersion = 2
		}
	})
	if first.cfg.RouteVersion == 2 {
		return second, first
	}
	return first, second
}

func TestReplicaRejectsDelayedRouteAfterCutover(t *testing.T) {
	for _, lost := range []bool{false, true} {
		label := "active"
		if lost {
			label = "lost-discovery"
		}
		t.Run(label, func(t *testing.T) {
			old, current := rollingPair(t, nil)
			_, stale := old.device(t)
			_, registered := current.device(t)
			peers := current.replicas
			if lost {
				if err := peers.cfg.DB.Del(current.ctx, peers.routeKey(owner)).Err(); err != nil {
					t.Fatal(err)
				}
			}
			if _, err := old.register(owner, nil, "", nil, link{}); err == nil {
				t.Fatal("late reconnect replaced a newer gateway generation")
			}
			if _, fresh, err := old.reserve(&session{link: link{}.of(owner)}, stale); err == nil || fresh {
				t.Fatal("stale registration was admitted after the cutover")
			}
			next, err := peers.resolve(current.ctx, owner, 0)
			if err != nil || lost && next.Hub != "" || !lost && (next.Version != 2 || next.Epoch != registered.SessionEpoch) {
				t.Fatal("discovery was overwritten", next, err)
			}
			if _, err := old.register(Target{UserID: "other", DeviceID: owner.DeviceID}, nil, "", nil, link{}); err != nil {
				t.Fatal("unrelated device was fenced", err)
			}
		})
	}
}

func TestReplicaCutoverRejectsTerminalOpenOnStaleIngress(t *testing.T) {
	old, current := rollingPair(t, nil)
	current.device(t)
	old.request(t, "/api/exec/open", old.ticket(t, owner, "write"), 0, `{"deviceId":"laptop"}`, 409)
	if current.Stats().Terminals != 0 {
		t.Fatal("stale ingress forwarded a new terminal")
	}
}

func TestReplicaPendingReceiptSurvivesLiveCutover(t *testing.T) {
	var callbacks atomic.Int32
	old, current := rollingPair(t, func(w http.ResponseWriter, r *http.Request) {
		var input Request
		if json.NewDecoder(r.Body).Decode(&input) != nil || input.Target != owner || input.OperationID != "op" || input.ActionID != "act" || input.DispatchID != "disp" || input.ToolCallID != "tool" {
			t.Error("receipt lost original binding")
		}
		callbacks.Add(1)
		w.WriteHeader(http.StatusNoContent)
	})
	ws, req := old.device(t)
	req.RouteVersion = 1
	wait := make(chan Result, 1)
	go func() { r, _ := old.Dispatch(old.ctx, req); wait <- r }()
	old.read(t, ws, "tool_call_request")
	if err := send(old.ctx, ws, envelope{Type: "tool_call_response", RequestID: req.DispatchID, Result: json.RawMessage(`{"success":true,"content":"","state":{"completionWatch":true}}`)}); err != nil {
		t.Fatal(err)
	}
	if (<-wait).Status != "pending" {
		t.Fatal("failed to release first dispatch")
	}
	next, active := current.device(t)
	active.RouteVersion = 2
	if _, err := current.Dispatch(current.ctx, req); err == nil {
		t.Fatal("old version dispatched on the new gateway")
	}
	if _, err := current.Dispatch(current.ctx, active); err == nil {
		t.Fatal("old dispatch was treated as a fresh write")
	}
	for range 2 {
		if err := send(current.ctx, next, envelope{Type: "tool_call_completion", OperationID: req.OperationID, ToolCallID: req.ToolCallID, Result: json.RawMessage(`{"success":true,"content":"done"}`)}); err != nil {
			t.Fatal(err)
		}
		if ack := current.read(t, next, "tool_call_completion_ack"); ack["status"] != "delivered" {
			t.Fatal(ack)
		}
	}
	for _, f := range []*fixture{old, current} {
		if got, err := f.Probe(f.ctx, req); err != nil || got.Status != "completed" {
			t.Fatal(got, err)
		}
	}
	if callbacks.Load() != 1 || current.Stats().Dispatches != 0 || old.Stats().Dispatches != 1 {
		t.Fatal("repeated action or callback")
	}
}

// A Worker that stops a turn names neither the session nor the route of a call.
func TestACallIsStoppedOnLaterRoutes(t *testing.T) {
	for name, version := range map[string]map[string]uint64{"both later": {"a": 2, "b": 2}, "during a cutover": {"a": 1, "b": 2}} {
		t.Run(name, func(t *testing.T) {
			holder, other := configuredPair(t, nil, func(id string, c *Config) { c.RouteVersion = version[id] })
			ws, r := holder.device(t)
			r.RouteVersion = version["a"]
			go func() { _, _ = holder.Dispatch(holder.ctx, r) }()
			holder.read(t, ws, "tool_call_request")

			stale := r
			stale.RouteVersion = 7
			var refused *Refusal
			if _, err := other.Cancel(other.ctx, stale); !errors.As(err, &refused) || refused.Reason != StaleRoute {
				t.Fatal("a cancellation of another route", err)
			}
			stop := r
			stop.SessionEpoch, stop.RouteVersion = 0, 0
			if _, err := other.Cancel(other.ctx, stop); err != nil {
				t.Fatal(err)
			}
			if got := holder.read(t, ws, "tool_call_cancel"); got["requestId"] != r.DispatchID {
				t.Fatal(got)
			}
		})
	}
}

func TestReplicaSharedTerminalExpiresAtActorBoundary(t *testing.T) {
	grant := strings.Repeat("a", 64)
	key := secret()
	var calls atomic.Int32
	var denied atomic.Bool
	target := Target{UserID: "owner", WorkspaceID: "team", DeviceID: "laptop"}
	home, edge := configuredPair(t, func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		var input map[string]string
		if denied.Load() || r.Header.Get("Authorization") != "Bearer "+key || json.NewDecoder(r.Body).Decode(&input) != nil ||
			input["userId"] != "actor" || input["deviceGrantRevision"] != grant || input["workspaceId"] != target.WorkspaceID || input["deviceId"] != target.DeviceID {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]string{"deviceOwnerId": target.UserID})
	}, func(_ string, c *Config) { c.GrantToken = key })
	ws := home.dial(t, "/ws?workspaceId=team&deviceId=laptop", "")
	if err := send(home.ctx, ws, envelope{Type: "auth", TokenType: "jwt", Token: home.ticket(t, target, "")}); err != nil {
		t.Fatal(err)
	}
	home.read(t, ws, "auth_success")
	const body = `{"workspaceId":"team","deviceId":"laptop"}`
	raw := edge.request(t, "/api/exec/open", edge.workspaceTicket(t, "actor", target, grant, "write"), 0, body, 200)
	var opened struct{ RelayPath, ClientToken string }
	if err := json.Unmarshal(raw, &opened); err != nil {
		t.Fatal(err)
	}
	started := home.read(t, ws, "exec_session_open")
	device := edge.dial(t, opened.RelayPath+"?role=device", started["deviceToken"].(string))
	client := edge.dial(t, opened.RelayPath+"?role=client", opened.ClientToken)
	read := opened.RelayPath + "?role=reader"
	edge.request(t, read, edge.ticket(t, target, "read"), 0, "", 404)
	reader := edge.dial(t, read, edge.workspaceTicket(t, "actor", target, grant, "read"))
	before := calls.Load()
	if err := device.Write(edge.ctx, websocket.MessageBinary, []byte("before")); err != nil {
		t.Fatal(err)
	}
	if _, out, err := client.Read(edge.ctx); err != nil || string(out) != "before" {
		t.Fatal("missing output", err)
	}
	edge.read(t, reader, "output")
	if calls.Load() != before {
		t.Fatal("unnecessary per-frame grant lookup")
	}
	home.mu.Lock()
	terminal := home.terminals["tem"]
	home.mu.Unlock()
	if terminal == nil {
		t.Fatal("terminal closed prematurely")
	}
	denied.Store(true)
	terminal.grant.mu.Lock()
	terminal.grant.deadline = time.Time{}
	terminal.grant.mu.Unlock()
	if err := client.Write(edge.ctx, websocket.MessageBinary, []byte("after")); err != nil {
		t.Fatal(err)
	}
	for _, conn := range []*websocket.Conn{device, client, reader} {
		if _, _, err := conn.Read(edge.ctx); err == nil || edge.ctx.Err() != nil {
			t.Fatal("revoked actor retained a relay", err)
		}
	}
	if home.Stats().Terminals != 0 || edge.Stats().Terminals != 0 {
		t.Fatal("terminal not released")
	}
	if err := send(home.ctx, ws, envelope{Type: "heartbeat"}); err != nil {
		t.Fatal(err)
	}
	home.read(t, ws, "heartbeat_ack")
}
