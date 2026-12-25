package provider

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"testing"
	"time"

	"github.com/lobehub/lobehub/go/business"
	"github.com/lobehub/lobehub/go/oidc/clients"
)

const documentID = "https://app.test/oauth/client.json"

type answers func(*http.Request) (*http.Response, error)

func (a answers) RoundTrip(r *http.Request) (*http.Response, error) { return a(r) }

func answer(status int, body string, header ...string) *http.Response {
	out := &http.Response{StatusCode: status, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(body))}
	for i := 0; i < len(header); i += 2 {
		out.Header.Set(header[i], header[i+1])
	}
	return out
}

func testDocuments(transport answers) *documents {
	d := newDocuments(business.Documents{
		AllowFetch:  func(id string) bool { return !strings.Contains(id, "forbidden") },
		AllowClient: func(client *clients.Client) bool { return client.Name != "Forbidden" },
	}, clients.Limits{Scopes: []string{"openid"}, GrantTypes: []string{"authorization_code", "refresh_token"}})
	d.http.Transport = transport
	return d
}

func document(more string) string {
	return fmt.Sprintf(`{"client_id":%q,"client_name":"App","redirect_uris":["https://app.test/callback"]%s}`, documentID, more)
}

func TestDocumentClient(t *testing.T) {
	requests := 0
	d := testDocuments(func(r *http.Request) (*http.Response, error) {
		requests++
		if r.URL.String() != documentID || r.Header.Get("Accept") != "application/json" {
			t.Errorf("unexpected request: %s %v", r.URL, r.Header)
		}
		return answer(200, document(`,"grant_types":["authorization_code","urn:other"],"unknown":1`)), nil
	})
	for range 2 {
		client, err := d.client(context.Background(), documentID)
		if err != nil {
			t.Fatal(err)
		}
		if !client.Document || client.AuthMethod != "none" || !client.AllowsRedirect("https://app.test/callback") ||
			strings.Join(client.GrantTypes, " ") != "authorization_code" {
			t.Errorf("unexpected client: %+v", client)
		}
	}
	if requests != 1 {
		t.Errorf("the document was loaded %d times", requests)
	}
}

// A document can say how old a sign-in may be.
func TestDocumentAboutTheSignIn(t *testing.T) {
	ask := func(document string, params Params) (*request, error) {
		d := testDocuments(func(*http.Request) (*http.Response, error) { return answer(200, document), nil })
		client, err := d.client(t.Context(), documentID)
		if err != nil {
			t.Fatal(err)
		}
		r := &request{Provider: &Provider{}, client: client, params: params}
		return r, cmp.Or(r.useDefaults(), r.checkOpenID(), r.checkMaxAge())
	}
	for _, it := range []struct {
		document, given, age, prompt string
		time                         bool
	}{
		{document: ""},
		{document: `,"default_max_age":60`, age: "60", time: true},
		{document: `,"default_max_age":60`, given: "5", age: "5", time: true},
		{document: `,"default_max_age":0`, prompt: "login", time: true},
		{document: `,"require_auth_time":true`, time: true},
	} {
		params := Params{"scope": "openid"}
		if it.given != "" {
			params["max_age"] = it.given
		}
		r, err := ask(document(it.document), params)
		if err != nil || r.params.get("max_age") != it.age || r.params.get("prompt") != it.prompt {
			t.Errorf("%+v: got %v, %v", it, r.params, err)
		}
		if got := strings.Contains(string(r.claimsRequest()), "auth_time"); got != it.time {
			t.Errorf("%+v: auth_time %v", it, got)
		}
	}
	for _, name := range []string{`"default_max_age":60`, `"require_auth_time":true`} {
		if _, err := ask(document(","+name), Params{"scope": "profile"}); err == nil {
			t.Errorf("%s: went on without openid", name)
		}
	}
}

