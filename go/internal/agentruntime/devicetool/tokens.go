package devicetool

import (
	"context"
	"maps"
	"strings"
	"sync"
	"time"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// signTime bounds how long a command waits for its token.
const signTime = 5 * time.Second

// tokens keeps the sign-ins of `lh` in this process only.
type tokens struct {
	mu    sync.Mutex
	known map[[2]string]signed
}

type signed struct {
	signIn
	// renew is when half of its time is over.
	renew time.Time
}

// signedIn lets `lh` on the device act for the run. Without a token the command
// runs all the same, and `lh` uses the sign-in of the device.
func (c *call) signedIn(ctx context.Context) signIn {
	key, now := [2]string{c.turn, c.id}, time.Now()
	c.tokens.mu.Lock()
	have, ok := c.tokens.known[key]
	c.tokens.mu.Unlock()
	if ok && now.Before(have.renew) {
		return have.signIn
	}
	ctx, cancel := context.WithTimeout(ctx, signTime)
	defer cancel()
	reply := c.onHost(ctx, "sign_device_run", js.Obj("deviceId", c.id))
	value, err := js.Parse(reply.GetContent())
	body := js.AsObject(value)
	as := signIn{js.AsString(body.Get("token")), js.AsString(body.Get("server"))}
	if err != nil || !reply.GetSuccess() || as.token == "" {
		return signIn{}
	}
	if expires, _ := body.Get("expiresAtMs").(float64); expires > 0 {
		c.tokens.mu.Lock()
		defer c.tokens.mu.Unlock()
		if c.tokens.known == nil {
			c.tokens.known = map[[2]string]signed{}
		}
		maps.DeleteFunc(c.tokens.known, func(_ [2]string, old signed) bool { return !now.Before(old.renew) })
		// Both were read from the call, which must not stay with its token.
		c.tokens.known[[2]string{strings.Clone(c.turn), strings.Clone(c.id)}] = signed{as, now.Add(time.UnixMilli(int64(expires)).Sub(now) / 2)}
	}
	return as
}
