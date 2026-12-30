package main

import (
	"crypto/rand"
	"net"
	"net/http"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/lobehub/lobehub/go/internal/observe"
	"github.com/lobehub/lobehub/go/internal/testutil/testredis"
	"github.com/lobehub/lobehub/go/pkg/shutdown"
	"github.com/lobehub/lobehub/go/pkg/shutdown/shutdowntest"
)

func TestMain(m *testing.M) { shutdowntest.Main(m, start) }

// A check that began to repair a turn does not stop halfway.
func TestAStopFinishesTheCheck(t *testing.T) {
	// The first checks wait for a database that says nothing.
	database, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer database.Close()
	asked := make(chan net.Conn, 16)
	go func() {
		for {
			conn, err := database.Accept()
			if err != nil {
				return
			}
			asked <- conn
		}
	}()
	probes := shutdowntest.Address(t)
	p := shutdowntest.Start(t, shutdown.Plan{Limit: time.Minute}, probes, map[string]string{
		observe.Addr: probes, "AGENT_RUNTIME_REDIS_URL": testredis.URL(t), "AGENT_RUNTIME_DEPLOYMENT_ID": rand.Text(),
		"DATABASE_URL": "postgres://nobody@" + database.Addr().String() + "/none?sslmode=disable",
	})
	waiting := []net.Conn{<-asked}
	p.Signal(t, syscall.SIGTERM)
	time.Sleep(300 * time.Millisecond)
	p.Signal(t, syscall.SIGTERM)
	time.Sleep(300 * time.Millisecond)
	if p.Ended() {
		t.Fatal("it ended in the middle of a check")
	}
	if a, b := p.Probe("/healthz"), p.Probe("/readyz"); a != http.StatusOK || b != http.StatusServiceUnavailable {
		t.Error("probes", a, b)
	}
	database.Close()
	for len(asked) > 0 {
		waiting = append(waiting, <-asked)
	}
	for _, conn := range waiting {
		conn.Close()
	}
	if err := p.Wait(t, 10*time.Second); err != nil {
		t.Error(err)
	}
	if !strings.Contains(p.Log(), "watchdog check failed") {
		t.Error("the check was given up without a word")
	}
}
