package provider

import (
	"maps"
	"net/url"
	"slices"

	"github.com/lobehub/lobehub/go/pkg/oidc/business"
	"github.com/lobehub/lobehub/go/pkg/oidc/clients"
)

// Clients and resources of LobeHub that have rules of their own. The names are
// shared with packages/const/src/acceptanceReview.ts and desktop.ts, and the
// comparison with Node fails when they differ.
const (
	APIAudience = "urn:lobehub:chat"

	desktopClientID   = "lobehub-desktop"
	lobotClientID     = "lobot-desktop"
	cliClientID       = "lobehub-cli"
	reviewClientID    = "lobehub-acceptance"
	ExtensionClientID = "lobehub-acceptance-extension"

	extensionID       = "fjgpjfdackkmgdldjiebkhkdacbibhnb"
	extensionResource = "urn:lobehub:acceptance-extension"
	extensionScope    = "acceptance:extension"
	ReviewScope       = "acceptance:review"

	// The MCP endpoint of the main service (src/libs/oidc-provider/mcpEndpoint.ts).
	mcpPath  = "/mcp"
	mcpScope = "mcp"

	// The public API of the main service, which clients may name by its address.
	apiPath = "/api/v1"
)

// apiScopes are the scopes of LobeHub's public API that an app may ask for.
var apiScopes = []string{
	"agent:read",
	"agent:write",
	"agent:credential:write",
	"agent:transfer",
	"eval:read",
	"eval:write",
	"chat:read",
	"chat:write",
	"model:invoke",
	"model:read",
	"model:write",
	"file:read",
	"file:write",
	"knowledge:read",
	"knowledge:write",
	"generation:read",
	"generation:write",
	"project:read",
	"project:write",
	"widget:read",
	"widget:write",
	"widget:publish",
	"dashboard:read",
	"dashboard:write",
	"artifact:publish",
	"document:read",
	"document:write",
	"mcp:read",
	"mcp:write",
	"tool:invoke",
	"oauth_app:read",
	"oauth_app:write",
	"trash:read",
	"trash:write",
	"share:read",
	"share:write",
	"usage:read",
	"workspace:read",
	"workspace:write",
	"user:read",
	"user:write",
	"run:read",
	"run:write",
	"device:read",
	"device:operate",
	"bot:read",
	"bot:write",
}

// resources are the targets of access tokens. A deployment may add more, and
// replace one that has the same id. Clients know the API and the MCP endpoint by
// one address each, so one that a deployment names takes the place of the usual
// one.
func resources(config Config, more map[string]business.Resource) map[string]business.Resource {
	app := clients.Origin(config.Deployment.AppURL)
	api, mcp := app+apiPath, app+mcpPath
	out := map[string]business.Resource{APIAudience: {Audience: APIAudience}}
	if addressOf(more, apiPath) == "" {
		out[api] = business.Resource{Audience: api}
	}
	if addressOf(more, mcpPath) == "" {
		out[mcp] = business.Resource{Audience: mcp, Scope: mcpScope}
	}
	maps.Copy(out, more)
	return out
}

// addressOf returns the first resource with this path in its address.
func addressOf(resources map[string]business.Resource, path string) string {
	for _, id := range slices.Sorted(maps.Keys(resources)) {
		if it, err := url.Parse(id); err == nil && it.Path == path {
			return id
		}
	}
	return ""
}

func supportedScopes(flags Flags) []string {
	out := []string{"openid", "profile", "email", "offline_access", ReviewScope, extensionScope}
	if flags.APIScopes {
		out = append(out, apiScopes...)
	}
	return out
}

const (
	logo       = "https://hub-apac-1.lobeobjects.space/lobehub-desktop-icon.png"
	mobileLogo = "https://hub-apac-1.lobeobjects.space/docs/73f69adfa1b802a0e250f6ff9d62f70b.png"
)

func builtinClients(config Config) []clients.Client {
	app := clients.Origin(config.Deployment.AppURL)
	market := clients.Origin(config.MarketURL)
	// LobeHub Cloud answers on two domains, and a user starts on either.
	desktopOrigins := []string{app}
	if cloud := []string{"https://app.lobehub.com", "https://lobehub.com"}; app == cloud[0] || app == cloud[1] {
		desktopOrigins = cloud
	}
	at := func(origins []string, path string) []string {
		var out []string
		for _, origin := range origins {
			out = append(out, origin+path)
		}
		return out
	}
	login := []string{clients.GrantAuthorizationCode, clients.GrantRefreshToken}
	code := []string{"code"}
	return []clients.Client{
		{
			ID:                     desktopClientID,
			Name:                   "LobeHub Desktop",
			ApplicationType:        "web",
			GrantTypes:             login,
			LogoURI:                logo,
			PostLogoutRedirectURIs: at(append(desktopOrigins, "http://localhost:3210"), "/oauth/logout"),
			RedirectURIs:           at(append(desktopOrigins, "http://localhost:3210"), "/oidc/callback/desktop"),
			ResponseTypes:          code,
			AuthMethod:             "none",
		},
		{
			ID:              "lobehub-mobile",
			Name:            "LobeHub Mobile",
			ApplicationType: "native",
			GrantTypes:      login,
			LogoURI:         mobileLogo,
			RedirectURIs:    []string{"com.lobehub.app://auth/callback"},
			ResponseTypes:   code,
			AuthMethod:      "none",
		},
		{
			ID:              cliClientID,
			Name:            "LobeHub CLI",
			ApplicationType: "native",
			GrantTypes:      []string{clients.GrantDeviceCode, clients.GrantRefreshToken},
			LogoURI:         logo,
			AuthMethod:      "none",
		},
		{
			ID:              reviewClientID,
			Name:            "LobeHub Acceptance",
			ApplicationType: "web",
			GrantTypes:      []string{clients.GrantDeviceCode, clients.GrantAuthorizationCode},
			Scope:           ReviewScope,
			LogoURI:         logo,
			RedirectURIs:    []string{app + "/oidc/acceptance/callback"},
			ResponseTypes:   code,
			AuthMethod:      "none",
		},
		{
			ID:              ExtensionClientID,
			Name:            "LobeHub Acceptance Extension",
			ApplicationType: "web",
			GrantTypes:      login,
			LogoURI:         logo,
			RedirectURIs:    []string{"https://" + extensionID + ".chromiumapp.org/oidc"},
			ResponseTypes:   code,
			Scope:           "openid profile offline_access " + extensionScope,
			AuthMethod:      "none",
		},
		{
			ID:                     "lobehub-market",
			Name:                   "LobeHub Marketplace",
			ApplicationType:        "web",
			GrantTypes:             login,
			LogoURI:                logo,
			PostLogoutRedirectURIs: at([]string{market, "http://localhost:8787"}, "/lobehub-oidc/logout"),
			RedirectURIs:           at([]string{market, "http://localhost:8787"}, "/lobehub-oidc/consent/callback"),
			ResponseTypes:          code,
			AuthMethod:             "none",
		},
	}
}
