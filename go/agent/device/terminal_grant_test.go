package device

import (
	"encoding/json"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/golang-jwt/jwt/v5"
)

func (f *fixture) workspaceTicket(t *testing.T, actor string, target Target, grant, access string) string {
	t.Helper()
	now := time.Now()
	c := claims{RegisteredClaims: jwt.RegisteredClaims{
		Issuer: issuer, Audience: jwt.ClaimStrings{terminalAudience}, Subject: actor,
		IssuedAt: jwt.NewNumericDate(now), ExpiresAt: jwt.NewNumericDate(now.Add(time.Minute)),
	}, DeviceID: target.DeviceID, WorkspaceID: target.WorkspaceID, TerminalID: "tem", Access: access, DeviceGrantRevision: grant}
	token, err := jwt.NewWithClaims(jwt.SigningMethodHS256, c).SignedString([]byte(f.cfg.JWTSecret))
	if err != nil {
		t.Fatal(err)
	}
	return token
}

func TestTerminalSharedOwnerActorSeparationAndRevocation(t *testing.T) {
	const path = "/api/exec/open"
	const body = `{"deviceId":"laptop","workspaceId":"ws"}`
	target := Target{UserID: "enroller", DeviceID: "laptop", WorkspaceID: "ws"}
	grant := strings.Repeat("f", 64)
	key := secret()
	var calls atomic.Int32
	var revoked atomic.Bool
	cfg := setup(t, func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		var input map[string]string
		if r.Header.Get("Authorization") != "Bearer "+key || r.Method != "POST" || r.URL.Path != "/api/loop/v1/internal/device-grant" || json.NewDecoder(r.Body).Decode(&input) != nil ||
			input["deviceGrantRevision"] != grant || input["deviceId"] != target.DeviceID || input["workspaceId"] != target.WorkspaceID || input["userId"] != "actor" || revoked.Load() {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		json.NewEncoder(w).Encode(map[string]string{"deviceOwnerId": target.UserID})
	})
	cfg.GrantToken = key
	f := start(t, cfg)
	socket := f.dial(t, "/ws?workspaceId=ws&deviceId=laptop&platform=test", "")
	if err := send(f.ctx, socket, envelope{Type: "auth", TokenType: "jwt", Token: f.ticket(t, target, "")}); err != nil {
		t.Fatal(err)
	}
	f.read(t, socket, "auth_success")
	f.request(t, path, f.workspaceTicket(t, "actor", target, strings.Repeat("0", 64), "write"), 0, body, 401)
	access := f.workspaceTicket(t, "actor", target, grant, "write")
	if _, ok := f.verify(access, deviceAudience); ok {
		t.Fatal("terminal credential accepted as device")
	}
	data := f.request(t, path, access, 0, body, 200)
	var opened struct{ ClientToken, RelayPath string }
	if json.Unmarshal(data, &opened) != nil || strings.Contains(string(data), target.UserID) {
		t.Fatal("invalid terminal response")
	}
	started := f.read(t, socket, "exec_session_open")
	device := f.dial(t, opened.RelayPath+"?role=device", started["deviceToken"].(string))
	client := f.dial(t, opened.RelayPath+"?role=client", opened.ClientToken)
	readerURL := opened.RelayPath + "?role=reader"
	// Even the enrollment owner lacks the actor's read ticket.
	f.request(t, readerURL, f.ticket(t, target, "read"), 0, "", 404)
	reader := f.dial(t, readerURL, f.workspaceTicket(t, "actor", target, grant, "read"))
	baseline := calls.Load()
	for range 3 {
		if err := device.Write(f.ctx, websocket.MessageBinary, []byte("output")); err != nil {
			t.Fatal(err)
		}
		if _, out, err := client.Read(f.ctx); err != nil || string(out) != "output" {
			t.Fatal("output not delivered", err)
		}
		f.read(t, reader, "output")
	}
	if baseline != calls.Load() {
		t.Fatal("a frame caused a fresh ACL request")
	}
	f.mu.Lock()
	session := f.terminals["tem"]
	f.mu.Unlock()
	expire := func() {
		session.grant.mu.Lock()
		session.grant.deadline = time.Time{}
		session.grant.mu.Unlock()
	}
	expire()
	var wg sync.WaitGroup
	for range 12 {
		wg.Go(func() {
			if !f.allowTerminal(session, false) {
				t.Error("unexpected denial")
			}
		})
	}
	wg.Wait()
	if calls.Load() != baseline+1 {
		t.Fatal("concurrent renewals not coalesced")
	}
	revoked.Store(true)
	f.request(t, readerURL, f.workspaceTicket(t, "actor", target, grant, "read"), 0, "", 401)
	expire()
	if err := client.Write(f.ctx, websocket.MessageBinary, []byte("not forwarded")); err != nil {
		t.Fatal(err)
	}
	if _, _, err := device.Read(f.ctx); err == nil || f.ctx.Err() != nil {
		t.Fatal("revoked actor retained terminal")
	}
	if _, _, err := reader.Read(f.ctx); err == nil || f.ctx.Err() != nil {
		t.Fatal("revoked reader retained terminal")
	}
	if f.Stats().Terminals != 0 {
		t.Fatal("revoked terminal leaked")
	}
}

func TestTerminalGrantSecretMustBeIndependent(t *testing.T) {
	c := setup(t, nil)
	c.GrantToken = c.ReceiptToken
	h, err := New(c)
	if err == nil {
		h.Close()
		t.Fatal("reused receipt credential")
	}
}
