// Package clients describes the applications that can ask for an
// authorization.
package clients

import (
	"encoding/json"
	"net/url"
	"slices"
	"strings"
	"time"

	"golang.org/x/net/idna"
)

// The grant types.
const (
	GrantAuthorizationCode = "authorization_code"
	GrantClientCredentials = "client_credentials"
	GrantDeviceCode        = "urn:ietf:params:oauth:grant-type:device_code"
	GrantRefreshToken      = "refresh_token"
)

// Client is the metadata of RFC 7591, with its names.
type Client struct {
	ID                     string   `json:"client_id"`
	Name                   string   `json:"client_name,omitempty"`
	ApplicationType        string   `json:"application_type,omitempty"`
	GrantTypes             []string `json:"grant_types,omitempty"`
	RedirectURIs           []string `json:"redirect_uris,omitempty"`
	PostLogoutRedirectURIs []string `json:"post_logout_redirect_uris,omitempty"`
	ResponseTypes          []string `json:"response_types,omitempty"`
	// Scope limits what the client can ask for. Empty is no limit.
	Scope      string `json:"scope,omitempty"`
	AuthMethod string `json:"token_endpoint_auth_method,omitempty"`
	AuthAlg    string `json:"token_endpoint_auth_signing_alg,omitempty"`
	Secret     string `json:"client_secret,omitempty"`
	URI        string `json:"client_uri,omitempty"`
	LogoURI    string `json:"logo_uri,omitempty"`
	PolicyURI  string `json:"policy_uri,omitempty"`
	TosURI     string `json:"tos_uri,omitempty"`

	JWKS    json.RawMessage `json:"jwks,omitempty"`
	JWKSURI string          `json:"jwks_uri,omitempty"`

	// ProvesPossession is set when every token must be bound to a DPoP key.
	ProvesPossession bool `json:"dpop_bound_access_tokens,omitempty"`

	// DefaultMaxAge is the max_age of a request without one.
	DefaultMaxAge *int64 `json:"default_max_age,omitempty"`
	// RequireAuthTime is set when every ID token must say when the user signed in.
	RequireAuthTime bool `json:"require_auth_time,omitempty"`

	// OwnSignIn is set for an app with sign-in pages of its own in LobeHub.
	OwnSignIn bool `json:"-"`
	// BuiltIn is set for the clients of the deployment itself.
	BuiltIn bool `json:"-"`
	// Document is set when the id is the URL of the metadata.
	Document bool `json:"-"`
	// IssuerSetAt is when the owner of an app from the database set it up with an
	// issuer: when they created it, or when they moved it to another one.
	IssuerSetAt time.Time `json:"-"`
}

// Native tells whether the client runs on the user's device, where it cannot
// prove its identity.
func (c *Client) Native() bool { return c.ApplicationType == "native" }

func (c *Client) AllowsGrant(grantType string) bool {
	return slices.Contains(c.GrantTypes, grantType)
}

func (c *Client) AllowsResponse(responseType string) bool {
	return slices.Contains(c.ResponseTypes, responseType)
}

// AllowsRedirect compares the URI with the registered ones. The port of a
// loopback address is free for a native client (RFC 8252, section 7.3).
func (c *Client) AllowsRedirect(uri string) bool {
	if slices.Contains(c.RedirectURIs, uri) {
		return true
	}
	if !c.Native() {
		return false
	}
	asked, ok := loopback(uri)
	if !ok {
		return false
	}
	return slices.ContainsFunc(c.RedirectURIs, func(registered string) bool {
		known, ok := loopback(registered)
		return ok && known == asked
	})
}

func loopback(uri string) (string, bool) {
	u, err := url.Parse(uri)
	if err != nil || u.Scheme != "http" {
		return "", false
	}
	host := u.Hostname()
	if host != "localhost" && host != "127.0.0.1" && host != "::1" {
		return "", false
	}
	if strings.Contains(host, ":") {
		host = "[" + host + "]"
	}
	u.Host = host
	return u.String(), true
}

// AllowsOrigin tells whether a page of this origin may call the endpoints with
// the client's id.
func (c *Client) AllowsOrigin(origin string) bool {
	return slices.ContainsFunc(c.RedirectURIs, func(uri string) bool {
		u, err := url.Parse(uri)
		return err == nil && Origin(u) == origin
	})
}

// hostNames converts a host as browsers do: it takes what they take, such as an
// underscore.
var hostNames = idna.New(idna.MapForLookup(), idna.Transitional(false), idna.StrictDomainName(false), idna.CheckHyphens(false))

// Origin is the origin of a URL as browsers write it.
func Origin(u *url.URL) string {
	scheme, host := strings.ToLower(u.Scheme), strings.ToLower(u.Host)
	if name, err := hostNames.ToASCII(u.Hostname()); err == nil && !strings.Contains(name, ":") {
		host = name
		if port := u.Port(); port != "" {
			host += ":" + port
		}
	}
	switch scheme {
	case "http":
		host = strings.TrimSuffix(host, ":80")
	case "https":
		host = strings.TrimSuffix(host, ":443")
	default:
		return "null"
	}
	return scheme + "://" + host
}
