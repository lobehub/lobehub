package gateway

import (
	"crypto/rand"
	"net/http"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/golang-jwt/jwt/v5"
)

// One ticket opens any number of sockets while it is valid, and a socket
// outlives it. Without a limit one user could take every window of a gateway.
func TestOneUserCannotTakeEveryWindow(t *testing.T) {
	s := replica(t, Config{
		ServiceToken: rand.Text() + rand.Text(), JWTSecret: rand.Text() + rand.Text(),
		AllowedOrigins: []string{"https://example.test"}, MaxUserWindows: 2,
	})
	refused := func(claims jwt.Claims) {
		t.Helper()
		ws, _, err := websocket.Dial(t.Context(), s.url+browserPath+"?token="+sign(t, claims, s.cfg.JWTSecret), &websocket.DialOptions{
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
	refused(validClaims("owner"))
	// Nobody else is affected, and a closed window frees its place.
	s.dial(t, "other")
	first.CloseNow()
	for deadline := time.Now().Add(5 * time.Second); s.stats()["connections"] != 2; time.Sleep(time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatal("closed window is still counted", s.stats())
		}
	}
	s.dial(t, "owner")
	refused(validClaims("owner"))

	// Visitors of a shared run have a limit of their own.
	scoped := userClaims{RegisteredClaims: validClaims("owner"), Scope: "visitor", OperationID: "op1"}
	for range 2 {
		ws, _, err := websocket.Dial(t.Context(), s.url+browserPath+"?token="+sign(t, scoped, s.cfg.JWTSecret), nil)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = ws.CloseNow() })
		read(t, ws, "ready")
	}
	refused(scoped)
	if s.stats()["rejected"] != 3 {
		t.Fatal(s.stats())
	}
}
