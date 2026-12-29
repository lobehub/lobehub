package agentgateway

import (
	"crypto/rand"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/coder/websocket"
	"github.com/golang-jwt/jwt/v5"

	"github.com/lobehub/lobehub/go/internal/testutil/testticket"
)

func TestRestrictedProjectionAndAdmin(t *testing.T) {
	cfg := Config{Keys: testticket.Keys(), ServiceToken: rand.Text() + rand.Text(), AdminToken: rand.Text() + rand.Text()}
	gw, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(gw)
	defer server.Close()
	defer gw.Close()
	s := &testServer{Server: gw, url: server.URL, init: Init{OperationID: "op1", UserID: "owner", Epoch: 1, StreamID: "worker"}}
	p := s.publisher(t, s.init)
	publish(t, p, "tool", event("tool_start", "private"))
	projection := json.RawMessage(`{"operationId":"op1","type":"turn_view","data":{"scope":"workspace","turn":"op1","generation":1,"epoch":1,"viewSeq":1,"eventId":"e1","baseRev":2,"entity":"op1","entityVersion":1,"kind":"turn.updated","payload":{"status":"running"}}}`)
	publish(t, p, "e1", projection)
	publish(t, p, "e1", projection)
	subscriber := func() *websocket.Conn {
		ws, _, err := websocket.Dial(t.Context(), server.URL+browserPath+"?token="+viewTicket(t, "reader", "workspace", "op1"), nil)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { ws.CloseNow() })
		read(t, ws, "ready")
		return ws
	}
	sub := subscriber()
	write(t, sub, request{Type: "subscribe", OperationID: "another"})
	read(t, sub, "subscribe_failed")
	write(t, sub, request{Type: "subscribe", OperationID: "op1"})
	if first := read(t, sub, "agent_event"); first["id"] != "1" || first["event"].(map[string]any)["type"] != "turn_view" {
		t.Fatal("projection leak", first)
	}
	read(t, sub, "resume_complete")
	requestHTTP := func(path, token, body string, status int) string {
		method := "GET"
		if body != "" {
			method = "POST"
		}
		r, err := http.NewRequestWithContext(t.Context(), method, server.URL+"/internal/v1/"+path, strings.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		r.Header.Set("Authorization", "Bearer "+token)
		res, err := http.DefaultClient.Do(r)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		raw, _ := io.ReadAll(res.Body)
		if res.StatusCode != status {
			t.Fatalf("%s got %d %s", path, res.StatusCode, raw)
		}
		return string(raw)
	}
	requestHTTP("admin/stats", cfg.ServiceToken, "", 401)
	requestHTTP("admin/operations/op1/ticket", cfg.AdminToken, `{"userId":"other","actorId":"dc"}`, 404)
	raw := requestHTTP("admin/operations/op1/ticket", cfg.AdminToken, `{"userId":"owner","actorId":"dc"}`, 200)
	var token struct{ Token string }
	if json.Unmarshal([]byte(raw), &token) != nil || token.Token == "" {
		t.Fatal("missing observer token")
	}
	claims := jwt.MapClaims{}
	if _, _, err := jwt.NewParser().ParseUnverified(token.Token, claims); err != nil {
		t.Fatal(err)
	}
	if issuer, _ := claims.GetIssuer(); issuer != "urn:lobehub:agent-runtime" {
		t.Error("issuer", issuer)
	}
	if audience, _ := claims.GetAudience(); len(audience) != 1 || audience[0] != "urn:lobehub:agent-runtime:gateway:observer" {
		t.Error("audience", audience)
	}
	observer, _, err := websocket.Dial(t.Context(), server.URL+browserPath+"?token="+token.Token, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer observer.CloseNow()
	read(t, observer, "ready")
	write(t, observer, request{Type: "subscribe", OperationID: "other"})
	read(t, observer, "subscribe_failed")
	write(t, observer, request{Type: "subscribe", OperationID: "op1"})
	read(t, observer, "agent_event")
	read(t, observer, "resume_complete")
	for _, path := range []string{"stats", "operations", "operations/op1"} {
		requestHTTP("admin/"+path, cfg.AdminToken, "", 200)
	}
	admin := requestHTTP("admin/operations/op1/events?after=0", cfg.AdminToken, "", 200)
	if strings.Contains(admin, "turn_view") || !strings.Contains(admin, "private") {
		t.Error(admin)
	}
	requestHTTP("revoke", cfg.ServiceToken, `{"operationId":"op1","userId":"reader"}`, 403)
	revokePeer(t, server.Config.Handler.(*Server), "op1", "reader")
	again := subscriber()
	write(t, again, request{Type: "subscribe", OperationID: "op1"})
	read(t, again, "subscribe_failed")
	publish(t, p, "tool2", event("tool_end", "done"))
	if err := p.End(t.Context(), "done", json.RawMessage(done)); err != nil {
		t.Fatal(err)
	}
}
