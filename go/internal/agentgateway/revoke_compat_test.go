package agentgateway

import (
	"context"
	"crypto/rand"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/lobehub/lobehub/go/internal/testutil/testpeer"
	"github.com/lobehub/lobehub/go/internal/testutil/testticket"
)

func TestOwnerRevokeLeavesOtherSubscriptionsLive(t *testing.T) {
	verify := func(t *testing.T, s *testServer) {
		first := s.publisher(t, s.init)
		next := s.init
		next.OperationID = "op2"
		other := s.publisher(t, next)
		page := s.dial(t, "owner")
		for _, op := range []string{"op1", "op2"} {
			write(t, page, request{Type: "subscribe", OperationID: op})
			receiveKind(t, page, "resume_complete")
		}
		revokePeer(t, s.Server, "op1", "owner")
		receiveKind(t, page, "subscribe_failed")
		publish(t, first, "closed", event("stream_chunk", "private"))
		publish(t, other, "open", event("stream_chunk", "second"))
		if msg := receiveKind(t, page, "agent_event"); msg["operationId"] != "op2" {
			t.Fatal(msg)
		}
	}
	t.Run("local", func(t *testing.T) { verify(t, newTestServer(t)) })
	t.Run("replicated", func(t *testing.T) { verify(t, replica(t, replicaConfig(t))) })
}

// revokePeer passes by the access table, which lets nobody do this so far.
func revokePeer(t *testing.T, s *Server, id, user string) {
	t.Helper()
	body := encode(map[string]string{"operationId": id, "userId": user})
	w := httptest.NewRecorder()
	s.internal.mux.ServeHTTP(w, httptest.NewRequestWithContext(t.Context(), http.MethodPost, revokePath, strings.NewReader(string(body))))
	if w.Code != 204 {
		t.Fatalf("revoke returned %d", w.Code)
	}
}

func TestLocalPeerRevoke(t *testing.T) {
	testpeer.Fixtures(t)
	peer := testpeer.Start(t, testpeer.Options{Role: "agent"})
	cfg := Config{ServiceToken: rand.Text() + rand.Text(), Keys: testticket.Keys(), AgentBridge: &peer.Config}
	gw, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(gw)
	defer srv.Close()
	defer gw.Close()
	s := testServer{Server: gw, url: srv.URL}
	init := Init{OperationID: "op_1798459200000_agt_a_tpc_revoke_go_0123456789abcdef", UserID: "owner", StreamID: "s", Epoch: 1}
	p := s.publisher(t, init)
	defer p.Close()
	token := viewTicket(t, "member", "workspace", init.OperationID)
	ctx, cancel := context.WithTimeout(t.Context(), 8*time.Second)
	defer cancel()
	path := peer.URL + browserPath + "?clientId=test&token=" + token
	ws, _, err := websocket.Dial(ctx, path, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer ws.CloseNow()
	read(t, ws, "ready")
	write(t, ws, request{Type: "subscribe", OperationID: init.OperationID})
	read(t, ws, "resume_complete")
	revokePeer(t, srv.Config.Handler.(*Server), init.OperationID, "member")
	read(t, ws, "subscribe_failed")
	if _, _, err = ws.Read(ctx); websocket.CloseStatus(err) != 4403 {
		t.Fatal("remote reader remained active")
	}
	if page, res, err := websocket.Dial(ctx, path, nil); err == nil || page != nil || res == nil || res.StatusCode != 401 {
		t.Fatal("revoked ticket accepted")
	}
}
