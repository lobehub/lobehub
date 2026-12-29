package provider

import "github.com/lobehub/lobehub/go/pkg/oidc/business"

const (
	apiMetadataPath = "/.well-known/oauth-protected-resource" + apiPath
	apiDocs         = "https://lobehub.com/docs/development/api/authentication"
)

// describeAPI tells the clients of the public API where to sign in (RFC 9728).
// src/libs/oidc-provider/discovery-metadata.ts says the same without this
// service. Clients know the API by one address, so whoever asks elsewhere is told
// it, too. The issuer is the one that the metadata of its own address names.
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
	return r.json(200, map[string]any{
		"authorization_servers":    []string{rules.Issuer},
		"bearer_methods_supported": []string{"header"},
		"resource":                 addressOf(r.resources, apiPath),
		"resource_documentation":   apiDocs,
		"resource_name":            "LobeHub API",
		"scopes_supported":         []string{"openid", "profile", "email", "offline_access"},
	})
}
