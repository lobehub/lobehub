package devicegateway

import (
	"fmt"
	"net/http"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
)

// A ticket is easy to get and holds a terminal before anyone attaches to it, so
// without a limit one user could keep every terminal of a gateway.
func TestOneUserCannotHoldEveryTerminal(t *testing.T) {
	f := start(t, setup(t, nil))
	f.device(t)
	const path, body = "/api/exec/open", `{"deviceId":"laptop"}`
	hold := func(actor string, count int) {
		f.mu.Lock()
		defer f.mu.Unlock()
		for i := range count {
			id := fmt.Sprint(actor, "-", i)
			f.terminals[id] = &terminal{id: id, grant: terminalGrant{actor: actor}, cancel: func() {}, until: time.Now().Add(time.Minute)}
		}
	}

	hold(owner.UserID, maxUserTerminals)
	f.request(t, path, f.ticket(t, owner, "write"), 0, body, http.StatusTooManyRequests)

	// One that ended frees its place, and the terminals of others take none.
	hold("someone-else", maxUserTerminals)
	f.mu.Lock()
	f.endTerminal(f.terminals[owner.UserID+"-0"])
	f.mu.Unlock()
	f.request(t, path, f.ticket(t, owner, "write"), 0, body, 200)
}

// The name of a connection is not signed, so one ticket could open any number
// of sessions. A connection that comes back takes its own place, not another.
func TestOneUserCannotHoldEverySession(t *testing.T) {
	f := start(t, setup(t, nil))
	hold := func(user string) {
		f.mu.Lock()
		defer f.mu.Unlock()
		for i := range maxUserSessions {
			target := Target{UserID: user, DeviceID: fmt.Sprint("device-", i)}
			f.online.add(&session{Info: Info{Target: target}, link: link{ID: "held"}, cancel: func() {}})
		}
	}
	connect := func(name string) (*websocket.Conn, error) {
		ws := f.dial(t, "/ws?userId=alice&deviceId=laptop&platform=test&connectionId="+name, "")
		if err := send(f.ctx, ws, envelope{Type: "auth", TokenType: "jwt", Token: f.ticket(t, owner, "")}); err != nil {
			t.Fatal(err)
		}
		var ack map[string]any
		return ws, wsjson.Read(f.ctx, ws, &ack)
	}

	hold("someone-else")
	if _, err := connect("first"); err != nil {
		t.Fatal("the sessions of another user were counted", err)
	}
	hold(owner.UserID)
	if _, err := connect("first"); err != nil {
		t.Fatal("a connection could not come back", err)
	}
	if _, err := connect("second"); websocket.CloseStatus(err) != websocket.StatusTryAgainLater {
		t.Fatal("a session over the limit of its user was accepted", err)
	}
}
