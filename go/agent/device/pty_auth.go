package device

import (
	"encoding/hex"
	"strings"
	"time"

	"github.com/redis/go-redis/v9"
)

const (
	ptyPath     = "/loop/v1/terminal-rpc"
	ptyAudience = issuer + ":terminal-rpc"
	ptyTimeout  = 15 * time.Second
)

// Only the host signs each exact operation, after checking the current user,
// enrollment and grant. Browser and binary exec tickets cannot name an RPC.
func (h *Hub) rpcClaims(raw, path string) (claims, bool) {
	var audience string
	switch path {
	case ptyPath:
		audience = ptyAudience
	case fileVersionPath:
		audience = fileVersionAudience
	default:
		return claims{}, false
	}
	c, ok := h.verify(raw, audience)
	if !ok || !validID(c.ID) || c.ExpiresAt.Sub(c.IssuedAt.Time) > 30*time.Second || c.TerminalID != "" || c.Access != "" || len(c.BodyDigest) != 64 {
		return claims{}, false
	}
	if c.DeviceOwnerID != "" || c.DeviceGrantRevision != "" {
		if !validID(c.DeviceOwnerID) || c.DeviceOwnerID == c.Subject || c.WorkspaceID == "" || len(c.DeviceGrantRevision) != 64 {
			return claims{}, false
		}
		if _, err := hex.DecodeString(c.DeviceGrantRevision); err != nil || c.DeviceGrantRevision != strings.ToLower(c.DeviceGrantRevision) {
			return claims{}, false
		}
		c.deviceOwner = c.DeviceOwnerID
	}
	return c, true
}

// The token is bound to this specific session and route. No plaintext JWT or
// command is stored, and the nonce expires at the original request deadline.
var consumeNonce = redis.NewScript(redisNow + currentEpoch + `
local expires = tonumber(ARGV[3])
if expires <= now or expires > now + 30000 then return 0 end
if redis.call('SET', KEYS[3], '1', 'NX', 'PXAT', expires) then return 1 end
return 0
`)

func (h *Hub) reservePTY(s *session, req Request) error {
	if !req.Target.valid() || !validID(req.DispatchID) {
		return errConflict
	}
	k := h.keys(req.Target)
	ok, err := consumeNonce.Run(h.ctx, h.db, []string{k.base, k.session(s.link), k.base + ":nonce:" + digest([]byte(req.DispatchID))}, req.RouteVersion, req.SessionEpoch, req.DeadlineMS).Int()
	if err != nil {
		return err
	}
	if ok != 1 {
		return errConflict
	}
	return nil
}
