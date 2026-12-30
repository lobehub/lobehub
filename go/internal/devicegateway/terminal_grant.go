package devicegateway

import (
	"bytes"
	"context"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/lobehub/lobehub/go/pkg/verify"
)

// One current grant is bound to the actor, workspace, and enrollment.
// Read and write sockets must have the same actor, even if several people
// can run commands on this machine.
type terminalGrant struct {
	actor, revision, workspaceID, expectedOwner string
	mu                                          sync.Mutex
	deadline                                    time.Time
	invalid                                     bool
}

func (h *Hub) terminalClaims(ctx context.Context, token string) (claims, error) {
	c, err := h.verify(ctx, token, verify.TerminalTicket)
	if err != nil || c.DeviceGrantRevision == "" {
		return c, err
	}
	if _, err := hex.DecodeString(c.DeviceGrantRevision); err != nil {
		return claims{}, verify.ErrInvalid
	}
	owner := h.lookupDeviceOwner(ctx, c.Subject, c.DeviceGrantRevision, c.target())
	if owner == "" {
		return claims{}, verify.ErrInvalid
	}
	c.deviceOwner = owner
	return c, nil
}

func (h *Hub) lookupDeviceOwner(ctx context.Context, actor, revision string, device Target) string {
	if h.cfg.GrantToken == "" || device.WorkspaceID == "" {
		return ""
	}
	data, err := json.Marshal(map[string]string{"userId": actor, "deviceId": device.DeviceID, "workspaceId": device.WorkspaceID, "deviceGrantRevision": revision})
	if err != nil {
		return ""
	}
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimRight(h.cfg.HostURL, "/")+"/api/agent-runtime/v1/internal/device-grant", bytes.NewReader(data))
	if err != nil {
		return ""
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+h.cfg.GrantToken)
	res, err := h.http.Do(req)
	if err != nil {
		return ""
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return ""
	}
	var out struct {
		DeviceOwnerID string `json:"deviceOwnerId"`
	}
	raw, err := io.ReadAll(io.LimitReader(res.Body, 2049))
	if err != nil || len(raw) > 2048 || json.Unmarshal(raw, &out) != nil || !validID(out.DeviceOwnerID) || out.DeviceOwnerID == actor {
		return ""
	}
	return out.DeviceOwnerID
}

// A ticket opens its terminal once, also after that terminal has ended: the
// approval behind it can be for a single command. The host names a new
// terminal in every ticket.
func (h *Hub) spendTicket(ctx context.Context, c claims) (bool, error) {
	left := time.Until(c.ExpiresAt.Time)
	if left <= 0 {
		return false, nil
	}
	key := h.keys(c.target()).of("ticket", c.Subject, c.TerminalID)
	return h.db.SetNX(ctx, key, "1", left+time.Second).Result()
}

// Recheck on attachment, then on the first active frame after a short
// lease. No polling loop or per-packet service request. The session lock
// serializes renewals independently of all other terminals and devices.
func (h *Hub) allowTerminal(t *terminal, attach bool) bool {
	g := &t.grant
	if g.revision == "" {
		return true
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.invalid || t.ctx.Err() != nil {
		return false
	}
	now := time.Now()
	if !attach && now.Before(g.deadline) {
		return true
	}
	checkTarget := t.device.Target
	expectedOwner := t.device.UserID
	if g.workspaceID != "" && g.expectedOwner != "" {
		checkTarget = Target{UserID: g.expectedOwner, WorkspaceID: g.workspaceID, DeviceID: t.device.DeviceID}
		expectedOwner = g.expectedOwner
	}
	if h.lookupDeviceOwner(t.ctx, g.actor, g.revision, checkTarget) != expectedOwner {
		g.invalid = true
		return false
	}
	g.deadline = now.Add(15 * time.Second)
	return true
}
