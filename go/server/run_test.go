package server

import (
	"context"
	"net"
	"strings"
	"testing"
	"time"

	"github.com/lobehub/lobehub/go/business"
)

// The driver hides the password in its errors only when it can find it.
func TestAWrongDatabaseAddressIsNotRepeated(t *testing.T) {
	const password = "do-not-repeat"
	t.Setenv("OIDC_DATABASE_URL", "postgres://user:"+password)
	t.Setenv("OIDC_SERVICE_TOKENS", "server="+strings.Repeat("a", 32))
	if err := run(t.Context(), business.Default()); err == nil || strings.Contains(err.Error(), password) {
		t.Errorf("got %v", err)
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
	t.Setenv("OIDC_DATABASE_URL", "postgres://user@"+silent.Addr().String()+"/db?sslmode=disable&pool_min_conns=1")
	t.Setenv("OIDC_INTERNAL_ADDR", "127.0.0.1:0")
	t.Setenv("OIDC_SERVICE_TOKENS", "server="+strings.Repeat("a", 32))
	ctx, stop := context.WithCancel(t.Context())
	defer stop()
	stopped := make(chan error, 1)
	go func() { stopped <- run(ctx, business.Default()) }()
	defer func() { _ = receive(t, "connection", connected).Close() }()
	time.Sleep(100 * time.Millisecond) // until the port is open
	stop()
	if err := receive(t, "stop", stopped); err != nil {
		t.Error(err)
	}
}
