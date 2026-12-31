package main

import (
	"context"
	"crypto/rand"
	"net"
	"net/http"
	"testing"
	"time"

	"github.com/lobehub/lobehub/go/internal/observe"
	"github.com/lobehub/lobehub/go/internal/testutil/testredis"
	"github.com/lobehub/lobehub/go/pkg/shutdown"
)

func TestTheProbesAreNextToTheMetrics(t *testing.T) {
	free, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := free.Addr().String()
	free.Close()
	t.Setenv(observe.Addr, addr)
	t.Setenv("AGENT_RUNTIME_REDIS_URL", testredis.URL(t))
	t.Setenv("AGENT_RUNTIME_DEPLOYMENT_ID", rand.Text())
	t.Setenv("DATABASE_URL", "postgres://nobody@127.0.0.1:1/none")
	ctx, stop := context.WithCancel(t.Context())
	defer stop()
	ended := make(chan error, 1)
	go func() { ended <- run(shutdown.New(ctx, shutdown.Plan{}), observe.NewRegistry(observe.Info{})) }()
	status := func(path string) int {
		reply, err := http.Get("http://" + addr + path)
		if err != nil {
			return 0
		}
		reply.Body.Close()
		return reply.StatusCode
	}
	for end := time.Now().Add(10 * time.Second); status("/readyz") != 200; time.Sleep(20 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatal("not ready:", status("/readyz"))
		}
	}
	if a, b := status("/healthz"), status("/metrics"); a != 200 || b != 200 {
		t.Error(a, b)
	}
	stop()
	select {
	case err := <-ended:
		if err != nil {
			t.Error(err)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("the watchdog does not leave")
	}
	if got := status("/healthz"); got != 0 {
		t.Error("the probes are still there:", got)
	}
}
