package devicegateway

import (
	"context"
	"encoding/hex"
	"strings"
	"time"

	"github.com/redis/go-redis/v9"

	"github.com/lobehub/lobehub/go/pkg/verify"
)

const (
	ptyPath    = "/agent-runtime/v1/terminal-rpc"
	ptyTimeout = 15 * time.Second
)

// Only the host signs each exact operation, after checking the current user,
// enrollment and grant. Browser and binary exec tickets cannot name an RPC.
func (h *Hub) rpcClaims(ctx context.Context, raw, path string) (claims, error) {
	kind := verify.TerminalRPCTicket
	switch path {
	case ptyPath:
	case fileVersionPath:
		kind = verify.FileVersionTicket
	default:
		return claims{}, verify.ErrInvalid
	}
	c, err := h.verify(ctx, raw, kind)
	if err != nil {
		return claims{}, err
	}
	if !validID(c.ID) || c.TerminalID != "" || c.Access != "" || len(c.BodyDigest) != 64 {
		return claims{}, verify.ErrInvalid
	}
	if c.DeviceOwnerID != "" || c.DeviceGrantRevision != "" {
		if !validID(c.DeviceOwnerID) || c.DeviceOwnerID == c.Subject || c.WorkspaceID == "" || len(c.DeviceGrantRevision) != 64 {
			return claims{}, verify.ErrInvalid
		}
		if _, err := hex.DecodeString(c.DeviceGrantRevision); err != nil || c.DeviceGrantRevision != strings.ToLower(c.DeviceGrantRevision) {
			return claims{}, verify.ErrInvalid
		}
		c.deviceOwner = c.DeviceOwnerID
	}
	return c, nil
}

// The token is bound to this specific session and route. No plaintext JWT or
// command is stored, and the nonce expires at the original request deadline. The
// clock of the issuer may be ahead, see verify.TicketSkew.
var consumeNonce = redis.NewScript(redisNow + currentEpoch + `
local expires = tonumber(ARGV[3])
if expires <= now or expires > now + 40000 then return 0 end
if redis.call('SET', KEYS[3], '1', 'NX', 'PXAT', expires) then return 1 end
return 0
`)

func (h *Hub) reservePTY(s *session, req Request) error {
	if !req.Target.valid() || !validID(req.DispatchID) {
		return errConflict
	}
	k := h.keys(req.Target)
	ok, err := consumeNonce.Run(h.ctx, h.db, []string{k.state(), k.session(s.link), k.of("nonce", req.DispatchID)}, req.RouteVersion, req.SessionEpoch, req.DeadlineMS).Int()
	if err != nil {
		return err
	}
	if ok != 1 {
		return errConflict
	}
	return nil
}
