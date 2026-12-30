package server

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"encoding/json"
	"net"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/go-jose/go-jose/v4"

	"github.com/lobehub/lobehub/go/pkg/oidc/business"
	"github.com/lobehub/lobehub/go/pkg/shutdown"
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
	if err := run(shutdown.New(t.Context(), shutdown.Plan{}), business.Default()); err == nil || !strings.Contains(err.Error(), "database") || strings.Contains(err.Error(), password) {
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
	if err := serveAll(shutdown.New(ctx, shutdown.Plan{}), []port{{addr, ok}, {addr, ok}}, defaultTimeouts); err == nil {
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
	go func() { stopped <- run(shutdown.New(ctx, shutdown.Plan{}), business.Default()) }()
	conn := receive(t, "connection", connected)
	defer func() { _ = conn.Close() }()
	stop()
	if err := receive(t, "stop", stopped); err != nil {
		t.Error(err)
	}
}
