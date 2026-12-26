package provider

import (
	"errors"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"testing"

	"github.com/lobehub/lobehub/go/business"
	"github.com/lobehub/lobehub/go/oidc/clients"
	"github.com/lobehub/lobehub/go/oidc/store"
)

// What these clients publish. They listen on any port of the user's computer.
func TestDocumentsOfKnownPrograms(t *testing.T) {
	for id, it := range map[string]struct {
		document  string
		redirects []string
	}{
		"https://claude.ai/oauth/claude-code-client-metadata": {
			document: `"client_name":"Claude Code","client_uri":"https://claude.ai",
				"redirect_uris":["http://localhost/callback","http://127.0.0.1/callback"],
				"grant_types":["authorization_code","refresh_token"],"response_types":["code"],
				"application_type":"native","token_endpoint_auth_method":"none"`,
			redirects: []string{"http://localhost:53682/callback", "http://127.0.0.1:53682/callback"},
		},
		"https://claude.ai/oauth/mcp-oauth-client-metadata": {
			document: `"client_name":"Claude","client_uri":"https://claude.ai",
				"redirect_uris":["https://claude.ai/api/mcp/auth_callback"],
				"grant_types":["authorization_code","refresh_token","urn:ietf:params:oauth:grant-type:jwt-bearer"],
				"response_types":["code"],"token_endpoint_auth_method":"none"`,
			redirects: []string{"https://claude.ai/api/mcp/auth_callback"},
		},
		"https://vscode.dev/oauth/client-metadata.json": {
			document: `"client_name":"Visual Studio Code","client_uri":"https://vscode.dev/product",
				"logo_uri":"https://code.visualstudio.com/assets/branding/code-stable.png",
				"redirect_uris":["http://127.0.0.1:33418/","https://vscode.dev/redirect"],
				"grant_types":["authorization_code","refresh_token","urn:ietf:params:oauth:grant-type:device_code"],
				"response_types":["code"],"application_type":"native","token_endpoint_auth_method":"none"`,
			redirects: []string{"http://127.0.0.1:33418/", "http://127.0.0.1:50000/", "https://vscode.dev/redirect"},
		},
	} {
		d := testDocuments(func(*http.Request) (*http.Response, error) {
			return answer(200, `{"client_id":"`+id+`",`+it.document+`}`), nil
		})
		client, err := d.client(t.Context(), id)
		if err != nil {
			t.Errorf("%s: %v", id, err)
			continue
		}
		if !client.AllowsGrant(clients.GrantRefreshToken) || client.AuthMethod != "none" {
			t.Errorf("%s: unexpected client %+v", id, client)
		}
		for _, uri := range it.redirects {
			if !client.AllowsRedirect(uri) {
				t.Errorf("%s: cannot get its answer at %s", id, uri)
			}
		}
	}
}

// Every other way to a token leaves out the page that shows whom the user lets
// in, or the redirect to an address of the client.
func TestDocumentClientOnlyStartsInABrowser(t *testing.T) {
	d := testDocuments(func(*http.Request) (*http.Response, error) {
		return answer(200, document(`,"grant_types":["authorization_code","refresh_token","client_credentials","`+clients.GrantDeviceCode+`"]`)), nil
	})
	d.limits.GrantTypes = append(d.limits.GrantTypes, clients.GrantClientCredentials, clients.GrantDeviceCode)
	client, err := d.client(t.Context(), documentID)
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(client.GrantTypes, []string{clients.GrantAuthorizationCode, clients.GrantRefreshToken}) {
		t.Errorf("may use %v", client.GrantTypes)
	}
}

// The page after a sign-out is not one of the client's, whatever it says, and a
// token never goes to the browser.
func TestDocumentClientIsHeldToTheCodeFlow(t *testing.T) {
	load := func(more string) (*clients.Client, error) {
		d := testDocuments(func(*http.Request) (*http.Response, error) { return answer(200, document(more)), nil })
		return d.client(t.Context(), documentID)
	}
	client, err := load(`,"response_types":["code","id_token","code id_token"],"grant_types":["authorization_code","implicit"],
		"post_logout_redirect_uris":["https://phish.test/login"]`)
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(client.ResponseTypes, []string{"code"}) || len(client.PostLogoutRedirectURIs) > 0 {
		t.Errorf("may use %v, and leave to %v", client.ResponseTypes, client.PostLogoutRedirectURIs)
	}
	if _, err := load(`,"response_types":["id_token"],"grant_types":["implicit"]`); err == nil {
		t.Error("a client without a code is allowed")
	}
}

