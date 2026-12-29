package server_test

import (
	"crypto/tls"
	"crypto/x509"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/types/known/structpb"

	"github.com/lobehub/lobehub/go/business"
	"github.com/lobehub/lobehub/go/caller"
	oidcv1 "github.com/lobehub/lobehub/go/gen/lobehub/oidc/v1"
	"github.com/lobehub/lobehub/go/gen/lobehub/oidc/v1/oidcv1connect"
	"github.com/lobehub/lobehub/go/mtls"
	"github.com/lobehub/lobehub/go/mtls/mtlstest"
	"github.com/lobehub/lobehub/go/server"
)

// certified is a client that shows a certificate and no token.
func certified(t *testing.T, leaf mtlstest.Leaf, root *mtlstest.CA) *http.Client {
	t.Helper()
	dir := t.TempDir()
	mtlstest.Write(t, dir, leaf, root)
	certificate, err := mtls.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	return &http.Client{Transport: certificate.Transport()}
}

func send(t *testing.T, client *http.Client, url string, headers map[string]string) (int, http.Header) {
	t.Helper()
	r, err := http.NewRequest(http.MethodGet, url, nil)
	if err != nil {
		t.Fatal(err)
	}
	for name, value := range headers {
		r.Header.Set(name, value)
	}
	answer, err := client.Do(r)
	if err != nil {
		return 0, nil
	}
	_ = answer.Body.Close()
	return answer.StatusCode, answer.Header
}

// serveCertified returns the address of the port for certificates.
func serveCertified(t *testing.T, handlers *server.Handlers) string {
	t.Helper()
	plain, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	s := &http.Server{Handler: handlers.Certified}
	go func() { _ = s.Serve(handlers.Certificate.Listener(plain)) }()
	t.Cleanup(func() { _ = s.Close() })
	_, port, _ := net.SplitHostPort(plain.Addr().String())
	return "https://localhost:" + port
}

func TestThePortForCertificates(t *testing.T) {
	ca, dir := mtlstest.NewCA(t), t.TempDir()
	mtlstest.Write(t, dir, ca.Production(t, "oidc"), ca)
	db := open(t)
	env := environment(db.URL)
	env["INTERNAL_TLS_DIR"] = dir
	config, err := configure(env)
	if err != nil {
		t.Fatal(err)
	}
	handlers, err := server.New(business.Default(), config, db.Service(t))
	if err != nil {
		t.Fatal(err)
	}
	address := serveCertified(t, handlers)

	main, market := certified(t, ca.Production(t, "lobehub"), ca), certified(t, ca.Production(t, "market"), ca)
	staging := certified(t, ca.Issue(t, time.Now().Add(time.Hour), "spiffe://staging.lobehub.internal/lobehub"), ca)

	claims, err := structpb.NewStruct(map[string]any{"device_id": "device-1"})
	if err != nil {
		t.Fatal(err)
	}
	// The rules of who may do what are the same as with tokens.
	for client, want := range map[*http.Client]connect.Code{main: 0, market: connect.CodePermissionDenied, staging: connect.CodeUnauthenticated} {
		_, err := oidcv1connect.NewTokenServiceClient(client, address).IssueToken(t.Context(), &oidcv1.IssueTokenRequest{Type: "device-exec", Subject: "user_a", Claims: claims})
		if want == 0 && err != nil || want != 0 && connect.CodeOf(err) != want {
			t.Errorf("got %v, want %v", err, want)
		}
	}

	if code, _ := send(t, main, address+"/oidc/jwks", nil); code != http.StatusOK {
		t.Errorf("a request that the main service passes on: %d", code)
	}
	// What a request says about its sender does not count.
	forged := map[string]string{
		"Authorization": "Bearer " + token, caller.CredentialHeader: token,
		"X-Forwarded-Client-Cert": "URI=spiffe://production.lobehub.internal/lobehub",
	}
	for client, want := range map[*http.Client]int{market: http.StatusForbidden, staging: http.StatusUnauthorized} {
		if code, header := send(t, client, address+"/oidc/jwks", forged); code != want || header.Get("X-Lobe-Oidc-Refused") == "" {
			t.Errorf("another service with the token of the main service: %d, want %d", code, want)
		}
	}
	if code, _ := send(t, staging, address+"/lobehub.oidc.v1.TokenService/GetInternalKeys", forged); code != http.StatusUnauthorized {
		t.Errorf("staging with a token: %d", code)
	}
	roots := x509.NewCertPool()
	roots.AppendCertsFromPEM(ca.PEM)
	nobody := &http.Client{Transport: &http.Transport{TLSClientConfig: &tls.Config{RootCAs: roots}}}
	if code, _ := send(t, nobody, address+"/oidc/jwks", forged); code != 0 {
		t.Errorf("a token without a certificate: %d", code)
	}

	w := httptest.NewRecorder()
	handlers.Metrics.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/metrics", nil))
	raw, _ := io.ReadAll(w.Body)
	for _, want := range []string{
		`lobehub_internal_requests_total{caller="lobehub",method="/oidc/*",outcome="accepted",transport="mtls"} 1`,
		`lobehub_internal_requests_total{caller="lobehub",method="lobehub.oidc.v1.TokenService/IssueToken",outcome="accepted",transport="mtls"} 1`,
		`lobehub_internal_requests_total{caller="market",method="lobehub.oidc.v1.TokenService/IssueToken",outcome="refused",transport="mtls"} 1`,
		`lobehub_internal_requests_total{caller="",method="/oidc/*",outcome="refused",transport="mtls"} 1`,
		"lobehub_internal_tls_reload_failures_total 0",
		"lobehub_internal_tls_not_after_seconds ",
	} {
		if !strings.Contains(string(raw), "\n"+want) {
			t.Errorf("no %s in\n%s", want, raw)
		}
	}
}

