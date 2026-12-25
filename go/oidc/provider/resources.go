package provider

import (
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/lobehub/lobehub/go/business"
	"github.com/lobehub/lobehub/go/oidc/clients"
	"github.com/lobehub/lobehub/go/oidc/store"
)

// resource is a target of access tokens that this client may ask for.
type resource struct {
	id       string
	audience string
	scope    string
	ttl      time.Duration // the default when zero
}

var (
	acceptancePattern = regexp.MustCompile(`^urn:lobehub:acceptance:([\w-]{1,64})(?::([^:]+))?$`)
	sitePattern       = regexp.MustCompile(`^urn:lobehub:site:(psite_\w{12}):([^:]+)$`)
)

// matches is false for an origin with a broken escape, too.
func matches(pattern *regexp.Regexp, value string) bool {
	found := pattern.FindStringSubmatch(value)
	if found == nil {
		return false
	}
	_, err := url.PathUnescape(found[2])
	return err == nil
}

// IsReviewResource tells whether the value names what a reviewer can open: one
// acceptance or one site.
func IsReviewResource(value string) bool {
	return matches(acceptancePattern, value) || matches(sitePattern, value)
}

// defaultResource is the target when the client names none.
func defaultResource(client *clients.Client) string {
	if client != nil && client.ID == ExtensionClientID {
		return extensionResource
	}
	return APIAudience
}

// target decides what a client gets for a resource.
func (r *request) target(id string) (*resource, error) {
	switch r.client.ID {
	case ExtensionClientID:
		if id != extensionResource {
			return nil, invalidTarget("")
		}
		return &resource{id, id, extensionScope, time.Hour}, nil
	case reviewClientID:
		site := matches(sitePattern, id)
		device := r.route == "device_authorization" || r.route == "code_verification" || r.route == "device_resume" ||
			r.params.get("grant_type") == clients.GrantDeviceCode
		if !site && !matches(acceptancePattern, id) || site && device || len(r.params.list("resource")) > 1 {
			return nil, invalidTarget("")
		}
		if site {
			allowed, reason, err := r.host.AuthorizeResource(r.r.Context(), r.client.ID, id)
			if err != nil {
				return nil, err
			}
			if !allowed {
				return nil, invalidTarget(reason)
			}
		}
		return &resource{id, id, ReviewScope, 8 * time.Hour}, nil
	}
	it, ok := r.resources[id]
	if !ok || !r.mayUse(it) {
		return nil, invalidTarget("")
	}
	// What an app gets for itself is limited to its scopes everywhere: nobody has
	// consented.
	if it.Scope == "" || r.params.get("grant_type") == clients.GrantClientCredentials {
		it.Scope = r.client.Scope
	}
	if it.Scope == "" {
		// The client has no limit. What the user approves has to stay in the
		// token: one without any scope of the API is not narrowed.
		it.Scope = "read"
		if r.config.Flags.APIScopes {
			it.Scope += " " + strings.Join(apiScopes, " ")
		}
	}
	return &resource{id, it.Audience, it.Scope, it.TTL}, nil
}

// mayUse tells whether the client may ask for the resource. One that the
// deployment only knows from its document gets no tokens for the API.
func (r *request) mayUse(it business.Resource) bool {
	return !r.client.Document || it.Scope != "" || r.documents.rules.Knows(r.client.ID)
}

// targets resolves the "resource" parameter, or the default without one.
func (r *request) targets() ([]*resource, error) {
	if !r.params.has("resource") {
		r.params["resource"] = defaultResource(r.client)
	}
	var out []*resource
	for _, id := range r.params.list("resource") {
		parsed, err := url.Parse(id)
		if err != nil || parsed.Scheme == "" {
			return nil, invalidTarget("resource indicator must be an absolute URI")
		}
		if strings.Contains(id, "#") {
			return nil, invalidTarget("resource indicator must not contain a fragment component")
		}
		it, err := r.target(id)
		if err != nil {
			return nil, err
		}
		if !slices.ContainsFunc(out, func(known *resource) bool { return known.id == id }) {
			out = append(out, it)
		}
	}
	return out, nil
}

// granted returns the scopes of the resource that the grant allows and that
// are asked for.
func granted(grant *store.Grant, target *resource, asked []string) string {
	supported := strings.Fields(target.scope)
	return only(strings.Fields(grant.Resources[target.id]), func(scope string) bool {
		return slices.Contains(supported, scope) && slices.Contains(asked, scope)
	})
}

// only joins the values that a condition holds for.
func only(values []string, keep func(string) bool) string {
	var out []string
	for _, value := range values {
		if keep(value) {
			out = append(out, value)
		}
	}
	return strings.Join(out, " ")
}

func within(values, allowed []string) string {
	return only(values, func(value string) bool { return slices.Contains(allowed, value) })
}
