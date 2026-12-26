package device

import (
	"fmt"
	"net/http"
	"testing"
	"time"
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
