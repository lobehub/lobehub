package server

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/rsa"
	"crypto/tls"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"net"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/go-jose/go-jose/v4"

	"github.com/lobehub/lobehub/go/business"
	"github.com/lobehub/lobehub/go/caller"
	"github.com/lobehub/lobehub/go/mtls"
	"github.com/lobehub/lobehub/go/mtls/mtlstest"
)

func setEnvironment(t *testing.T, databaseURL string) {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	set, err := json.Marshal(jose.JSONWebKeySet{Keys: []jose.JSONWebKey{{Key: key, KeyID: "k", Algorithm: "RS256", Use: "sig"}}})
	if err != nil {
		t.Fatal(err)
	}
	for name, value := range map[string]string{
		"APP_URL":             "https://lobehub.test",
		"JWKS_KEY":            string(set),
		"KEY_VAULTS_SECRET":   "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=",
		"OIDC_DATABASE_URL":   databaseURL,
		"OIDC_HOST_TOKEN":     strings.Repeat("b", 32),
		"OIDC_HOST_URL":       "http://127.0.0.1:1",
		"OIDC_INTERNAL_ADDR":  "127.0.0.1:0",
		"OIDC_SERVICE_TOKENS": "lobehub=" + strings.Repeat("a", 32),
	} {
		t.Setenv(name, value)
	}
}

// The driver hides the password in its errors only when it can find it.
func TestAWrongDatabaseAddressIsNotRepeated(t *testing.T) {
	const password = "do-not-repeat"
	setEnvironment(t, "postgres://user:"+password)
	if err := run(t.Context(), business.Default()); err == nil || !strings.Contains(err.Error(), "database") || strings.Contains(err.Error(), password) {
		t.Errorf("got %v", err)
	}
}

// One port cannot tell internal requests from public ones.
func TestThePortsAreNotTheSame(t *testing.T) {
	free, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := free.Addr().String()
	_ = free.Close()
	ctx, stop := context.WithTimeout(t.Context(), 3*time.Second)
	defer stop()
	ok := http.NotFoundHandler()
	if err := serveAll(ctx, []port{{addr: addr, handler: ok}, {addr: addr, handler: ok}}, defaultTimeouts); err == nil {
		t.Error("started with one port for both")
	}
}

// A database that accepts connections and then says nothing holds the pool.
func TestStopDoesNotWaitForTheDatabase(t *testing.T) {
	silent, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = silent.Close() }()
	connected := make(chan net.Conn, 16)
	go func() {
		for {
			conn, err := silent.Accept()
			if err != nil {
				return
			}
			connected <- conn
		}
	}()
	setEnvironment(t, "postgres://user@"+silent.Addr().String()+"/db?sslmode=disable&pool_min_conns=1")
	ctx, stop := context.WithCancel(t.Context())
	defer stop()
	stopped := make(chan error, 1)
	go func() { stopped <- run(ctx, business.Default()) }()
	conn := receive(t, "connection", connected)
	defer func() { _ = conn.Close() }()
	stop()
	if err := receive(t, "stop", stopped); err != nil {
		t.Error(err)
	}
}

func TestWithoutTokensTheirPortStaysClosed(t *testing.T) {
	free := func() string {
		listener, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = listener.Close() }()
		return listener.Addr().String()
	}
	ca, dir := mtlstest.NewCA(t), t.TempDir()
	mtlstest.Write(t, dir, ca.Production(t, "oidc"), ca)
	forTokens, forCertificates := free(), free()
	_, port, _ := net.SplitHostPort(forCertificates)
	setEnvironment(t, "postgres://user@127.0.0.1:1/db")
	for name, value := range map[string]string{
		"INTERNAL_TLS_DIR": dir, "INTERNAL_TLS_PORT": port, "OIDC_HOST_TOKEN": "", "OIDC_HOST_URL": "https://main.test",
		"OIDC_INTERNAL_ADDR": forTokens, "OIDC_METRICS_ADDR": "127.0.0.1:0",
	} {
		t.Setenv(name, value)
	}
	for _, tokens := range []string{"", "lobehub=" + strings.Repeat("a", 32)} {
		t.Setenv("OIDC_SERVICE_TOKENS", tokens)
		ctx, stop := context.WithCancel(t.Context())
		stopped := make(chan error, 1)
		go func() { stopped <- run(ctx, business.Default()) }()
		reached := func(addr string) bool {
			conn, err := net.Dial("tcp", addr)
			if err == nil {
				_ = conn.Close()
			}
			return err == nil
		}
		for end := time.Now().Add(soon); !reached(forCertificates); time.Sleep(time.Millisecond) {
			if time.Now().After(end) {
				t.Fatal("the port for certificates did not open")
			}
		}
		// The port for tokens is the first to open.
		if got := reached(forTokens); got != (tokens != "") {
			t.Errorf("with the tokens %q the port for them is open: %v", tokens, got)
		}
		stop()
		if err := receive(t, "stop", stopped); err != nil {
			t.Error(err)
		}
	}
}

func TestTheHealthPortIsTheFirstAndTheLast(t *testing.T) {
	config := Config{MetricsAddr: "metrics", Addr: "tokens", TLSAddr: "certificates", PublicAddr: "public"}
	config.Credentials, _ = caller.ParseCredentials("lobehub=" + strings.Repeat("a", 32))
	var got []string
	for _, it := range portsOf(config, &Handlers{Certificate: &mtls.Certificate{}}) {
		got = append(got, fmt.Sprintf("%s %v", it.addr, it.last))
	}
	if want := "metrics true, tokens false, certificates false, public false"; strings.Join(got, ", ") != want {
		t.Errorf("got %s", got)
	}
}

func TestARenewedCertificateIsUsed(t *testing.T) {
	every := mtls.CheckEvery
	mtls.CheckEvery = 10 * time.Millisecond
	defer func() { mtls.CheckEvery = every }()
	free, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	address := free.Addr().String()
	_ = free.Close()
	_, port, _ := net.SplitHostPort(address)
	ca, dir := mtlstest.NewCA(t), t.TempDir()
	first, second := ca.Production(t, "oidc"), ca.Production(t, "oidc")
	mtlstest.Write(t, dir, first, ca)
	setEnvironment(t, "postgres://user@127.0.0.1:1/db")
	t.Setenv("INTERNAL_TLS_DIR", dir)
	t.Setenv("INTERNAL_TLS_PORT", port)
	ctx, stop := context.WithCancel(t.Context())
	defer stop()
	stopped := make(chan error, 1)
	go func() { stopped <- run(ctx, business.Default()) }()

	await := func(want mtlstest.Leaf) {
		t.Helper()
		block, _ := pem.Decode(want.Cert)
		for end := time.Now().Add(soon); ; time.Sleep(10 * time.Millisecond) {
			var shown []byte
			// Only what the server shows matters here, not whether it is trusted.
			conn, err := tls.Dial("tcp", address, &tls.Config{InsecureSkipVerify: true, VerifyConnection: func(s tls.ConnectionState) error {
				shown = s.PeerCertificates[0].Raw
				return nil
			}})
			if err == nil {
				_ = conn.Close()
			}
			if bytes.Equal(shown, block.Bytes) {
				return
			}
			if time.Now().After(end) {
				t.Fatal("the server does not show the certificate")
			}
		}
	}
	await(first)
	mtlstest.Write(t, dir, second, ca)
	await(second)
	stop()
	if err := receive(t, "stop", stopped); err != nil {
		t.Error(err)
	}
}
