package server_test

import (
	"bufio"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/lobehub/lobehub/go/pkg/caller"
	"github.com/lobehub/lobehub/go/pkg/oidc/connector"
	"github.com/lobehub/lobehub/go/pkg/shutdown"
)

// deployment is the main package of a closed-source build.
const deployment = `package main

import (
	"fmt"
	"net/http"

	"github.com/lobehub/lobehub/go/pkg/oidc/business"
	"github.com/lobehub/lobehub/go/pkg/oidc/clients"
	"github.com/lobehub/lobehub/go/pkg/oidc/connector"
	"github.com/lobehub/lobehub/go/pkg/oidc/server"
)

func main() {
	slots := business.Default()
	slots.Clients = func() []clients.Client {
		return []clients.Client{{ID: "cloud", Name: "Cloud"}}
	}
	slots.Routes = func(d business.Deployment, mounts business.Mounts) error {
		document := connector.Describe(d.AppURL)
		document.ClientName = "Cloud"
		mounts.Forwarded.Handle("GET "+connector.DocumentPath, document)
		mounts.Internal.HandleFunc("/lobehub.cloud/wait", func(http.ResponseWriter, *http.Request) {
			fmt.Println("waiting")
			select {}
		})
		return nil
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
		t.Parallel()
		p := launch(t, binary, db.URL)
		if code := status(t, p.address+"/readyz"); code != 200 {
			t.Fatalf("/readyz: %d", code)
		}
		got, err := describe(t.Context(), p.address, token, "cloud")
		if err != nil {
			t.Fatal(err)
		}
		if got.GetClient().GetName() != "Cloud" {
			t.Errorf("got %v", got)
		}
		r, _ := http.NewRequest(http.MethodGet, p.address+connector.DocumentPath, nil)
		r.Header.Set(caller.CredentialHeader, token)
		answer, err := http.DefaultClient.Do(r)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = answer.Body.Close() }()
		var document connector.Document
		if err := json.NewDecoder(answer.Body).Decode(&document); err != nil || document.ClientName != "Cloud" {
			t.Errorf("got %v, %v", document, err)
		}
		p.signal(t, syscall.SIGTERM)
		if err := p.wait(t, shutdownLimit); err != nil {
			t.Errorf("stopped with %v", err)
		}
	})

	t.Run("only an interrupt stops at once", func(t *testing.T) {
		t.Parallel()
		p := launch(t, binary, db.URL)
		answered := make(chan error, 1)
		go func() {
			r, _ := http.NewRequest(http.MethodPost, p.address+"/lobehub.cloud/wait", nil)
			r.Header.Set("Authorization", "Bearer "+token)
			answer, err := http.DefaultClient.Do(r)
			if err == nil {
				_ = answer.Body.Close()
				err = errors.New(answer.Status)
			}
			answered <- err
		}()
		p.waiting(t, answered)
		told := time.Now()
		p.signal(t, syscall.SIGTERM)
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
		if took := time.Since(told); took < shutdown.Notice {
			t.Errorf("closed its port after %s", took)
		}
		p.signal(t, syscall.SIGTERM)
		select {
		case err := <-p.exited:
			t.Fatalf("a second signal ended it: %v", err)
		case <-time.After(time.Second):
		}
		p.signal(t, os.Interrupt)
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
	cmd.Env = append(os.Environ(), "OIDC_INTERNAL_ADDR=127.0.0.1:0")
	for name, value := range environment(databaseURL) {
		cmd.Env = append(cmd.Env, name+"="+value)
	}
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

func (p process) signal(t *testing.T, it os.Signal) {
	t.Helper()
	if err := p.cmd.Process.Signal(it); err != nil {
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

const shutdownLimit = shutdown.Notice + 10*time.Second

func buildDeployment(t *testing.T) string {
	t.Helper()
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	root, err := filepath.Abs("../../..")
	check(err)
	mod, err := os.ReadFile("../../../go.mod")
	check(err)
	sum, err := os.ReadFile("../../../go.sum")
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