// Such a client cannot learn that this service only keeps it signed in after
// "prompt=consent", so asking to stay signed in is enough.
func TestDocumentStaysSignedIn(t *testing.T) {
	const renews = `,"grant_types":["authorization_code","refresh_token"]`
	scopes := []string{"openid", "offline_access"}
	for name, it := range map[string]struct {
		document, prompt, scope, response string
		registered                        bool
		wantPrompt, wantScope             string
	}{
		"no prompt":           {document: renews, wantPrompt: "consent", wantScope: "openid offline_access"},
		"login":               {document: renews, prompt: "login", wantPrompt: "login consent", wantScope: "openid offline_access"},
		"consent":             {document: renews, prompt: "consent", wantPrompt: "consent", wantScope: "openid offline_access"},
		"none":                {document: renews, prompt: "none", wantPrompt: "none", wantScope: "openid"},
		"not asked for":       {document: renews, scope: "openid", wantScope: "openid"},
		"no code":             {document: renews + `,"response_types":["id_token"]`, response: "id_token", wantScope: "openid"},
		"cannot renew":        {document: `,"grant_types":["authorization_code"]`, wantScope: "openid"},
		"not in its scope":    {document: renews + `,"scope":"openid"`, wantScope: "openid"},
		"a registered client": {document: renews, registered: true, wantScope: "openid"},
	} {
		t.Run(name, func(t *testing.T) {
			d := testDocuments(func(*http.Request) (*http.Response, error) { return answer(200, document(it.document)), nil })
			d.limits.Scopes = scopes
			client, err := d.client(t.Context(), documentID)
			if err != nil {
				t.Fatal(err)
			}
			client.Document = !it.registered
			params := Params{"scope": cmp.Or(it.scope, "openid offline_access"), "response_type": cmp.Or(it.response, "code")}
			if it.prompt != "" {
				params["prompt"] = it.prompt
			}
			r := &request{Provider: &Provider{scopes: scopes}, client: client, params: params, route: "authorization"}
			if err := cmp.Or(r.useDefaults(), r.checkPrompt(), r.checkScope()); err != nil {
				t.Fatal(err)
			}
			if got := r.params.get("prompt"); got != it.wantPrompt {
				t.Errorf("prompt is %q, want %q", got, it.wantPrompt)
			}
			if got := r.params.get("scope"); got != it.wantScope {
				t.Errorf("scope is %q, want %q", got, it.wantScope)
			}
		})
	}
}

func TestDocumentRefused(t *testing.T) {
	for name, it := range map[string]struct {
		id       string
		response *http.Response
		err      error
		want     string
	}{
		"address":        {id: "https://forbidden.test/client.json", want: "fetch not allowed"},
		"long address":   {id: "https://app.test/" + strings.Repeat("a", 240), want: "fetch not allowed"},
		"connection":     {err: errors.New("refused"), want: "fetch failed"},
		"redirect":       {response: answer(302, "", "Location", "https://other.test/"), want: "fetch failed"},
		"size":           {response: answer(200, document(`,"unknown":"`+strings.Repeat("x", documentLimit)+`"`)), want: "fetch failed"},
		"syntax":         {response: answer(200, "<html>"), want: "fetch failed"},
		"kind":           {response: answer(200, "[]"), want: "not a JSON object"},
		"other id":       {response: answer(200, `{"client_id":"https://other.test/client.json"}`), want: "does not match"},
		"shared secret":  {response: answer(200, document(`,"token_endpoint_auth_method":"client_secret_post"`)), want: "shared-secret"},
		"shared secrets": {response: answer(200, document(`,"token_endpoint_auth_methods_supported":["none","client_secret_jwt"]`)), want: "shared-secret"},
		"secret":         {response: answer(200, document(`,"client_secret":"x"`)), want: "must not contain client_secret"},
		"insecure page":  {response: answer(200, document(`,"client_uri":"http://app.test"`)), want: "client_uri must be an https: URL"},
		"metadata":       {response: answer(200, document(`,"scope":"openid world"`)), want: "scope must only contain"},
		"client":         {response: answer(200, strings.Replace(document(""), "App", "Forbidden", 1)), want: "client is not allowed"},
	} {
		t.Run(name, func(t *testing.T) {
			if it.id == "" {
				it.id = documentID
			}
			d := testDocuments(func(*http.Request) (*http.Response, error) {
				if it.response == nil && it.err == nil {
					t.Error("the address must not be requested")
				}
				return it.response, it.err
			})
			_, err := d.client(context.Background(), it.id)
			refused := answerOf(err)
			if refused.Code != "invalid_client" || !refused.NoRedirect || !strings.Contains(refused.Description, it.want) {
				t.Errorf("got %+v, want %q", refused, it.want)
			}
		})
	}
}