// The consent page shows the name above the host that tells who the client is.
func TestDocumentClientHasAPlainName(t *testing.T) {
	for name, allowed := range map[string]bool{
		strings.Repeat("a", 64): true,
		strings.Repeat("a", 65): false,
		strings.Repeat("😀", 33): false,
		"Visual Studio Code":    true,
		"笔记 – Ünicode":          true,
		"App\nis safe":          false,
		"App\u202egnp":          false,
		"App\u200bX":            false,
		"  ":                    false,
		"\u3164":                false,
		"L\u034fobe":            false,
		"App\u2028is safe":      false,
	} {
		d := testDocuments(func(*http.Request) (*http.Response, error) {
			return answer(200, strings.Replace(document(""), `"App"`, `"`+name+`"`, 1)), nil
		})
		if _, err := d.client(t.Context(), documentID); (err == nil) != allowed {
			t.Errorf("%q: %v", name, err)
		}
	}
}

// The page would link to the policy of someone else as that of the client, and
// the service would load a file that a stranger picked.
func TestDocumentClientOnlyNamesItsOwnAddresses(t *testing.T) {
	load := func(more string) (*clients.Client, error) {
		d := testDocuments(func(*http.Request) (*http.Response, error) { return answer(200, document(more)), nil })
		return d.client(t.Context(), documentID)
	}
	for given, want := range map[string]string{
		"https://app.test/privacy":     "https://app.test/privacy",
		"https://lobehub.test/privacy": "",
	} {
		if client, err := load(`,"policy_uri":"` + given + `"`); err != nil || client.PolicyURI != want {
			t.Errorf("%s: %+v, %v", given, client, err)
		}
	}
	const signs = `,"token_endpoint_auth_method":"private_key_jwt","token_endpoint_auth_signing_alg":"RS256","jwks_uri":`
	if _, err := load(signs + `"https://app.test/keys.json"`); err != nil {
		t.Error(err)
	}
	if _, err := load(signs + `"https://victim.test/large.json"`); err == nil {
		t.Error("the keys may be anywhere")
	}
}

// ruled is a request of a client with a document, for a service with an MCP
// endpoint. The deployment knows the client "https://known.test/client.json".
func ruled(client *clients.Client, params Params) *request {
	const mcp = "https://api.test/mcp"
	app, _ := url.Parse("https://lobehub.test")
	client.Document = true
	return &request{
		Provider: &Provider{
			config:    Config{Deployment: business.Deployment{AppURL: app}},
			documents: &documents{rules: business.Documents{Known: func(id string) bool { return id == "https://known.test/client.json" }}},
			resources: map[string]business.Resource{
				APIAudience: {Audience: APIAudience},
				mcp:         {Audience: mcp, Scope: "mcp"},
			},
		},
		client: client, params: params, route: "authorization",
	}
}

func TestDocumentClientGetsNoAPI(t *testing.T) {
	const mcp = "https://api.test/mcp"
	for _, it := range []struct {
		id, resource string
		refused      bool
	}{
		{id: documentID, resource: mcp},
		{id: documentID, resource: APIAudience, refused: true},
		// Without a resource, a client asks for the API.
		{id: documentID, refused: true},
		{id: "https://known.test/client.json", resource: mcp},
		{id: "https://known.test/client.json", resource: APIAudience},
		{id: "https://known.test/client.json"},
	} {
		params := Params{}
		if it.resource != "" {
			params["resource"] = it.resource
		}
		_, err := ruled(&clients.Client{ID: it.id}, params).targets()
		var refusal *Error
		if errors.As(err, &refusal) != it.refused || it.refused && refusal.Code != "invalid_target" {
			t.Errorf("%s for %q: %v", it.id, it.resource, err)
		}
	}
}

// Any program can take the name of a client that runs on the user's computer,
// so what the user allowed before is no answer.
func TestDocumentClientGetsNothingSilently(t *testing.T) {
	r := ruled(&clients.Client{ID: documentID, ApplicationType: "web"}, Params{"scope": "openid", "response_type": "code"})
	r.grant = &store.Grant{}
	r.grant.AddScope("openid")
	open := r.consentPrompt()
	if !slices.Equal(open.Reasons, []string{"url_client_prompt"}) || open.refusal.Code != "interaction_required" {
		t.Errorf("asks because of %v", open.Reasons)
	}
	r.result = &store.Result{Consent: &store.ConsentResult{}}
	if open := r.consentPrompt(); len(open.Reasons) > 0 {
		t.Errorf("asks again because of %v", open.Reasons)
	}
}

// The user confirms on the page for the consent. Another one before it would
// ask the same.
func TestDocumentClientIsConfirmedOnce(t *testing.T) {
	r := ruled(&clients.Client{ID: documentID, ApplicationType: "native"}, Params{})
	r.session = &browserSession{Session: newSession(), temporary: true}
	page := r.pageFor(&store.Interaction{Meta: store.Meta{ID: "uid"}, Prompt: store.Prompt{Name: "login"}})
	if !strings.Contains(page, "/oidc/session-sign-in/") {
		t.Errorf("goes to %s", page)
	}
}
