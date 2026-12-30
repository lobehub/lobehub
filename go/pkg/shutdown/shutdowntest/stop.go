package shutdowntest

import (
	"cmp"
	"io"
	"net/http"
	"strings"
	"syscall"
	"testing"
	"time"
)

// Port is one that a service has for others, with a request for it.
type Port struct {
	Address, Method, Path, Body string
	Header                      []string
	// Want is the status of the answer, 200 when it is not set.
	Want int
}

func (p Port) want() int { return cmp.Or(p.Want, http.StatusOK) }

func (p Port) ask(c *Connection) (int, bool, error) {
	return c.Do(p.Method, p.Path, p.Body, p.Header...)
}

// Fresh asks on a connection of its own. It returns 0 when nobody listens.
func (p Port) Fresh(t testing.TB) (status int, closes bool) {
	t.Helper()
	c, err := Dial(p.Address)
	if err != nil {
		return 0, false
	}
	defer c.Close()
	status, closes, err = p.ask(c)
	if err != nil {
		t.Errorf("%s: a request on a new connection failed: %v", p.Path, err)
	}
	return status, closes
}

// Kept is a connection that had a request and waits for the next one.
func (p Port) Kept(t testing.TB) *Connection {
	t.Helper()
	c, err := Dial(p.Address)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { c.Close() })
	if status, closes, err := p.ask(c); status != p.want() || closes || err != nil {
		t.Fatalf("%s: status %d, closes %t: %v", p.Path, status, closes, err)
	}
	return c
}

// Slow sends all of a request but the end of its body, which must not be empty.
// The function it returns sends that and reads the answer.
func (p Port) Slow(t testing.TB) (finish func() (status int, closes bool, err error)) {
	t.Helper()
	c, err := Dial(p.Address)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { c.Close() })
	last := len(p.Body) - 1
	if err := c.send(p.Method, p.Path, p.Body[:last], len(p.Body), p.Header...); err != nil {
		t.Fatal(err)
	}
	// The process has it, not only the network.
	time.Sleep(100 * time.Millisecond)
	return func() (int, bool, error) {
		if _, err := io.WriteString(c, p.Body[last:]); err != nil {
			return 0, false, err
		}
		return c.receive()
	}
}

// Overrun tells a process to stop that has something to do for longer than its
// limit. It has to end all the same, and say so.
func (p *Process) Overrun(t testing.TB, limit time.Duration) {
	t.Helper()
	p.Signal(t, syscall.SIGTERM)
	time.Sleep(limit * 3 / 4)
	if p.Ended() {
		t.Fatal("it ended before its limit")
	}
	if err := p.Wait(t, limit); err == nil {
		t.Error("it ended as if it had done everything")
	}
	if !strings.Contains(p.Log(), "this process ends although it is not done") {
		t.Error("the log does not say why")
	}
}

// Stop tells a process to stop, and checks that it is not ready from then on,
// but takes requests for as long as others may need to learn that. It returns
// when that time is over, a moment after the ports closed. Notice is that time.
func (p *Process) Stop(t testing.TB, notice time.Duration, ports ...Port) {
	t.Helper()
	const early, late = 0, 1
	kept := make([][2]*Connection, len(ports))
	for i, port := range ports {
		kept[i] = [2]*Connection{port.Kept(t), port.Kept(t)}
	}
	told := time.Now()
	p.Signal(t, syscall.SIGTERM)
	for p.Probe("/readyz") != http.StatusServiceUnavailable {
		if time.Since(told) > 2*time.Second {
			t.Fatal("/readyz does not say that it stops, but", p.Probe("/readyz"))
		}
		time.Sleep(5 * time.Millisecond)
	}
	check := func(which int) {
		t.Helper()
		for i, port := range ports {
			if status, closes := port.Fresh(t); status != port.want() || !closes {
				t.Errorf("%s after %s: a new connection has status %d, closes %t", port.Path, time.Since(told).Round(time.Millisecond), status, closes)
			}
			if status, closes, err := port.ask(kept[i][which]); status != port.want() || !closes || err != nil {
				t.Errorf("%s after %s: a connection from before has status %d, closes %t: %v", port.Path, time.Since(told).Round(time.Millisecond), status, closes, err)
			}
		}
		if p.Probe("/healthz") != http.StatusOK || p.Probe("/readyz") != http.StatusServiceUnavailable {
			t.Errorf("after %s the probes say %d and %d", time.Since(told).Round(time.Millisecond), p.Probe("/healthz"), p.Probe("/readyz"))
		}
	}
	check(early)
	// Whoever stops it may say so twice.
	p.Signal(t, syscall.SIGTERM)
	time.Sleep(time.Until(told.Add(notice - notice/8)))
	check(late)
	time.Sleep(time.Until(told.Add(notice + notice/15 + 100*time.Millisecond)))
	for _, port := range ports {
		if status, _ := port.Fresh(t); status == port.want() {
			t.Errorf("%s: it still takes new connections after %s", port.Path, time.Since(told).Round(time.Millisecond))
		}
	}
}
