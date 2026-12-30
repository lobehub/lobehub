package devicegateway

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"

	"github.com/lobehub/lobehub/go/internal/testutil/testticket"
	"github.com/lobehub/lobehub/go/pkg/verify"
)

func (f *fixture) canonicalTicket(t *testing.T, subject, deviceID, ownerKey string) string {
	t.Helper()
	return testticket.Sign(t, verify.CanonicalDeviceTicket, subject, map[string]any{
		"device_id": deviceID,
		"owner_key": ownerKey,
	})
}

func (f *fixture) connectCanonical(t *testing.T, subject, deviceID, ownerKey, query, capabilities string) (*websocket.Conn, uint64) {
	t.Helper()
	q := url.Values{"deviceId": {deviceID}, "mode": {"canonical"}, "platform": {"darwin"}}
	ws := f.dial(t, "/ws?"+q.Encode()+query, "")
	tok := f.canonicalTicket(t, subject, deviceID, ownerKey)
	if err := send(f.ctx, ws, envelope{Type: "auth", TokenType: "jwt", Token: tok, Capabilities: json.RawMessage(capabilities)}); err != nil {
		t.Fatal(err)
	}
	return ws, uint64(f.read(t, ws, "auth_success")["sessionEpoch"].(float64))
}

func askCanonical(ids ...string) string {
	raw, _ := json.Marshal(map[string]any{"mode": "canonical", "deviceIds": ids})
	return string(raw)
}

func TestCanonicalConnectAndPresence(t *testing.T) {
	f := start(t, setup(t, nil))
	_, epoch := f.connectCanonical(t, "alice", "canon-mac", "user:alice", "&channel=desktop", `{"mcpV1":true,"terminalRpc":true}`)

	// Canonical presence finds the device without userId/workspaceId.
	status, raw := f.presence(t, f.server(), askCanonical("canon-mac", "offline-box"))
	want := fmt.Sprintf(`{"devices":[{"deviceId":"canon-mac","authority":"go","routeVersion":1,"sessionEpoch":%d,"platform":"darwin","capabilities":{"mcpV1":true,"ptyV1":"desktop"}}]}`, epoch)
	if status != 200 || strings.TrimSpace(raw) != want {
		t.Fatalf("canonical presence: status=%d body=%s want=%s", status, raw, want)
	}

	// Legacy presence does NOT leak canonical sessions across keyspaces.
	if got := f.listed(t, ask("alice", "", "canon-mac")); len(got) != 0 {
		t.Fatalf("legacy presence unexpectedly saw canonical device: %v", got)
	}

	// Worker LookupManyCanonical returns the same canonical device.
	items, err := f.Client.LookupManyCanonical(f.ctx, []string{"canon-mac", "offline-box"})
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 2 || !items[0].Online || items[0].DeviceID != "canon-mac" || items[1].Online {
		t.Fatalf("unexpected LookupManyCanonical result: %+v", items)
	}

	// Invalid canonical presence shapes are rejected with 400.
	for name, body := range map[string]string{
		"canonical with userId":      `{"mode":"canonical","userId":"alice","deviceIds":["canon-mac"]}`,
		"canonical with workspaceId": `{"mode":"canonical","workspaceId":"ws-1","deviceIds":["canon-mac"]}`,
		"unknown mode":               `{"mode":"bogus","deviceIds":["canon-mac"]}`,
	} {
		if status, raw := f.presence(t, f.server(), body); status != http.StatusBadRequest {
			t.Errorf("%s: got status %d (%s), want 400", name, status, raw)
		}
	}
}

func TestCanonicalAuthRejectsMismatchedTicketsAndQuery(t *testing.T) {
	f := start(t, setup(t, nil))

	cases := []struct {
		name  string
		query string
		token string
	}{
		{
			name:  "legacy ticket on canonical mode",
			query: "/ws?mode=canonical&deviceId=laptop&platform=darwin",
			token: f.ticket(t, owner, ""),
		},
		{
			name:  "canonical ticket on legacy mode",
			query: "/ws?userId=alice&deviceId=laptop&platform=darwin",
			token: f.canonicalTicket(t, "alice", "laptop", "user:alice"),
		},
		{
			name:  "canonical mode with userId query",
			query: "/ws?mode=canonical&userId=alice&deviceId=laptop&platform=darwin",
			token: f.canonicalTicket(t, "alice", "laptop", "user:alice"),
		},
		{
			name:  "canonical mode with workspaceId query",
			query: "/ws?mode=canonical&workspaceId=ws-1&deviceId=laptop&platform=darwin",
			token: f.canonicalTicket(t, "alice", "laptop", "user:alice"),
		},
		{
			name:  "canonical mode with wrong deviceId",
			query: "/ws?mode=canonical&deviceId=other&platform=darwin",
			token: f.canonicalTicket(t, "alice", "laptop", "user:alice"),
		},
		{
			name:  "unknown mode",
			query: "/ws?mode=invalid&deviceId=laptop&platform=darwin",
			token: f.canonicalTicket(t, "alice", "laptop", "user:alice"),
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			ws := f.dial(t, tc.query, "")
			if err := send(f.ctx, ws, envelope{Type: "auth", TokenType: "jwt", Token: tc.token}); err != nil {
				t.Fatal(err)
			}
			f.read(t, ws, "auth_failed")
		})
	}
}

