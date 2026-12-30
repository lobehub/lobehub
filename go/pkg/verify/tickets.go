package verify

import (
	"errors"
	"strings"
	"time"
)

// InternalIssuer is the issuer of tokens that never leave LobeHub's services.
const InternalIssuer = "urn:lobehub:internal"

// The tickets that the gateway of Agent Runtime takes at its public address.
// Here is all that the OIDC service, which issues them, and the gateway have to
// agree on. Each kind opens one thing, and none is good for another.
//
// The workspace of a device is not in "workspace_id": other services take that
// claim for permission to act as the workspace.
var (
	// BrowserTicket follows the output of the subject's runs. "view" is what the
	// subject may see. A ticket with "operation_id" is for this run only.
	BrowserTicket = ticket("browser", "gateway", 5*time.Minute, oneView, "view")
	// DeviceTicket connects one device of the subject.
	DeviceTicket = ticket("device", "device", 5*time.Minute, nil, "device_id")
	// CanonicalDeviceTicket connects one device by its global canonical ID,
	// decoupled from any workspace. "owner_key" ("user:<id>" or "workspace:<id>")
	// scopes session quotas without coupling transport routing to authorization.
	CanonicalDeviceTicket = ticket("canonical-device", "canonical-device", 5*time.Minute, oneOwnerKey, "device_id", "owner_key")
	// TerminalTicket opens one terminal on a device, or reads its output.
	TerminalTicket = ticket("terminal", "terminal", 5*time.Minute, oneAccess, "device_id", "terminal_id", "access")
	// TerminalRPCTicket and FileVersionTicket are for one request with this body.
	TerminalRPCTicket = ticket("terminal-rpc", "terminal-rpc", 30*time.Second, nil, "device_id", "body_digest")
	FileVersionTicket = ticket("file-version", "file-version", 30*time.Second, nil, "device_id", "body_digest")
)

// TicketSkew is how far the clock of the issuer may be ahead of the gateway's.
const TicketSkew = 10 * time.Second

func ticket(name, audience string, ttl time.Duration, check func(Claims) error, claims ...string) Expect {
	return Expect{
		Issuer: InternalIssuer, Audience: "urn:lobehub:agent-runtime:" + audience, Purpose: "agent-runtime-" + name,
		Subject: true, Claims: claims, Check: check, MaxTTL: ttl, Skew: TicketSkew,
	}
}

func oneView(claims Claims) error {
	operation, limited := claims["operation_id"]
	if id, ok := operation.(string); limited && (!ok || id == "") {
		return errors.New("the operation is not a text")
	}
	switch claims["view"] {
	case "owner":
		return nil
	case "visitor", "workspace":
		if limited {
			return nil
		}
		return errors.New("only the owner may see more than one run")
	}
	return errors.New("there is no such view")
}

func oneAccess(claims Claims) error {
	if access := claims["access"]; access != "read" && access != "write" {
		return errors.New("the access is neither read nor write")
	}
	return nil
}

func oneOwnerKey(claims Claims) error {
	key := claims.String("owner_key")
	prefix, id, ok := strings.Cut(key, ":")
	if !ok || (prefix != "user" && prefix != "workspace") || len(id) == 0 || len(key) > 256 || strings.ContainsAny(id, "\x00\r\t\n ") {
		return errors.New("the owner_key must be user:<id> or workspace:<id>")
	}
	return nil
}
