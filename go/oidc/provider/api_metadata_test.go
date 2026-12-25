package provider

import (
	"encoding/json"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/lobehub/lobehub/go/business"
	"github.com/lobehub/lobehub/go/oidc/clients"
)

func apiProvider(t *testing.T, public string) *Provider {
	t.Helper()
	deployment := business.Deployment{AppURL: &url.URL{Scheme: "https", Host: "LobeHub.test:443"}}
	if public != "" {
		deployment.PublicURL = &url.URL{Scheme: "https", Host: public}
	}
	rules, err := business.Default().Rules(deployment)
	if err != nil {
		t.Fatal(err)
	}
	config := Config{Deployment: deployment}
	const other = "https://api.test/api/v1"
	return &Provider{config: config, rules: rules, resources: resources(config, map[string]business.Resource{
		other:       {Audience: other},
		"urn:other": {Audience: "urn:other", Scope: "other"},
	})}
}

func TestTheMetadataOfTheAPINamesTheAddressThatTheClientUsed(t *testing.T) {
	for _, it := range []struct{ host, public, resource, issuer string }{
		{"lobehub.test", "id.test", "https://lobehub.test/api/v1", "https://id.test"},
		{"api.test", "id.test", "https://api.test/api/v1", "https://id.test"},
		// Nobody can make it name a domain of their own.
		{"evil.test", "id.test", "https://lobehub.test/api/v1", "https://id.test"},
		{"", "id.test", "https://lobehub.test/api/v1", "https://id.test"},
		// Without a domain of its own, the service is behind the main one.
		{"api.test", "", "https://api.test/api/v1", "https://lobehub.test/oidc"},
	} {
		answer := httptest.NewRecorder()
		// The main service matches the path with a slash at the end, too.
		request := httptest.NewRequest("GET", apiMetadataPath+"/", nil)
		request.Header.Set(EntryHeader, it.host)
		apiProvider(t, it.public).Forwarded().ServeHTTP(answer, request)

		var got struct {
			Resource string   `json:"resource"`
			Servers  []string `json:"authorization_servers"`
		}
		if err := json.Unmarshal(answer.Body.Bytes(), &got); err != nil {
			t.Fatalf("%+v: %v: %s", it, err, answer.Body)
		}
		if got.Resource != it.resource || len(got.Servers) != 1 || got.Servers[0] != it.issuer {
			t.Errorf("%+v: got %+v", it, got)
		}
		if vary := strings.Join(answer.Header().Values("Vary"), ", "); vary != "Origin, Host, X-Forwarded-Host" {
			t.Errorf("Vary is %q", vary)
		}
	}
}

func TestADeploymentCanReplaceABuiltInResource(t *testing.T) {
	own := business.Resource{Audience: APIAudience, Scope: "own", TTL: time.Minute}
	p := apiProvider(t, "")
	p.resources = resources(p.config, map[string]business.Resource{APIAudience: own})
	r := &request{Provider: p, client: &clients.Client{ID: "app", Scope: "openid"}}
	if it, err := r.target(APIAudience); err != nil || it.scope != own.Scope || it.ttl != own.TTL {
		t.Errorf("got %+v, %v", it, err)
	}
}

func TestAResourceWithoutAScopeAllowsWhatTheClientMayAskFor(t *testing.T) {
	r := &request{Provider: apiProvider(t, ""), client: &clients.Client{ID: "app", Scope: "openid agent:read"}}
	for id, scope := range map[string]string{
		APIAudience:                   "openid agent:read",
		"https://lobehub.test/api/v1": "openid agent:read",
		"https://api.test/api/v1":     "openid agent:read",
		"urn:other":                   "other",
	} {
		it, err := r.target(id)
		if err != nil || it.audience != id || it.scope != scope {
			t.Errorf("%s: got %+v, %v", id, it, err)
		}
	}
	r.client.Scope = ""
	if it, err := r.target("https://api.test/api/v1"); err != nil || it.scope != "read" {
		t.Errorf("got %+v, %v", it, err)
	}
	r.config.Flags.APIScopes = true
	if it, err := r.target("https://api.test/api/v1"); err != nil || !slices.Contains(strings.Fields(it.scope), "agent:read") {
		t.Errorf("got %+v, %v", it, err)
	}
	for _, id := range []string{"https://lobehub.test/api/v1/", "https://evil.test/api/v1"} {
		if _, err := r.target(id); err == nil {
			t.Errorf("%s: accepted", id)
		}
	}
}