// Regression test for RFC §5.2.3: canonical targets have empty UserID, so quota
// enforcement must partition by ownerKey and per-device maxLinksPerDevice instead
// of collapsing all canonical sessions into one shared "" bucket.
func TestCanonicalQuotaIsolatedByOwnerKeyAndDeviceLinks(t *testing.T) {
	f := start(t, setup(t, nil))

	// Populate >maxUserSessions canonical devices belonging to OTHER owners.
	f.mu.Lock()
	for i := range maxUserSessions + 20 {
		target := CanonicalTarget(fmt.Sprintf("other-dev-%d", i))
		f.online.add(&session{
			Info:     Info{Target: target},
			ownerKey: fmt.Sprintf("user:other-%d", i),
			link:     link{ID: "l1"},
			cancel:   func() {},
		})
	}
	f.mu.Unlock()

	// Alice can still connect her canonical device even though >512 canonical
	// sessions already exist globally across other owners.
	ws, _ := f.connectCanonical(t, "alice", "alice-mac", "user:alice", "&connectionId=c0", "{}")
	defer ws.CloseNow()

	// Per-device link cap (maxLinksPerDevice) stops one device from taking unlimited links.
	f.mu.Lock()
	for i := 1; i < maxLinksPerDevice; i++ {
		f.online.add(&session{
			Info:     Info{Target: CanonicalTarget("alice-mac")},
			ownerKey: "user:alice",
			link:     link{ID: fmt.Sprintf("c%d", i)},
			cancel:   func() {},
		})
	}
	f.mu.Unlock()

	// Reconnecting an existing link ID replaces cleanly; a brand new link ID over
	// maxLinksPerDevice is rejected with StatusTryAgainLater.
	wsOver := f.dial(t, "/ws?mode=canonical&deviceId=alice-mac&platform=darwin&connectionId=over", "")
	if err := send(f.ctx, wsOver, envelope{Type: "auth", TokenType: "jwt", Token: f.canonicalTicket(t, "alice", "alice-mac", "user:alice")}); err != nil {
		t.Fatal(err)
	}
	var ack map[string]any
	if err := wsjson.Read(f.ctx, wsOver, &ack); websocket.CloseStatus(err) != websocket.StatusTryAgainLater {
		t.Fatalf("expected StatusTryAgainLater when over maxLinksPerDevice, got ack=%v err=%v", ack, err)
	}

	// Owner-level cap still holds across distinct canonical devices of the same owner.
	f.mu.Lock()
	for i := range maxUserSessions {
		f.online.add(&session{
			Info:     Info{Target: CanonicalTarget(fmt.Sprintf("ws-box-%d", i))},
			ownerKey: "workspace:ws-full",
			link:     link{ID: "l1"},
			cancel:   func() {},
		})
	}
	f.mu.Unlock()

	wsOwnerOver := f.dial(t, "/ws?mode=canonical&deviceId=ws-box-extra&platform=linux&connectionId=l1", "")
	if err := send(f.ctx, wsOwnerOver, envelope{Type: "auth", TokenType: "jwt", Token: f.canonicalTicket(t, "admin", "ws-box-extra", "workspace:ws-full")}); err != nil {
		t.Fatal(err)
	}
	if err := wsjson.Read(f.ctx, wsOwnerOver, &ack); websocket.CloseStatus(err) != websocket.StatusTryAgainLater {
		t.Fatalf("expected StatusTryAgainLater when over maxUserSessions for ownerKey, got ack=%v err=%v", ack, err)
	}
}

func TestCanonicalDispatchForwardsDispatchContext(t *testing.T) {
	f := start(t, setup(t, nil))
	ws, epoch := f.connectCanonical(t, "alice", "canon-dev", "user:alice", "", "{}")
	defer ws.CloseNow()

	done := make(chan Result, 1)
	go func() {
		res, err := f.Client.Dispatch(f.ctx, Request{
			Target:       CanonicalTarget("canon-dev"),
			SessionEpoch: epoch,
			OperationID:  "op_1",
			ToolCallID:   "call_1",
			ActionID:     "act_1",
			DispatchID:   "disp_1",
			ToolName:     "runCommand",
			Identifier:   "lobe-local-system",
			Arguments:    json.RawMessage(`{"command":"pwd"}`),
			DeadlineMS:   time.Now().Add(time.Minute).UnixMilli(),
			DispatchContext: &DispatchContext{
				WorkspaceID:   "ws-team",
				CallerUserID:  "bob",
				AllowedRoots:  []string{"/workspace/app"},
				GrantRevision: "rev-123",
			},
		})
		if err != nil {
			t.Errorf("dispatch failed: %v", err)
		}
		done <- res
	}()

	req := f.read(t, ws, "tool_call_request")
	rawCtx, ok := req["dispatchContext"].(map[string]any)
	if !ok {
		t.Fatalf("missing dispatchContext in tool_call_request: %+v", req)
	}
	if rawCtx["workspaceId"] != "ws-team" || rawCtx["callerUserId"] != "bob" || rawCtx["grantRevision"] != "rev-123" {
		t.Fatalf("unexpected dispatchContext: %+v", rawCtx)
	}
	roots, _ := rawCtx["allowedRoots"].([]any)
	if !reflect.DeepEqual(roots, []any{"/workspace/app"}) {
		t.Fatalf("unexpected allowedRoots: %+v", roots)
	}

	if err := send(f.ctx, ws, envelope{
		Type:      "tool_call_response",
		RequestID: "disp_1",
		Result:    json.RawMessage(`{"success":true,"content":"/workspace/app"}`),
	}); err != nil {
		t.Fatal(err)
	}

	res := <-done
	if res.Status != "completed" {
		t.Fatalf("expected completed dispatch, got %+v", res)
	}
}

