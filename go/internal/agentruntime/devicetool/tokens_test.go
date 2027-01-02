package devicetool

import (
	"fmt"
	"testing"
	"time"

	"github.com/lobehub/lobehub/go/internal/testutil/testheap"
)

// A token outlives its call, and must not keep what came with the call in memory.
func TestATokenDoesNotKeepItsCall(t *testing.T) {
	w := newWorld(t)
	w.signs = func() string {
		return fmt.Sprintf(`{"token":"run-token","server":"https://lobehub.test","expiresAtMs":%d}`, time.Now().Add(time.Hour).UnixMilli())
	}
	r := w.runner()
	call := request(localSystem, "runCommand", `{"command":"ls"}`)
	runtime, kept := testheap.Part(call.RuntimeJson)
	call.RuntimeJson = runtime
	c, err := r.read(call)
	if err != nil {
		t.Fatal(err)
	}
	if as := c.signedIn(t.Context()); as.token == "" {
		t.Fatal("no token")
	}
	if kept(r) {
		t.Error("the call is still in memory")
	}
	if len(r.tokens.known) != 1 {
		t.Errorf("%d tokens are remembered", len(r.tokens.known))
	}
}
