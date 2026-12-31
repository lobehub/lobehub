package agentgateway

import (
	"crypto/rand"
	"net/http"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/lobehub/lobehub/go/internal/testutil/testticket"
)

// One ticket opens any number of sockets while it is valid, and a socket
// outlives it. Without a limit one user could take every window of a gateway.
func TestOneUserCannotTakeEveryWindow(t *testing.T) {
	s := replica(t, Config{
		ServiceToken: rand.Text() + rand.Text(), Keys: testticket.Keys(),
		AllowedOrigins: []string{"https://example.test"}, MaxUserWindows: 2,
	})
	refused := func(ticket string) {
		t.Helper()
		ws, _, err := websocket.Dial(t.Context(), s.url+browserPath+"?token="+ticket, &websocket.DialOptions{
			HTTPHeader: http.Header{"Origin": {"https://example.test"}},
		})
		if err != nil {
			t.Fatal(err)
		}
		defer ws.CloseNow()
		// The page retries later. 4401 would make it fetch another ticket.
		if _, _, err = ws.Read(t.Context()); websocket.CloseStatus(err) != websocket.StatusTryAgainLater {
			t.Fatal("window over the limit of its user was accepted", err)
		}
	}

	first := s.dial(t, "owner")
	s.dial(t, "owner")
	refused(testticket.Browser(t, "owner"))
	// Nobody else is affected, and a closed window frees its place.
	s.dial(t, "other")
	first.CloseNow()
	for deadline := time.Now().Add(5 * time.Second); s.stats()["connections"] != 2; time.Sleep(time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatal("closed window is still counted", s.stats())
		}
	}
	s.dial(t, "owner")
	refused(testticket.Browser(t, "owner"))

	// A ticket for one run names the person who asked for it as well, so
	// asking for tickets of many runs opens no more windows.
	refused(viewTicket(t, "owner", "visitor", "op1"))
	refused(viewTicket(t, "owner", "workspace", "op2"))
	scoped := func(id string) {
		t.Helper()
		ws, _, err := websocket.Dial(t.Context(), s.url+browserPath+"?token="+viewTicket(t, "guest", "visitor", id), nil)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = ws.CloseNow() })
		read(t, ws, "ready")
	}
	scoped("op1")
	scoped("op2")
	refused(viewTicket(t, "guest", "visitor", "op3"))
	refused(testticket.Browser(t, "guest"))
	if s.stats()["rejected"] != 6 {
		t.Fatal(s.stats())
	}
}