func TestDocumentID(t *testing.T) {
	for id, want := range map[string]bool{
		documentID:                          true,
		"https://app.test/client?a=b":       true,
		"https://app.test/a..b":             true,
		"http://app.test/client":            false,
		"https://app.test":                  false,
		"https://app.test/":                 false,
		"https://app.test/?client":          false,
		"https://app.test/a/../client":      false,
		"https://app.test/a/%2E%2e/client":  false,
		"https://app.test/.":                false,
		"https://app.test/client#fragment":  false,
		"https://me@app.test/client":        false,
		"https://app.test\\@other.test/x":   false,
		"https://app.test/cli ent":          false,
		"https:///client":                   false,
		"lobehub-desktop":                   false,
		"https://app.test/client/..":        false,
		"https://app.test/.well-known/oidc": true,
	} {
		if got := isDocumentID(id); got != want {
			t.Errorf("isDocumentID(%q) = %v", id, got)
		}
	}
}

func TestDocumentKeys(t *testing.T) {
	requests := 0
	body := `{"keys":[
		{"kty":"new","kid":"a"},
		{"kty":"EC","crv":"P-256","kid":"b","x":"f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU","y":"x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0"}]}`
	d := testDocuments(func(*http.Request) (*http.Response, error) {
		requests++
		return answer(200, body, "Cache-Control", "public, max-age=600"), nil
	})
	client := &clients.Client{JWKSURI: "https://app.test/keys"}
	for range 2 {
		set, err := d.keysOf(context.Background(), client)
		if err != nil || len(set.Keys) != 1 || set.Keys[0].KeyID != "b" {
			t.Fatalf("got %+v, %v", set, err)
		}
	}
	if requests != 1 {
		t.Errorf("the keys were loaded %d times", requests)
	}
	body = "{}"
	if _, err := d.keysOf(context.Background(), &clients.Client{JWKSURI: "https://app.test/other"}); answerOf(err).Code != "invalid_client_metadata" {
		t.Errorf("unexpected error: %v", err)
	}
}

func TestMaxAge(t *testing.T) {
	soon := time.Now().Add(time.Hour).UTC().Format(http.TimeFormat)
	for name, it := range map[string]struct {
		header http.Header
		want   time.Duration
	}{
		"none":     {http.Header{}, 0},
		"max-age":  {http.Header{"Cache-Control": {"public, Max-Age = 90"}}, 90 * time.Second},
		"s-maxage": {http.Header{"Cache-Control": {"s-maxage=90"}}, 0},
		"expires":  {http.Header{"Expires": {soon}}, time.Hour},
		"too long": {http.Header{"Cache-Control": {"max-age=99999999999999999999"}}, documentMaxAge},
	} {
		if got := maxAge(it.header); (got - it.want).Abs() > 2*time.Second {
			t.Errorf("%s: got %v, want %v", name, got, it.want)
		}
	}
}

func TestOnlyPublicAddresses(t *testing.T) {
	for address, want := range map[string]bool{
		"1.1.1.1": true, "8.8.8.8": true, "172.32.0.1": true, "2606:4700::1111": true,
		"0.0.0.0": false, "10.1.2.3": false, "100.64.0.1": false, "127.0.0.1": false, "169.254.169.254": false,
		"172.16.0.1": false, "192.168.1.1": false, "224.0.0.1": false, "255.255.255.255": false,
		"::": false, "::1": false, "::ffff:127.0.0.1": false, "::ffff:1.1.1.1": true, "64:ff9b::a00:1": false,
		"fd00::1": false, "fe80::1%eth0": false, "ff02::1": false, "2002:7f00:1::": false,
	} {
		if got := isPublic(netip.MustParseAddr(address)); got != want {
			t.Errorf("isPublic(%s) = %v", address, got)
		}
	}

	inside := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { t.Error("the request arrived") }))
	defer inside.Close()
	_, err := (&http.Client{Transport: publicTransport()}).Get(inside.URL)
	if err == nil || !strings.Contains(err.Error(), "special-use") {
		t.Errorf("unexpected error: %v", err)
	}
}
