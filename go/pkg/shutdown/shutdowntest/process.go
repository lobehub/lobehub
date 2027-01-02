// Package shutdowntest runs a command as a process of its own and stops it with a
// real signal.
package shutdowntest

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"math/rand/v2"
	"net"
	"net/http"
	"os"
	"os/exec"
	"runtime"
	"slices"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/lobehub/lobehub/go/pkg/shutdown"
)

// given are the ports that Address returned.
var given sync.Map

// Address is one that nothing listens on now, for a program that has to be told its port.
// A port that the system chose (port 0) is not safe for that: once it is closed, the system can
// give it to the next listener or connection of any test. It never chooses one of these, which are
// below the range it takes them from, on Linux (32768) as on macOS (49152).
func Address(t testing.TB) string {
	t.Helper()
	for range 1000 {
		port := 20_000 + rand.IntN(10_000)
		if _, again := given.LoadOrStore(port, true); again {
			continue
		}
		address := fmt.Sprintf("127.0.0.1:%d", port)
		free, err := net.Listen("tcp", address)
		if err != nil {
			continue
		}
		free.Close()
		return address
	}
	t.Fatal("there is no free port")
	return ""
}

// Process is one that runs. Probes is the base of the address for its probes.
type Process struct {
	Probes string

	cmd   *exec.Cmd
	ended chan struct{}
	err   error
	mu    sync.Mutex
	log   bytes.Buffer
}

// planned is what tells a test binary that it is the command.
const planned = "SHUTDOWN_TEST_PLAN"

// Main is the TestMain of a command. start is all of its main, but for the plan,
// so that a test does not have to wait as long as a load balancer.
func Main(m *testing.M, start func(shutdown.Plan)) {
	var plan shutdown.Plan
	raw := os.Getenv(planned)
	if raw == "" {
		os.Exit(m.Run())
	}
	if err := json.Unmarshal([]byte(raw), &plan); err != nil {
		panic(err)
	}
	start(plan)
}

// Start runs the command that this test binary has with Main, and returns once
// it is ready. It gets nothing from the environment of the test but where
// programs are.
func Start(t testing.TB, plan shutdown.Plan, probes string, env map[string]string) *Process {
	t.Helper()
	raw, err := json.Marshal(plan)
	if err != nil {
		t.Fatal(err)
	}
	env = maps.Clone(env)
	env[planned] = string(raw)
	return Run(t, exec.Command(os.Args[0]), probes, env)
}

// Run starts a program, and returns once it is ready.
func Run(t testing.TB, cmd *exec.Cmd, probes string, env map[string]string) *Process {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("Windows cannot send the signals that stop the program")
	}
	p := &Process{Probes: "http://" + probes, cmd: cmd, ended: make(chan struct{})}
	cmd.Env = []string{"PATH=" + os.Getenv("PATH"), "HOME=" + os.Getenv("HOME")}
	for _, name := range slices.Sorted(maps.Keys(env)) {
		cmd.Env = append(cmd.Env, name+"="+env[name])
	}
	out, err := cmd.StderrPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	go func() {
		for lines := bufio.NewScanner(out); lines.Scan(); {
			p.mu.Lock()
			fmt.Fprintln(&p.log, lines.Text())
			p.mu.Unlock()
		}
		p.err = cmd.Wait()
		close(p.ended)
	}()
	t.Cleanup(func() {
		_ = cmd.Process.Kill()
		<-p.ended
		if t.Failed() {
			t.Log(p.Log())
		}
	})
	for end := time.Now().Add(10 * time.Second); p.Probe("/readyz") != http.StatusOK; time.Sleep(20 * time.Millisecond) {
		if p.Ended() || time.Now().After(end) {
			t.Fatal("it does not get ready:\n" + p.Log())
		}
	}
	return p
}

func (p *Process) Log() string {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.log.String()
}

func (p *Process) Signal(t testing.TB, s syscall.Signal) {
	t.Helper()
	if err := p.cmd.Process.Signal(s); err != nil {
		t.Error(err)
	}
}

func (p *Process) Ended() bool {
	select {
	case <-p.ended:
		return true
	default:
		return false
	}
}

// Wait returns what the process ended with.
func (p *Process) Wait(t testing.TB, limit time.Duration) error {
	t.Helper()
	select {
	case <-p.ended:
		return p.err
	case <-time.After(limit):
		t.Fatal("it does not end")
		return nil
	}
}

var once = &http.Client{Timeout: 5 * time.Second, Transport: &http.Transport{DisableKeepAlives: true}}

// Probe is the status of a probe, 0 when nobody listens.
func (p *Process) Probe(path string) int {
	reply, err := once.Get(p.Probes + path)
	if err != nil {
		return 0
	}
	defer reply.Body.Close()
	_, _ = io.Copy(io.Discard, reply.Body)
	return reply.StatusCode
}

// Connection is a client that repeats nothing. That of net/http sends some
// requests again when a connection it kept turns out to be closed, and hides it.
type Connection struct {
	net.Conn
	read *bufio.Reader
}

func Dial(address string) (*Connection, error) {
	conn, err := net.DialTimeout("tcp", address, 5*time.Second)
	if err != nil {
		return nil, err
	}
	return &Connection{conn, bufio.NewReader(conn)}, nil
}

// Do sends a request and reads the whole answer.
func (c *Connection) Do(method, path, body string, header ...string) (status int, closes bool, err error) {
	if err := c.send(method, path, body, len(body), header...); err != nil {
		return 0, false, err
	}
	return c.receive()
}

func (c *Connection) send(method, path, body string, length int, header ...string) error {
	_ = c.SetDeadline(time.Now().Add(time.Minute))
	lines := append([]string{method + " " + path + " HTTP/1.1", "Host: localhost", fmt.Sprintf("Content-Length: %d", length)}, header...)
	_, err := io.WriteString(c, strings.Join(lines, "\r\n")+"\r\n\r\n"+body)
	return err
}

func (c *Connection) receive() (status int, closes bool, err error) {
	reply, err := http.ReadResponse(c.read, nil)
	if err != nil {
		return 0, false, err
	}
	defer reply.Body.Close()
	_, err = io.Copy(io.Discard, reply.Body)
	return reply.StatusCode, reply.Close, err
}
