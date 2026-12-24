package server_test

import (
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"
)

// deployment is the main package of a closed-source build.
const deployment = `package main

import (
	"context"

	"github.com/lobehub/lobehub/go/business"
	"github.com/lobehub/lobehub/go/server"
)

func main() {
	slots := business.Default()
	slots.Greeting = func(_ context.Context, name string) (string, error) {
		return "Cloud greets " + name, nil
	}
	server.Run(slots)
}
`

// TestAnotherModuleReplacesASlot builds a program outside of this module, as
// LobeHub Cloud does, so it fails when a deployment needs something that is
// internal or not exported.
func TestAnotherModuleReplacesASlot(t *testing.T) {
	db := open(t)
	binary := buildDeployment(t)
	address := freeAddress(t)
	cmd := exec.Command(binary)
	cmd.Env = append(os.Environ(),
		"OIDC_INTERNAL_ADDR="+address, "OIDC_DATABASE_URL="+db.URL, "OIDC_SERVICE_TOKENS=lobehub-server="+token)
	var logs strings.Builder
	cmd.Stderr = &logs
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	exited := make(chan error, 1)
	go func() { exited <- cmd.Wait() }()
	t.Cleanup(func() { _ = cmd.Process.Kill() })

	for deadline := time.Now().Add(20 * time.Second); ; time.Sleep(50 * time.Millisecond) {
		if r, err := http.Get("http://" + address + "/readyz"); err == nil {
			_ = r.Body.Close()
			if r.StatusCode == 200 {
				break
			}
		}
		select {
		case err := <-exited:
			t.Fatalf("exited: %v\n%s", err, &logs)
		default:
		}
		if time.Now().After(deadline) {
			t.Fatal("not ready in time")
		}
	}

	got, err := say(t.Context(), "http://"+address, token, "Go")
	if err != nil {
		t.Fatal(err)
	}
	if got.GetMessage() != "Cloud greets Go" {
		t.Errorf("got %q", got.GetMessage())
	}

	if err := cmd.Process.Signal(syscall.SIGTERM); err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-exited:
		if err != nil {
			t.Errorf("stopped with %v\n%s", err, &logs)
		}
	case <-time.After(shutdownLimit):
		t.Error("did not stop")
	}
}

const shutdownLimit = 15 * time.Second

func buildDeployment(t *testing.T) string {
	t.Helper()
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	root, err := filepath.Abs("..")
	check(err)
	mod, err := os.ReadFile("../go.mod")
	check(err)
	sum, err := os.ReadFile("../go.sum")
	check(err)

	// The same versions as this module, so nothing has to be downloaded.
	const name = "module github.com/lobehub/lobehub/go\n"
	if !strings.HasPrefix(string(mod), name) {
		t.Fatal("go.mod starts with something else")
	}
	text := "module example.com/deployment\n" + strings.TrimPrefix(string(mod), name) +
		"\nrequire github.com/lobehub/lobehub/go v0.0.0\n" +
		"\nreplace github.com/lobehub/lobehub/go => " + root + "\n"
	dir := t.TempDir()
	check(os.WriteFile(filepath.Join(dir, "go.mod"), []byte(text), 0o600))
	check(os.WriteFile(filepath.Join(dir, "go.sum"), sum, 0o600))
	check(os.WriteFile(filepath.Join(dir, "main.go"), []byte(deployment), 0o600))

	binary := filepath.Join(dir, "deployment")
	cmd := exec.CommandContext(t.Context(), "go", "build", "-mod=mod", "-o", binary, ".")
	cmd.Dir = dir
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("%v\n%s", err, out)
	}
	return binary
}

func freeAddress(t *testing.T) string {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = l.Close() }()
	return l.Addr().String()
}