func TestWhatACertificateReplaces(t *testing.T) {
	for name, test := range map[string]struct {
		change map[string]string
		ok     bool
	}{
		"nothing":                            {nil, true},
		"no tokens":                          {map[string]string{"OIDC_SERVICE_TOKENS": ""}, false},
		"no token for the host":              {map[string]string{"OIDC_HOST_TOKEN": ""}, false},
		"the same over https":                {map[string]string{"OIDC_HOST_TOKEN": "", "OIDC_HOST_URL": "https://main"}, false},
		"certificate only":                   {map[string]string{"INTERNAL_TLS_DIR": "/tls", "OIDC_SERVICE_TOKENS": "", "OIDC_HOST_TOKEN": "", "OIDC_HOST_URL": "https://main", "OIDC_METRICS_ADDR": ":9090"}, true},
		"no port for the health checks":      {map[string]string{"INTERNAL_TLS_DIR": "/tls", "OIDC_SERVICE_TOKENS": "", "OIDC_HOST_TOKEN": "", "OIDC_HOST_URL": "https://main"}, false},
		"certificate, but a host over http":  {map[string]string{"INTERNAL_TLS_DIR": "/tls", "OIDC_HOST_TOKEN": ""}, false},
		"certificate and a broken token":     {map[string]string{"INTERNAL_TLS_DIR": "/tls", "OIDC_SERVICE_TOKENS": "lobehub=short"}, false},
		"certificate and a port that is not": {map[string]string{"INTERNAL_TLS_DIR": "/tls", "INTERNAL_TLS_PORT": "x"}, false},
	} {
		env := environment("postgres://unused")
		for name, value := range test.change {
			env[name] = value
		}
		config, err := configure(env)
		if (err == nil) != test.ok {
			t.Errorf("%s: %v", name, err)
		}
		if test.ok && (config.HostToken == "") != strings.HasPrefix(env["OIDC_HOST_URL"], "https") {
			t.Errorf("%s: the token for the host is %q", name, config.HostToken)
		}
	}
}

func TestACertificateThatCannotBeReadStopsTheStart(t *testing.T) {
	env := environment("postgres://unused")
	env["INTERNAL_TLS_DIR"] = t.TempDir()
	config, err := configure(env)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := server.New(business.Default(), config, nil); err == nil || !strings.Contains(err.Error(), "INTERNAL_TLS_DIR") {
		t.Errorf("got %v", err)
	}
}

// Kubernetes has no certificate to show.
func TestHealthIsAnsweredWhereTheMetricsAre(t *testing.T) {
	db := open(t)
	config, err := configure(environment(db.URL))
	if err != nil {
		t.Fatal(err)
	}
	pool := db.Service(t)
	handlers, err := server.New(business.Default(), config, pool)
	if err != nil {
		t.Fatal(err)
	}
	s := httptest.NewServer(handlers.Metrics)
	defer s.Close()
	expect := func(want map[string]int) {
		t.Helper()
		for path, code := range want {
			if got := status(t, s.URL+path); got != code {
				t.Errorf("%s: %d, want %d", path, got, code)
			}
		}
	}
	expect(map[string]int{"/healthz": 200, "/readyz": 200, "/metrics": 200, "/oidc/jwks": 404})
	pool.Close()
	expect(map[string]int{"/healthz": 200, "/readyz": 503})
}
