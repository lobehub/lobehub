package shutdown_test

import (
	"context"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/lobehub/lobehub/go/pkg/shutdown"
	"github.com/lobehub/lobehub/go/pkg/shutdown/shutdowntest"
)

func TestMain(m *testing.M) { shutdowntest.Main(m, service) }

// service is a small one that answers a request when its body is complete.
func service(plan shutdown.Plan) {
	stop := plan.OnSignal()
	listen := func(name string) net.Listener {
		it, err := net.Listen("tcp", os.Getenv(name))
		if err != nil {
			panic(err)
		}
		return it
	}
	probes := http.NewServeMux()
	probes.HandleFunc("/healthz", func(http.ResponseWriter, *http.Request) {})
	ready := stop.Ready(func(context.Context) bool { return true })
	probes.HandleFunc("/readyz", func(w http.ResponseWriter, r *http.Request) {
		if !ready(r.Context()) {
			w.WriteHeader(http.StatusServiceUnavailable)
		}
	})
	port := listen("PROBES")
	go func() { _ = http.Serve(port, probes) }()
	stop.Serve(listen("ADDR"), &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if _, err := io.Copy(io.Discard, r.Body); err != nil {
			w.WriteHeader(http.StatusBadRequest)
		}
	})})
	<-stop.Closing().Done()
	if err := stop.Close(time.Minute); err != nil {
		slog.Error("stopped", "error", err)
		os.Exit(1)
	}
}

func start(t *testing.T, plan shutdown.Plan) (*shutdowntest.Process, shutdowntest.Port) {
	t.Helper()
	probes, address := shutdowntest.Address(t), shutdowntest.Address(t)
	p := shutdowntest.Start(t, plan, probes, map[string]string{"PROBES": probes, "ADDR": address})
	return p, shutdowntest.Port{Address: address, Method: "POST", Path: "/", Body: "{}"}
}

func TestNoRequestIsLost(t *testing.T) {
	t.Parallel()
	p, port := start(t, shutdown.Plan{Notice: 2 * time.Second, Limit: time.Minute})
	slow := port.Slow(t)
	p.Stop(t, 2*time.Second, port)
	if p.Ended() {
		t.Fatal("it ended before its last request")
	}
	if status, _, err := slow(); status != http.StatusOK || err != nil {
		t.Errorf("the last request has status %d: %v", status, err)
	}
	if err := p.Wait(t, 5*time.Second); err != nil {
		t.Error(err)
	}
}

func TestTheLimit(t *testing.T) {
	t.Parallel()
	p, port := start(t, shutdown.Plan{Notice: 100 * time.Millisecond, Limit: time.Second})
	port.Slow(t)
	p.Signal(t, syscall.SIGTERM)
	if err := p.Wait(t, 5*time.Second); err == nil {
		t.Error("it ended as if the request had finished")
	}
	if log := p.Log(); !strings.Contains(log, "ends although it is not done") || !strings.Contains(log, "requests=1") {
		t.Error("the log does not say why")
	}
}

func TestSignalsAfterTheFirst(t *testing.T) {
	t.Parallel()
	p, port := start(t, shutdown.Plan{Notice: 100 * time.Millisecond, Limit: time.Minute})
	port.Slow(t)
	// A terminal, and a parent that passes on what it got.
	p.Signal(t, syscall.SIGINT)
	time.Sleep(200 * time.Millisecond)
	p.Signal(t, syscall.SIGINT)
	time.Sleep(time.Second)
	p.Signal(t, syscall.SIGTERM)
	time.Sleep(200 * time.Millisecond)
	if p.Ended() {
		t.Fatal("another signal of the same stop ended it")
	}
	p.Signal(t, syscall.SIGINT)
	if err := p.Wait(t, 2*time.Second); err == nil {
		t.Error("it ended as if the request had finished")
	}
}

func TestAPortThatClosesBeginsTheStop(t *testing.T) {
	stop := shutdown.New(t.Context(), shutdown.Plan{})
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	stop.Serve(listener, &http.Server{Handler: http.NotFoundHandler()})
	listener.Close()
	<-stop.Closing().Done()
	if stop.Err() == nil {
		t.Error("nobody learns why")
	}
	if err := stop.Close(time.Second); err != nil {
		t.Error(err)
	}
}
