package provider

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path"
	"strings"
	"testing"
	"time"

	"github.com/go-jose/go-jose/v4"
	"github.com/go-jose/go-jose/v4/jwt"

	"github.com/lobehub/lobehub/go/business"
	"github.com/lobehub/lobehub/go/oidc/clients"
	"github.com/lobehub/lobehub/go/oidc/keys"
	"github.com/lobehub/lobehub/go/oidc/store"
	"github.com/lobehub/lobehub/go/testdb"
)

type anyone struct{}

func (anyone) Account(_ context.Context, id string) (*Account, error) { return &Account{ID: id}, nil }
func (anyone) AuthorizeResource(context.Context, string, string) (bool, string, error) {
	return true, "", nil
}
func (anyone) ClientAccess(context.Context, string, string) (bool, error) { return true, nil }

// A client signs in the way ChatGPT does it: it asks for offline_access without
// "prompt=consent", and proves who it is with a key of its own.
func TestDocumentClientRenewsItsAccess(t *testing.T) {
	const resource, callback = "https://api.lobehub.test/mcp", "https://app.test/callback"
	db := testdb.Open(t, "../store/grants.sql", "lobehub_oidc")
	if _, err := db.Owner.Exec(t.Context(), "INSERT INTO users (id) VALUES ('user_a')"); err != nil {
		t.Fatal(err)
	}
	_, own := signingKey(t, "own")
	key, _ := signingKey(t, "client")
	issuer := &url.URL{Scheme: "https", Host: "id.test"}

	slots := business.Default()
	slots.Resources = func() map[string]business.Resource {
		return map[string]business.Resource{resource: {Audience: resource, Scope: "mcp"}}
	}
	known := false
	slots.Documents = func() business.Documents {
		return business.Documents{
			Known:       func(string) bool { return known },
			AllowFetch:  func(string) bool { return true },
			AllowClient: func(*clients.Client) bool { return true },
		}
	}
	p, err := New(Config{
		Deployment: business.Deployment{AppURL: &url.URL{Scheme: "https", Host: "app.lobehub.test"}, PublicURL: issuer, Keys: own},
		MarketURL:  &url.URL{Scheme: "https", Host: "market.test"},
		Cookies:    keys.Keygrip{"cookie key"},
	}, store.New(db.Service(t)), anyone{}, slots)
	if err != nil {
		t.Fatal(err)
	}
	p.documents.http.Transport = answers(func(r *http.Request) (*http.Response, error) {
		if r.URL.Path == "/keys" {
			body, err := json.Marshal(jose.JSONWebKeySet{Keys: []jose.JSONWebKey{key.Public()}})
			return answer(200, string(body)), err
		}
		return answer(200, document(`,"logo_uri":"https://app.test/logo.png","grant_types":["authorization_code","refresh_token"],"response_types":["code"],
			"token_endpoint_auth_method":"private_key_jwt","token_endpoint_auth_signing_alg":"RS256","jwks_uri":"https://app.test/keys"`)), nil
	})
	service := p.Direct()
	verifier := strings.Repeat("v", 50)
	challenge := sha256.Sum256([]byte(verifier))

	// signIn answers every page until the browser is back at the client.
	signIn := func() (code string, asked []string) {
		cookies := map[string]*http.Cookie{}
		next := "/auth?" + url.Values{
			"client_id": {documentID}, "redirect_uri": {callback}, "resource": {resource}, "response_type": {"code"},
			"scope": {"openid email offline_access profile"}, "state": {"st"},
			"code_challenge": {base64.RawURLEncoding.EncodeToString(challenge[:])}, "code_challenge_method": {"S256"},
		}.Encode()
		for range 5 {
			r := httptest.NewRequest(http.MethodGet, next, nil)
			for _, cookie := range cookies {
				r.AddCookie(cookie)
			}
			w := httptest.NewRecorder()
			service.ServeHTTP(w, r)
			for _, cookie := range w.Result().Cookies() {
				cookies[cookie.Name] = cookie
			}
			to, err := url.Parse(w.Header().Get("Location"))
			if err != nil {
				t.Fatal(err)
			}
			if strings.HasPrefix(to.String(), callback) {
				if code = to.Query().Get("code"); code == "" {
					t.Fatalf("came back without a code: %s", to)
				}
				return code, asked
			}
			it, err := p.Interaction(t.Context(), Reference{UID: path.Base(to.Path)})
			if err != nil {
				t.Fatalf("%d %s: %v", w.Code, to, err)
			}
			asked = append(asked, it.Prompt.Name)
			var result store.Result
			var approved *store.Grant
			if it.Prompt.Name == "login" {
				result.Login = &store.LoginResult{AccountID: "user_a"}
			} else if approved, err = p.Approve(t.Context(), it, "user_a"); err != nil {
				t.Fatal(err)
			}
			if next, err = p.Answer(t.Context(), it, result, approved, "user_a"); err != nil {
				t.Fatal(err)
			}
		}
		t.Fatalf("the pages never end: %v", asked)
		return
	}
	token := func(form url.Values) (out struct {
		Access  string `json:"access_token"`
		Refresh string `json:"refresh_token"`
	}) {
		signer, err := jose.NewSigner(jose.SigningKey{Algorithm: jose.RS256, Key: key}, nil)
		if err != nil {
			t.Fatal(err)
		}
		assertion, err := jwt.Signed(signer).Claims(jwt.Claims{
			Issuer: documentID, Subject: documentID, Audience: jwt.Audience{issuer.String()}, ID: newID(),
			Expiry: jwt.NewNumericDate(time.Now().Add(time.Minute)),
		}).Serialize()
		if err != nil {
			t.Fatal(err)
		}
		form.Set("client_id", documentID)
		form.Set("client_assertion", assertion)
		form.Set("client_assertion_type", assertionType)
		r := httptest.NewRequest(http.MethodPost, "/token", strings.NewReader(form.Encode()))
		r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		w := httptest.NewRecorder()
		service.ServeHTTP(w, r)
		if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil || w.Code != http.StatusOK {
			t.Fatalf("%s: %d %s", form.Get("grant_type"), w.Code, w.Body)
		}
		return out
	}

	code, asked := signIn()
	if len(asked) == 0 || asked[len(asked)-1] != "consent" {
		t.Errorf("the user was asked for %v", asked)
	}
	tokens := token(url.Values{
		"grant_type": {"authorization_code"}, "code": {code}, "redirect_uri": {callback}, "code_verifier": {verifier},
	})
	for _, form := range []url.Values{{}, {"resource": {resource}}} {
		if tokens.Refresh == "" {
			t.Fatal("there is no refresh token")
		}
		form.Set("grant_type", "refresh_token")
		form.Set("refresh_token", tokens.Refresh)
		tokens = token(form)
		parsed, err := jwt.ParseSigned(tokens.Access, []jose.SignatureAlgorithm{jose.RS256})
		if err != nil {
			t.Fatal(err)
		}
		var claims jwt.Claims
		if err := parsed.UnsafeClaimsWithoutVerification(&claims); err != nil || !claims.Audience.Contains(resource) || claims.Subject != "user_a" {
			t.Errorf("renewed %+v, %v", claims, err)
		}
	}

	for logo, isKnown := range map[string]bool{"": false, "https://app.test/logo.png": true} {
		known = isKnown
		if shown, err := p.Describe(t.Context(), documentID); err != nil || shown.Name != "App" || shown.LogoURI != logo {
			t.Errorf("known %v: the pages show %+v, %v", isKnown, shown, err)
		}
	}

	// Access lasts beyond this visit, so what the user allowed before is no answer.
	if _, asked := signIn(); asked[len(asked)-1] != "consent" {
		t.Errorf("the second time, the user was asked for %v", asked)
	}
}
