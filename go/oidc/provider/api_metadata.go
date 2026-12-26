package provider

import (
	"net/url"

	"github.com/lobehub/lobehub/go/business"
	"github.com/lobehub/lobehub/go/oidc/clients"
)

const (
	apiMetadataPath = "/.well-known/oauth-protected-resource" + apiPath
	apiDocs         = "https://lobehub.com/docs/development/api/authentication"
)

// describeAPI tells the clients of the public API where to sign in (RFC 9728).
// src/libs/oidc-provider/discovery-metadata.ts says the same without this
// service. The issuer is the one that the metadata of its own address names.
func (r *request) describeAPI() error {
	entry := r.entry
	if public := r.config.Deployment.PublicURL; public != nil {
		entry = business.Entry{Host: public.Host}
	}
	rules, err := r.rules.ForNewGrant(r.r.Context(), entry, nil)
	if err != nil {
		return err
	}
	r.w.Header().Set("Cache-Control", "public, max-age=3600")
	r.w.Header().Add("Vary", "Host, X-Forwarded-Host")
	return r.json(200, map[string]any{
		"authorization_servers":    []string{rules.Issuer},
		"bearer_methods_supported": []string{"header"},
		"resource":                 r.apiAddress(),
		"resource_documentation":   apiDocs,
		"resource_name":            "LobeHub API",
		"scopes_supported":         []string{"openid", "profile", "email", "offline_access"},
	})
}

// apiAddress is the address of the API on the domain that the client used, as
// long as it is one of the API's. A client only trusts metadata of the address
// that it knows.
func (r *request) apiAddress() string {
	for id := range r.resources {
		if it, err := url.Parse(id); err == nil && it.Host == r.entry.Host && it.Path == apiPath {
			return id
		}
	}
	return clients.Origin(r.config.Deployment.AppURL) + apiPath
}