func TestCanonicalDeviceServesOpenTerminal(t *testing.T) {
	f := start(t, setup(t, nil))
	ws, _ := f.connectCanonical(t, "alice", "laptop", "user:alice", "&channel=cli", `{"terminalRpc":true}`)
	defer ws.CloseNow()

	// Server issues a standard TerminalTicket for alice's laptop; Hub resolves
	// the canonical session transparently without needing legacy Target match.
	tok := f.ticket(t, owner, "write")
	f.request(t, "/api/exec/open", tok, 0, `{"deviceId":"laptop"}`, http.StatusOK)
	f.read(t, ws, "exec_session_open")
}

func TestCanonicalMultiReplicaPresenceAndTerminal(t *testing.T) {
	first, second := pair(t, nil)
	ws, _ := first.connectCanonical(t, "alice", "laptop", "user:alice", "&channel=cli", `{"terminalRpc":true}`)
	defer ws.CloseNow()

	// Both replicas observe canonical presence.
	for _, f := range []*fixture{first, second} {
		if got := f.listed(t, askCanonical("laptop", "absent")); !reflect.DeepEqual(got, []string{"laptop"}) {
			t.Fatalf("replica canonical presence: got %v, want [laptop]", got)
		}
	}

	// Terminal open arriving on the non-owning replica forwards to the canonical device's owner replica.
	tok := second.ticket(t, owner, "write")
	second.request(t, "/api/exec/open", tok, 0, `{"deviceId":"laptop"}`, http.StatusOK)
	first.read(t, ws, "exec_session_open")
}

func TestCanonicalLateReceiptCarriesCallerAndWorkspace(t *testing.T) {
	received := make(chan map[string]any, 1)
	cfg := setup(t, func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			w.WriteHeader(400)
			return
		}
		received <- body
		w.WriteHeader(200)
	})
	f := start(t, cfg)
	ws, epoch := f.connectCanonical(t, "alice", "canon-dev", "user:alice", "", "{}")
	defer ws.CloseNow()

	done := make(chan Result, 1)
	go func() {
		res, err := f.Client.Dispatch(f.ctx, Request{
			Target:       CanonicalTarget("canon-dev"),
			SessionEpoch: epoch,
			OperationID:  "op_late_1",
			ToolCallID:   "call_late_1",
			ActionID:     "act_late_1",
			DispatchID:   "disp_late_1",
			ToolName:     "runCommand",
			Identifier:   "lobe-local-system",
			Arguments:    json.RawMessage(`{"command":"sleep 1"}`),
			DeadlineMS:   time.Now().Add(time.Minute).UnixMilli(),
			DispatchContext: &DispatchContext{
				WorkspaceID:  "ws-team",
				CallerUserID: "bob",
				AllowedRoots: []string{"/secret/root"},
			},
		})
		if err != nil {
			t.Errorf("dispatch failed: %v", err)
		}
		done <- res
	}()

	f.read(t, ws, "tool_call_request")
	// Reply with completionWatch: true so the final completion goes through Hub.post().
	if err := send(f.ctx, ws, envelope{
		Type:      "tool_call_response",
		RequestID: "disp_late_1",
		Result:    json.RawMessage(`{"success":true,"content":"running","state":{"completionWatch":true}}`),
	}); err != nil {
		t.Fatal(err)
	}
	if res := <-done; res.Status != "pending" {
		t.Fatalf("expected pending status, got %+v", res)
	}

	if err := send(f.ctx, ws, envelope{
		Type:        "tool_call_completion",
		RequestID:   "disp_late_1",
		OperationID: "op_late_1",
		ToolCallID:  "call_late_1",
		Result:      json.RawMessage(`{"success":true,"content":"finished"}`),
	}); err != nil {
		t.Fatal(err)
	}
	ack := f.read(t, ws, "tool_call_completion_ack")
	if ack["status"] != "delivered" {
		t.Fatalf("expected delivered ack, got %+v", ack)
	}

	select {
	case payload := <-received:
		if payload["userId"] != "bob" || payload["workspaceId"] != "ws-team" || payload["deviceId"] != "canon-dev" {
			t.Fatalf("late receipt missing caller/workspace context: %+v", payload)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for late receipt callback")
	}
}
