package server

import (
	"fmt"
	"maps"
	"net/http"
	"strings"

	"github.com/lobehub/lobehub/go/access"
	"github.com/lobehub/lobehub/go/caller"
	"github.com/lobehub/lobehub/go/oidc/connector"
	"github.com/lobehub/lobehub/go/oidc/provider"
)

// only is for methods that act for any user the caller names.
var only = []string{caller.MainService}

// callers says who may call what, on the port for tokens and on the one for
// certificates. A deployment adds its own lines in business.Slots.
var callers = access.Table{
	access.GetAccessTable: {access.AnyService},

	"lobehub.oidc.v1.ClientService/CreateClient":             only,
	"lobehub.oidc.v1.ClientService/CreateRegistrationToken":  only,
	"lobehub.oidc.v1.ClientService/DeleteClient":             only,
	"lobehub.oidc.v1.ClientService/GetClient":                only,
	"lobehub.oidc.v1.ClientService/ListClients":              only,
	"lobehub.oidc.v1.ClientService/MarkClientIssuerMigrated": only,
	"lobehub.oidc.v1.ClientService/RotateClientSecret":       only,
	"lobehub.oidc.v1.ClientService/SetClientEnabled":         only,
	"lobehub.oidc.v1.ClientService/UpdateClient":             only,

	"lobehub.oidc.v1.GrantService/ListGrants":  only,
	"lobehub.oidc.v1.GrantService/RevokeGrant": only,
	"lobehub.oidc.v1.GrantService/RevokeUser":  only,

	"lobehub.oidc.v1.InteractionService/ClearSession":                 only,
	"lobehub.oidc.v1.InteractionService/CompleteInteraction":          only,
	"lobehub.oidc.v1.InteractionService/CreatePairingCode":            only,
	"lobehub.oidc.v1.InteractionService/DescribeClient":               only,
	"lobehub.oidc.v1.InteractionService/GetAuthorizationCodeResource": only,
	"lobehub.oidc.v1.InteractionService/GetInteraction":               only,

	"lobehub.oidc.v1.TokenService/CheckToken":       {},
	"lobehub.oidc.v1.TokenService/GetInternalKeys":  {caller.MainService, "agent-runtime-gateway"},
	"lobehub.oidc.v1.TokenService/GetLoginKeys":     only,
	"lobehub.oidc.v1.TokenService/IssueToken":       only,
	"lobehub.oidc.v1.TokenService/ReportTokenUsage": only,

	// Requests of clients that the main service passes on.
	access.ForwardedLogins:            only,
	"GET " + connector.DocumentPath:   only,
	"GET " + provider.APIMetadataPath: only,
}

// withLines adds the lines of a deployment.
func withLines(slot access.Table) (access.Table, error) {
	out := maps.Clone(callers)
	for method, names := range slot {
		if _, own := out[method]; own {
			return nil, fmt.Errorf("business slot Access replaces %s", method)
		}
		out[method] = names
	}
	return out, nil
}

// byToken and byCertificate are the ways in for LobeHub's other services.
func byToken(credentials caller.Credentials) access.Door {
	return access.Door{Transport: "token", RefusedHeader: caller.RefusedHeader, Caller: func(r *http.Request) string {
		if isCall(r) {
			return credentials.Sender(r)
		}
		return credentials.Forwarder(r)
	}}
}

func byCertificate(identify func(*http.Request) string) access.Door {
	return access.Door{Transport: "mtls", RefusedHeader: caller.RefusedHeader, Caller: identify}
}

// isCall is false for a request of a client, which the main service passes on.
func isCall(r *http.Request) bool { return strings.HasPrefix(r.URL.Path, "/lobehub.") }
