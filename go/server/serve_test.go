package server

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"testing"
	"time"
)

// soon is far more than a prompt reaction needs and far less than a hang.
const soon = 5 * time.Second

func startServe(t *testing.T, limits timeouts, handler http.HandlerFunc) (address string, stop func(), stopped <-chan error) {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	done := make(chan error, 1)
	go func() { done <- serve(ctx, listener, handler, limits) }()
	return listener.Addr().String(), cancel, done
}

func receive[T any](t *testing.T, what string, from <-chan T) T {
	t.Helper()
	select {
	case got := <-from:
		return got
	case <-time.After(soon):
		t.Fatalf("%s: nothing happened", what)
		panic("unreachable")
	}
}

func TestStopLetsARequestFinish(t *testing.T) {
	started, finish := make(chan struct{}), make(chan struct{})
	address, stop, stopped := startServe(t, timeouts{read: time.Minute, handle: time.Minute, write: time.Minute, grace: time.Minute}, func(w http.ResponseWriter, _ *http.Request) {
		close(started)
		<-finish
		_, _ = io.WriteString(w, "done")
	})
	answer := make(chan string, 1)
	go func() {
		r, err := http.Get("http://" + address)
		if err != nil {
			answer <- err.Error()
			return
		}
		defer func() { _ = r.Body.Close() }()
		body, _ := io.ReadAll(r.Body)
		answer <- string(body)
	}()
	receive(t, "request", started)
	stop()
	close(finish)
	if got := receive(t, "answer", answer); got != "done" {
		t.Errorf("got %q", got)
	}
	if err := receive(t, "stop", stopped); err != nil {
		t.Error(err)
	}
}

// Without this, a query that hangs keeps its connection, and closing the pool
// waits for it forever.
func TestStopCancelsARequestThatDoesNotFinish(t *testing.T) {
	started, canceled := make(chan struct{}), make(chan struct{})
	address, stop, stopped := startServe(t, timeouts{read: time.Minute, handle: time.Minute, write: time.Minute, grace: 50 * time.Millisecond}, func(_ http.ResponseWriter, r *http.Request) {
		close(started)
		<-r.Context().Done()
		close(canceled)
	})
	go func() {
		if r, err := http.Get("http://" + address); err == nil {
			_ = r.Body.Close()
		}
	}()
	receive(t, "request", started)
	stop()
	receive(t, "cancellation", canceled)
	if err := receive(t, "stop", stopped); err == nil {
		t.Error("the interrupted request was not reported")
	}
}

func TestAnUnfinishedBodyDoesNotHoldTheConnection(t *testing.T) {
	address, _, _ := startServe(t, timeouts{read: 50 * time.Millisecond, handle: time.Minute, write: time.Minute, grace: time.Minute}, func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusUnauthorized)
	})
	conn, err := net.Dial("tcp", address)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = conn.Close() }()
	if _, err := fmt.Fprint(conn, "POST / HTTP/1.1\r\nHost: test\r\nContent-Length: 1000\r\n\r\nab"); err != nil {
		t.Fatal(err)
	}
	if err := conn.SetReadDeadline(time.Now().Add(soon)); err != nil {
		t.Fatal(err)
	}
	if _, err := io.ReadAll(conn); err != nil {
		t.Errorf("the connection stayed open: %v", err)
	}
}

// A caller may set no deadline of its own. Its query must not hold a database
// connection for as long as a lock lasts.
func TestARequestThatTakesTooLongIsCanceled(t *testing.T) {
	canceled := make(chan error, 1)
	address, _, _ := startServe(t, timeouts{read: time.Minute, handle: 50 * time.Millisecond, write: time.Minute, grace: time.Minute}, func(_ http.ResponseWriter, r *http.Request) {
		<-r.Context().Done()
		canceled <- r.Context().Err()
	})
	go func() {
		if r, err := http.Get("http://" + address); err == nil {
			_ = r.Body.Close()
		}
	}()
	if err := receive(t, "cancellation", canceled); !errors.Is(err, context.DeadlineExceeded) {
		t.Errorf("got %v", err)
	}
}

