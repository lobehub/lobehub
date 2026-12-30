package testredis

import (
	"context"
	"net"
	"os"
	"os/exec"
	"regexp"
	"strings"
	"testing"
	"time"
)

// Restartable always creates its own disposable, loopback-only Redis. It
// cannot target a pre-existing container or the configured integration URL.
type Restartable struct {
	id  string
	URL string
}

func docker(t testing.TB, args ...string) string {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, "docker", args...).Output()
	if err != nil {
		t.Fatalf("docker %s: %v", args[0], err)
	}
	return strings.TrimSpace(string(out))
}

func StartRestartable(t testing.TB) *Restartable {
	t.Helper()
	if os.Getenv("AGENT_RUNTIME_TEST_REDIS_RESTART") != "1" {
		t.Skip("set AGENT_RUNTIME_TEST_REDIS_RESTART=1 to run the disposable Docker AOF crash test")
	}
	if endpoint := os.Getenv("DOCKER_HOST"); endpoint != "" && !strings.HasPrefix(endpoint, "unix://") {
		t.Fatal("Docker must be local")
	}
	if !strings.HasPrefix(docker(t, "context", "inspect", "--format", "{{.Endpoints.docker.Host}}"), "unix://") {
		t.Fatal("Docker must use a local socket")
	}
	image := os.Getenv("AGENT_RUNTIME_TEST_REDIS_IMAGE")
	if image == "" {
		image = "redis:7-alpine"
	}
	id := docker(t, "run", "--detach", "--publish", "127.0.0.1::6379", image, "redis-server", "--save", "", "--appendonly", "yes", "--appendfsync", "always", "--maxmemory-policy", "noeviction")
	if !regexp.MustCompile("^[0-9a-f]{64}$").MatchString(id) {
		t.Fatal("unexpected Docker container ID")
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		if err := exec.CommandContext(ctx, "docker", "rm", "--force", "--volumes", id).Run(); err != nil {
			t.Errorf("could not remove disposable Redis: %v", err)
		}
	})
	r := &Restartable{id: id}
	r.ready(t)
	return r
}

func (r *Restartable) ready(t testing.TB) {
	t.Helper()
	address := docker(t, "port", r.id, "6379/tcp")
	host, _, err := net.SplitHostPort(address)
	if err != nil || host != "127.0.0.1" {
		t.Fatal("Redis must bind to 127.0.0.1")
	}
	for deadline := time.Now().Add(15 * time.Second); time.Now().Before(deadline); time.Sleep(100 * time.Millisecond) {
		out, err := exec.CommandContext(t.Context(), "docker", "exec", r.id, "redis-cli", "ping").Output()
		if err == nil && strings.TrimSpace(string(out)) == "PONG" {
			r.URL = "redis://" + address
			return
		}
	}
	t.Fatal("restarted Redis did not become ready")
}

func (r *Restartable) Crash(t testing.TB) {
	t.Helper()
	docker(t, "kill", "--signal", "KILL", r.id)
	docker(t, "start", r.id)
	r.ready(t)
}
