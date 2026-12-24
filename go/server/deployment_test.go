package server_test

import (
	"bufio"
	"encoding/json"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

// deployment is the main package of a closed-source build.
const deployment = `package main

import (
	"context"
	"fmt"

	"github.com/lobehub/lobehub/go/business"
	"github.com/lobehub/lobehub/go/server"
)

func main() {
	slots := business.Default()
	slots.Greeting = func(_ context.Context, name string) (string, error) {
		if name == "nobody" {
			fmt.Println("waiting")
			select {}
		}
		return "Cloud greets " + name, nil
	}
	server.Run(slots)
}
`

// TestAnotherModuleReplacesASlot builds a program outside of this module, as
// LobeHub Cloud does, so it fails when a deployment needs something that is
// internal or not exported.
func TestAnotherModuleReplacesASlot(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Windows cannot send the signals that stop the program")
	}
	db := open(t)
	binary := buildDeployment(t)

	t.Run("answers and stops", func(t *testing.T) {
		p := launch(t, binary, db.URL)
		if code := status(t, p.address+"/readyz"); code != 200 {
			t.Fatalf("/readyz: %d", code)
		}
		got, err := say(t.Context(), p.address, token, "Go")
		if err != nil {
			t.Fatal(err)
		}
		if got.GetMessage() != "Cloud greets Go" {
			t.Errorf("got %q", got.GetMessage())
		}
		p.signal(t)
		if err := p.wait(t, shutdownLimit); err != nil {
			t.Errorf("stopped with %v", err)
		}
	})

	t.Run("a second signal stops at once", func(t *testing.T) {
		p := launch(t, binary, db.URL)
		answered := make(chan error, 1)
		go func() {
			_, err := say(t.Context(), p.address, token, "nobody")
			answered <- err
		}()
		p.waiting(t, answered)
		p.signal(t)
		// The first signal is handled when the port is closed.
		for deadline := time.Now().Add(shutdownLimit); ; time.Sleep(10 * time.Millisecond) {
			conn, err := net.Dial("tcp", strings.TrimPrefix(p.address, "http://"))
			if err != nil {
				break
			}
			_ = conn.Close()
			if time.Now().After(deadline) {
				t.Fatal("still listening")
			}
		}
		p.signal(t)
		if err := p.wait(t, 3*time.Second); err == nil {
			t.Error("stopped as if the request had finished")
		}
	})
}

type process struct {
	address string
	cmd     *exec.Cmd
	exited  chan error
	stdout  *bufio.Reader
}

// launch starts the program on a free port and reads the address from its log.
func launch(t *testing.T, binary, databaseURL string) process {
	t.Helper()
	cmd := exec.Command(binary)
	cmd.Env = append(os.Environ(),
		"HELLO_INTERNAL_ADDR=127.0.0.1:0", "HELLO_DATABASE_URL="+databaseURL, "HELLO_SERVICE_TOKENS=lobehub-server="+token)
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	p := process{cmd: cmd, exited: make(chan error, 1), stdout: bufio.NewReader(stdout)}
	listening := make(chan string, 1)
	logged := make(chan struct{})
	go func() {
		defer close(logged)
		for lines := bufio.NewScanner(stderr); lines.Scan(); {
			t.Log(lines.Text())
			var entry struct{ Msg, Addr string }
			if json.Unmarshal(lines.Bytes(), &entry) == nil && entry.Msg == "listening" {
				listening <- entry.Addr
			}
		}
		p.exited <- cmd.Wait()
	}()
	t.Cleanup(func() {
		_ = cmd.Process.Kill()
		<-logged
	})
	select {
	case address := <-listening:
		p.address = "http://" + address
	case err := <-p.exited:
		t.Fatalf("exited: %v", err)
	case <-time.After(20 * time.Second):
		t.Fatal("did not start")
	}
	return p
}

// waiting returns when the program has the request that it never answers.
func (p process) waiting(t *testing.T, answered <-chan error) {
	t.Helper()
	line := make(chan string, 1)
	go func() {
		text, _ := p.stdout.ReadString('\n')
		line <- text
	}()
	select {
	case got := <-line:
		if got != "waiting\n" {
			t.Fatalf("got %q", got)
		}
	case err := <-answered:
		t.Fatalf("the request did not wait: %v", err)
	case <-time.After(shutdownLimit):
		t.Fatal("the request did not arrive")
	}
}

func (p process) signal(t *testing.T) {
	t.Helper()
	if err := p.cmd.Process.Signal(syscall.SIGTERM); err != nil {
		t.Fatal(err)
	}
}

func (p process) wait(t *testing.T, limit time.Duration) error {
	t.Helper()
	select {
	case err := <-p.exited:
		return err
	case <-time.After(limit):
		t.Fatal("did not stop")
		return nil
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
		"\nreplace github.com/lobehub/lobehub/go => " + strconv.Quote(root) + "\n"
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
