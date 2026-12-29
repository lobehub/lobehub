// Package connector describes LobeHub to the services that its users connect,
// where LobeHub is the OAuth client. Its client ID is the URL of the document
// (OAuth Client ID Metadata Document). The authorization itself is up to the
// main service.
package connector

import (
	"encoding/json"
	"net/http"
	"net/url"

	"github.com/lobehub/lobehub/go/pkg/oidc/clients"
)

// DocumentPath is where the main service has the document. It passes requests
// for it on to this service.
const DocumentPath = "/oauth/connector/client-metadata.json"

// callbackPath is where the main service takes the answer of an authorization.
const callbackPath = "/oauth/connector/callback"

// Document is the metadata of LobeHub as a client.
type Document struct {
	ClientID                string   `json:"client_id"`
	ClientName              string   `json:"client_name"`
	ClientURI               string   `json:"client_uri"`
	GrantTypes              []string `json:"grant_types"`
	LogoURI                 string   `json:"logo_uri"`
	RedirectURIs            []string `json:"redirect_uris"`
	ResponseTypes           []string `json:"response_types"`
	TokenEndpointAuthMethod string   `json:"token_endpoint_auth_method"`
}

// Describe returns the document of a deployment at app. A service that has
// loaded it knows the client by these addresses, so they must stay the same.
func Describe(app *url.URL) Document {
	origin := clients.Origin(app)
	return Document{
		ClientID:      origin + DocumentPath,
		ClientName:    "LobeHub",
		ClientURI:     origin + "/",
		GrantTypes:    []string{"authorization_code", "refresh_token"},
		LogoURI:       origin + "/app-icons/icon-192x192.png",
		RedirectURIs:  []string{origin + callbackPath},
		ResponseTypes: []string{"code"},
		// A public document cannot carry a secret.
		TokenEndpointAuthMethod: "none",
	}
}

func (d Document) ServeHTTP(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Cache-Control", "public, max-age=3600")
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(d)
}
