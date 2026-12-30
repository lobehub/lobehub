// Package testredis supplies a local Redis for integration tests. Each fixture
// still uses a random deployment so a reused test server never needs FLUSHDB.
package testredis

import (
	"net"
	"net/url"
	"os"
	"os/exec"
	"testing"
	"time"
)

func URL(t testing.TB) string {
	t.Helper()
	if endpoint := os.Getenv("GO_TEST_REDIS_URL"); endpoint != "" {
		u, err := url.Parse(endpoint)
		if err != nil || u.Hostname() != "localhost" && !net.ParseIP(u.Hostname()).IsLoopback() {
			t.Fatal("GO_TEST_REDIS_URL must use a disposable loopback Redis")
		}
		return endpoint
	}
	binary, err := exec.LookPath("redis-server")
	if err != nil {
		t.Skip("set GO_TEST_REDIS_URL to a disposable loopback Redis or install redis-server for this integration test")
	}
	sock, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := sock.Addr().String()
	_, port, _ := net.SplitHostPort(addr)
	sock.Close()
	cmd := exec.Command(binary, "--bind", "127.0.0.1", "--port", port, "--dir", t.TempDir(), "--save", "", "--appendonly", "yes", "--appendfsync", "always", "--maxmemory-policy", "noeviction")
	if err = cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = cmd.Process.Kill(); _ = cmd.Wait() })
	for deadline := time.Now().Add(3 * time.Second); time.Now().Before(deadline); time.Sleep(10 * time.Millisecond) {
		if c, err := net.DialTimeout("tcp", addr, 100*time.Millisecond); err == nil {
			c.Close()
			return "redis://" + addr
		}
	}
	t.Fatal("test Redis did not become ready")
	return ""
}
