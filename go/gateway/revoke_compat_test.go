package gateway

import (
	"context"
	"crypto/rand"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/golang-jwt/jwt/v5"

	"github.com/lobehub/lobehub/go/agent/testpeer"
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
		revokePeer(t, s.url, s.cfg.ServiceToken, "op1", "owner")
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

func revokePeer(t *testing.T, url, token, id, user string) {
	t.Helper()
	body := encode(map[string]string{"operationId": id, "userId": user})
	req, err := http.NewRequestWithContext(t.Context(), http.MethodPost, url+"/internal/v1/revoke", strings.NewReader(string(body)))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer "+token)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != 204 {
		t.Fatalf("revoke returned %d", res.StatusCode)
	}
}

func TestLocalPeerRevoke(t *testing.T) {
	testpeer.Fixtures(t)
	key := rand.Text() + rand.Text()
	peer := testpeer.Start(t, testpeer.Options{Role: "agent", TicketSecret: key})
	cfg := Config{ServiceToken: rand.Text() + rand.Text(), JWTSecret: key, AgentBridge: &peer.Config}
	gw, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(gw)
	defer srv.Close()
	defer gw.Close()
	s := testServer{Server: gw, url: srv.URL}
	init := Init{OperationID: "op_go_revoke", UserID: "owner", StreamID: "s", Epoch: 1}
	p := s.publisher(t, init)
	defer p.Close()
	now := time.Now().Unix()
	token, err := jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.MapClaims{"iss": ticketIssuer, "aud": ticketAudience,
		"sub": "member", "scope": "workspace", "operationId": init.OperationID, "iat": now - 5, "exp": now + 200}).SignedString([]byte(key))
	if err != nil {
		t.Fatal(err)
	}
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
	revokePeer(t, srv.URL, cfg.ServiceToken, init.OperationID, "member")
	read(t, ws, "subscribe_failed")
	if _, _, err = ws.Read(ctx); websocket.CloseStatus(err) != 4403 {
		t.Fatal("remote reader remained active")
	}
	if page, res, err := websocket.Dial(ctx, path, nil); err == nil || page != nil || res == nil || res.StatusCode != 401 {
		t.Fatal("revoked ticket accepted")
	}
}
