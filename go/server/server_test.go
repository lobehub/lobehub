package server_test

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"connectrpc.com/connect"
	"github.com/go-jose/go-jose/v4"

	"github.com/lobehub/lobehub/go/business"
	oidcv1 "github.com/lobehub/lobehub/go/gen/lobehub/oidc/v1"
	"github.com/lobehub/lobehub/go/gen/lobehub/oidc/v1/oidcv1connect"
	"github.com/lobehub/lobehub/go/server"
	"github.com/lobehub/lobehub/go/testdb"
)

const token = "test-token-of-the-lobehub-server"

var signingKeys = sync.OnceValue(func() string {
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		panic(err)
	}
	set, err := json.Marshal(jose.JSONWebKeySet{Keys: []jose.JSONWebKey{{Key: key, KeyID: "k", Algorithm: "RS256", Use: "sig"}}})
	if err != nil {
		panic(err)
	}
	return string(set)
})

// environment is a complete configuration.
func environment(databaseURL string) map[string]string {
	return map[string]string{
		"APP_URL":             "https://lobehub.test",
		"DATABASE_URL":        databaseURL,
		"JWKS_KEY":            signingKeys(),
		"KEY_VAULTS_SECRET":   "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=",
		"OIDC_HOST_TOKEN":     "test-token-of-the-oidc-service!!",
		"OIDC_HOST_URL":       "http://127.0.0.1:1/api/oidc-host",
		"OIDC_SERVICE_TOKENS": "lobehub=" + token,
	}
}

func configure(env map[string]string) (server.Config, error) {
	return server.ConfigFromEnv(func(name string) string { return env[name] })
}

func open(t *testing.T) testdb.DB {
	t.Helper()
	return testdb.Open(t, "../oidc/store/grants.sql", "lobehub_oidc")
}

func start(t *testing.T, db testdb.DB) (address string, closeDB func()) {
	t.Helper()
	config, err := configure(environment(db.URL))
	if err != nil {
		t.Fatal(err)
	}
	pool := db.Service(t)
	handlers, err := server.New(business.Default(), config, pool)
	if err != nil {
		t.Fatal(err)
	}
	s := httptest.NewServer(handlers.Internal)
	t.Cleanup(s.Close)
	return s.URL, pool.Close
}

func describe(ctx context.Context, address, token, client string) (*oidcv1.DescribeClientResponse, error) {
	authorize := connect.UnaryInterceptorFunc(func(next connect.UnaryFunc) connect.UnaryFunc {
		return func(ctx context.Context, r connect.AnyRequest) (connect.AnyResponse, error) {
			r.Header().Set("Authorization", "Bearer "+token)
			return next(ctx, r)
		}
	})
	interactions := oidcv1connect.NewInteractionServiceClient(http.DefaultClient, address, connect.WithInterceptors(authorize))
	return interactions.DescribeClient(ctx, &oidcv1.DescribeClientRequest{ClientId: client})
}

func status(t *testing.T, url string) int {
	t.Helper()
	r, err := http.Get(url)
	if err != nil {
		t.Fatal(err)
	}
	_ = r.Body.Close()
	return r.StatusCode
}

func TestInternalPort(t *testing.T) {
	address, closeDB := start(t, open(t))

	got, err := describe(t.Context(), address, token, "lobehub-desktop")
	if err != nil || !got.GetClient().GetBuiltIn() {
		t.Errorf("got %v, %v", got, err)
	}
	if _, err := describe(t.Context(), address, token, "lca_unknown"); connect.CodeOf(err) != connect.CodeNotFound {
		t.Errorf("unknown client: %v", err)
	}
	if _, err := describe(t.Context(), address, "wrong", "lobehub-desktop"); connect.CodeOf(err) != connect.CodeUnauthenticated {
		t.Errorf("wrong token: %v", err)
	}
	for path, want := range map[string]int{"/healthz": 200, "/readyz": 200, "/oidc/jwks": 401, "/lobehub.unknown": 401} {
		if code := status(t, address+path); code != want {
			t.Errorf("%s: %d, want %d", path, code, want)
		}
	}

	closeDB()
	_, err = describe(t.Context(), address, token, "lca_unknown")
	if connect.CodeOf(err) != connect.CodeUnavailable || strings.Contains(err.Error(), "pool") {
		t.Errorf("without a database: %v", err)
	}
	if code := status(t, address+"/readyz"); code != http.StatusServiceUnavailable {
		t.Errorf("/readyz without a database: %d", code)
	}
	if code := status(t, address+"/healthz"); code != 200 {
		t.Errorf("/healthz without a database: %d", code)
	}
}

func TestTheOwnDomainHasNoPages(t *testing.T) {
	db := open(t)
	env := environment(db.URL)
	env["OIDC_PUBLIC_ADDR"], env["OIDC_PUBLIC_URL"] = "127.0.0.1:0", "https://id.test"
	config, err := configure(env)
	if err != nil {
		t.Fatal(err)
	}
	handlers, err := server.New(business.Default(), config, db.Service(t))
	if err != nil {
		t.Fatal(err)
	}
	s := httptest.NewServer(handlers.Public)
	defer s.Close()
	for path, want := range map[string]int{"/": 404, "/readyz": 404, "/healthz": 200} {
		if got := status(t, s.URL+path); got != want {
			t.Errorf("%s: %d", path, got)
		}
	}
}

// The page for the code of a device sets a cookie and sends its form to the
// issuer's domain. A link to another domain of LobeHub would lose the cookie.
func TestADeviceIsSentToTheDomainOfItsForm(t *testing.T) {
	db := open(t)
	env := environment(db.URL)
	env["OIDC_PUBLIC_ADDR"], env["OIDC_PUBLIC_URL"] = "127.0.0.1:0", "https://id.test"
	env["OIDC_ISSUER_ORIGIN"] = "https://issuer.test"
	config, err := configure(env)
	if err != nil {
		t.Fatal(err)
	}
	handlers, err := server.New(business.Default(), config, db.Service(t))
	if err != nil {
		t.Fatal(err)
	}
	w := httptest.NewRecorder()
	r := httptest.NewRequest(http.MethodPost, "/device/auth", strings.NewReader("client_id=lobehub-cli&scope=openid"))
	r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	handlers.Public.ServeHTTP(w, r)
	var answer struct {
		Page string `json:"verification_uri"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &answer); err != nil {
		t.Fatal(err)
	}
	if answer.Page != "https://issuer.test/oidc/device" {
		t.Errorf("got %d %s", w.Code, w.Body)
	}
}

func TestTheServiceMayOnlyDoWhatItIsGranted(t *testing.T) {
	pool := open(t).Service(t)
	for _, sql := range []string{
		"SELECT id FROM users",
		"DELETE FROM api_keys",
		"DROP TABLE oidc_clients",
	} {
		if _, err := pool.Exec(t.Context(), sql); err == nil || !strings.Contains(err.Error(), "42501") {
			t.Errorf("%s: %v", sql, err)
		}
	}
}

func TestASlotThatIsNotSetStopsTheStart(t *testing.T) {
	if _, err := server.New(business.Slots{}, server.Config{}, nil); err == nil {
		t.Fatal("started")
	}
}
