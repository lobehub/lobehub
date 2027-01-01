package tokens

import (
	"errors"
	"time"

	"github.com/lobehub/lobehub/go/pkg/caller"
	"github.com/lobehub/lobehub/go/pkg/oidc/business"
	"github.com/lobehub/lobehub/go/pkg/oidc/provider"
	"github.com/lobehub/lobehub/go/pkg/verify"
)

// InternalIssuer is the issuer of tokens that never leave LobeHub's services.
const InternalIssuer = verify.InternalIssuer

// builtinTypes are the tokens of the open-source program, by the name that
// callers use. They have the same claims as the ones the main service signs
// itself, in src/libs/oidc-provider/issueToken.ts. A test compares the two.
func builtinTypes(d business.Deployment) map[string]business.TokenType {
	callers := []string{caller.MainService}
	signed := func(t business.TokenType) business.TokenType {
		t.Callers, t.Keys = callers, d.Keys
		return t
	}
	// Whoever takes a ticket checks it with the same definition.
	ticket := func(it verify.Expect, optional ...string) business.TokenType {
		t := business.TokenType{
			Issuer: it.Issuer, Audience: it.Audience, Purpose: it.Purpose,
			ID: true, Subject: true,
			Required: it.Claims, Optional: optional,
			TTL: it.MaxTTL, MaxTTL: it.MaxTTL,
		}
		if it.Check != nil {
			t.Check = func(_ string, claims map[string]any) error { return it.Check(claims) }
		}
		return signed(t)
	}
	return map[string]business.TokenType{
		// A call from one part of the main service to another.
		"lobe-internal-call": signed(business.TokenType{
			Purpose: "lobe-internal-call",
			TTL:     30 * time.Second, MaxTTL: 24 * time.Hour,
		}),
		// A sandbox, or a connection to the agent gateway, that acts as the user.
		"cli-sandbox": signed(business.TokenType{
			Purpose:  "cli-sandbox",
			Subject:  true,
			Optional: []string{"channel_post_operation_id", "device_exec_operation_id", "device_exec_workspace_id"},
			TTL:      5 * time.Minute, MaxTTL: 4 * time.Hour,
		}),
		// One run of an agent.
		"hetero-operation": signed(business.TokenType{
			Issuer: InternalIssuer, Audience: "urn:lobehub:hetero-operation", Purpose: "hetero-operation",
			ID: true, Subject: true,
			Required: []string{"capabilities", "operation_id"},
			Optional: []string{"device_id", "model", "provider_id", "workspace_id"},
			TTL:      4 * time.Hour, MaxTTL: 24 * time.Hour,
		}),
		// The connections of devices to the device gateway.
		"workspace-device-connect": signed(business.TokenType{
			Purpose:  "workspace-device-connect",
			Subject:  true,
			Required: []string{"workspace_id"},
			Check:    ofWorkspace,
			TTL:      4 * time.Hour, MaxTTL: 4 * time.Hour,
		}),
		"managed-device": signed(business.TokenType{
			Purpose:  "managed-device",
			Subject:  true,
			Required: []string{"device_id"},
			Optional: []string{"workspace_id"},
			Check:    ofWorkspace,
			TTL:      time.Hour, MaxTTL: 4 * time.Hour,
		}),
		"device-exec": signed(business.TokenType{
			Purpose:  "device-exec",
			ID:       true,
			Subject:  true,
			Required: []string{"device_id"},
			Optional: []string{"workspace_id", "single_use"},
			TTL:      5 * time.Minute, MaxTTL: 5 * time.Minute,
		}),
		// A colleague watches or controls the screen of one device of someone else.
		"device-stream": signed(business.TokenType{
			Purpose:  "device-stream",
			ID:       true,
			Subject:  true,
			Required: []string{"access", "device_id", "grant_id", "owner_id"},
			Optional: []string{"viewer_name"},
			TTL:      5 * time.Minute, MaxTTL: 5 * time.Minute,
		}),
		"tunnel-access": signed(business.TokenType{
			Purpose:  "tunnel-access",
			Subject:  true,
			Optional: []string{"workspace_id"},
			TTL:      10 * time.Minute, MaxTTL: 10 * time.Minute,
		}),
		// A device reports the result of one MCP call.
		"mcp-device-callback": signed(business.TokenType{
			Issuer: InternalIssuer, Audience: "urn:lobehub:mcp-device-callback", Purpose: "mcp-device-callback",
			ID: true, Subject: true,
			Required: []string{"grant"},
			Check: func(subject string, claims map[string]any) error {
				if grant, _ := claims["grant"].(map[string]any); grant["userId"] != subject {
					return errors.New("the grant is for another user")
				}
				return nil
			},
			TTL: 15 * time.Minute, MaxTTL: 15 * time.Minute,
		}),
		// What clients and devices show the gateway of Agent Runtime. The last two
		// are for single requests of the main service.
		"agent-runtime-browser":      ticket(verify.BrowserTicket, "operation_id"),
		"agent-runtime-device":       ticket(verify.DeviceTicket, "device_workspace_id"),
		"agent-runtime-terminal":     ticket(verify.TerminalTicket, "device_workspace_id", "device_grant_revision"),
		"agent-runtime-terminal-rpc": ticket(verify.TerminalRPCTicket, "device_workspace_id", "device_grant_revision", "device_owner_id"),
		"agent-runtime-file-version": ticket(verify.FileVersionTicket, "device_workspace_id", "device_grant_revision", "device_owner_id"),
		// What a page shows the API service.
		"api-ticket": ticket(verify.APITicket),
		// What the browser extension for acceptances gets for its own token. It is
		// the same as the one a reviewer signs in for.
		"acceptance-review": signed(business.TokenType{
			Header:    "at+jwt",
			Audiences: provider.IsReviewResource,
			Fixed:     map[string]any{"client_id": provider.ExtensionClientID, "scope": provider.ReviewScope},
			ID:        true, Subject: true,
			Required: []string{"aud"},
			TTL:      8 * time.Hour, MaxTTL: 8 * time.Hour,
		}),
	}
}

// ofWorkspace is for tokens that act for the workspace itself.
func ofWorkspace(subject string, claims map[string]any) error {
	if workspace, set := claims["workspace_id"]; set && workspace != subject {
		return errors.New("the subject is not the workspace")
	}
	return nil
}