func TestAClientThatDoesNotReadDoesNotHoldTheConnection(t *testing.T) {
	gaveUp := make(chan error, 1)
	address, _, _ := startServe(t, timeouts{read: time.Minute, handle: time.Minute, write: 100 * time.Millisecond, grace: time.Minute}, func(w http.ResponseWriter, _ *http.Request) {
		// More than the buffers between the two hold.
		_, err := w.Write(make([]byte, 64<<20))
		gaveUp <- err
	})
	conn, err := net.Dial("tcp", address)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = conn.Close() }()
	if _, err := fmt.Fprint(conn, "GET / HTTP/1.1\r\nHost: test\r\n\r\n"); err != nil {
		t.Fatal(err)
	}
	if err := receive(t, "end of the answer", gaveUp); err == nil {
		t.Error("the whole answer was sent")
	}
}

// A load balancer keeps connections for its next request. It has to be the one
// that closes them, so this side can be told to wait longer.
func TestAnIdleConnectionStaysAsLongAsConfigured(t *testing.T) {
	for _, idle := range []time.Duration{50 * time.Millisecond, time.Minute} {
		address, _, _ := startServe(t, timeouts{read: time.Minute, handle: time.Minute, write: time.Minute, grace: time.Minute, idle: idle}, func(http.ResponseWriter, *http.Request) {})
		conn, err := net.Dial("tcp", address)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = conn.Close() }()
		if _, err := fmt.Fprint(conn, "GET / HTTP/1.1\r\nHost: test\r\n\r\n"); err != nil {
			t.Fatal(err)
		}
		if err := conn.SetReadDeadline(time.Now().Add(500 * time.Millisecond)); err != nil {
			t.Fatal(err)
		}
		if _, err := io.ReadAll(conn); (err == nil) != (idle < time.Second) {
			t.Errorf("idle for %s: %v", idle, err)
		}
	}
}

// Kubernetes takes a pod that does not answer it for a broken one, also while
// it finishes its last requests.
func TestTheHealthChecksStopLast(t *testing.T) {
	free := func() string {
		listener, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = listener.Close() }()
		return listener.Addr().String()
	}
	health, work := free(), free()
	started, finish := make(chan struct{}), make(chan struct{})
	ctx, stop := context.WithCancel(t.Context())
	defer stop()
	stopped := make(chan error, 1)
	limits := timeouts{read: time.Minute, handle: time.Minute, write: time.Minute, grace: time.Minute}
	go func() {
		stopped <- serveAll(ctx, []port{
			{addr: health, handler: http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}), last: true},
			{addr: work, handler: http.HandlerFunc(func(http.ResponseWriter, *http.Request) { close(started); <-finish })},
		}, limits)
	}()
	open := func(addr string) bool {
		conn, err := net.Dial("tcp", addr)
		if err == nil {
			_ = conn.Close()
		}
		return err == nil
	}
	await := func(what string, done func() bool) {
		t.Helper()
		for end := time.Now().Add(soon); !done(); time.Sleep(time.Millisecond) {
			if time.Now().After(end) {
				t.Fatal(what)
			}
		}
	}
	await("the port did not open", func() bool { return open(work) })
	go func() {
		if r, err := http.Get("http://" + work); err == nil {
			_ = r.Body.Close()
		}
	}()
	receive(t, "request", started)
	stop()
	await("the port takes new requests", func() bool { return !open(work) })
	r, err := http.Get("http://" + health)
	if err != nil {
		t.Fatalf("while a request is under way: %v", err)
	}
	_ = r.Body.Close()
	close(finish)
	if err := receive(t, "stop", stopped); err != nil {
		t.Error(err)
	}
	if open(health) {
		t.Error("still answers")
	}
}
