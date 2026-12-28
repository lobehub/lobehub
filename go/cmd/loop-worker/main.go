// Command worker runs turns.
package main

import (
	"cmp"
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"syscall"
	"time"

	"github.com/lobehub/lobehub/go/agent/edge"
	"github.com/lobehub/lobehub/go/loop/node"
	"github.com/lobehub/lobehub/go/observe"
)

var about = observe.Info{
	Service: "worker", Deployment: os.Getenv("LOOP_DEPLOYMENT_ID"), Release: os.Getenv("LOOP_RELEASE"), Version: os.Getenv("LOOP_LOBEHUB_VERSION"),
}

func main() {
	slog.SetDefault(observe.NewLogger(os.Stderr, about))
	if err := run(); err != nil {
		slog.Error("worker stopped", "error", err)
		os.Exit(1)
	}
}

func run() error {
	slots, err := strconv.Atoi(cmp.Or(os.Getenv("LOOP_CONCURRENCY"), "8"))
	if err != nil {
		return errors.New("invalid LOOP_CONCURRENCY")
	}
	mark, err := edge.Secret(os.Getenv(edge.Env))
	if err != nil {
		return err
	}
	registry := observe.NewRegistry(about)
	n, err := node.New(node.Config{
		Metrics:  registry,
		RedisURL: os.Getenv("LOOP_CHECKPOINT_REDIS_URL"), Deployment: os.Getenv("LOOP_DEPLOYMENT_ID"),
		DatabaseURL: cmp.Or(os.Getenv("LOOP_DATABASE_URL"), os.Getenv("DATABASE_URL")),
		HostURL:     os.Getenv("LOOP_HOST_URL"), ServiceToken: os.Getenv("LOOP_SERVICE_TOKEN"),
		RPCURL: os.Getenv("LOOP_HOST_RPC_URL"), RPCToken: os.Getenv("LOOP_HOST_RPC_TOKEN"),
		GatewayURL: os.Getenv("LOOP_GATEWAY_INTERNAL_URL"), GatewayToken: os.Getenv("LOOP_GATEWAY_SERVICE_TOKEN"),
		DeviceURL: os.Getenv("LOOP_DEVICE_GATEWAY_INTERNAL_URL"), RequestSecret: mark,
		MetricsToken: os.Getenv("LOOP_WORKER_METRICS_TOKEN"), Release: os.Getenv("LOOP_RELEASE"),
		Version: os.Getenv("LOOP_LOBEHUB_VERSION"), Hosted: os.Getenv("LOOP_HOSTED") == "1", Slots: slots, Env: os.LookupEnv,
	})
	if err != nil {
		return err
	}
	if os.Getenv("LOOP_RELEASE") == "" {
		slog.Warn("LOOP_RELEASE is not set: turns do not avoid the release that is being replaced")
	}
	if os.Getenv("LOOP_DEVICE_GATEWAY_INTERNAL_URL") == "" {
		slog.Info("LOOP_DEVICE_GATEWAY_INTERNAL_URL is not set: LobeHub Server makes the calls of devices")
	}
	if os.Getenv("LOOP_TRACE_S3_BUCKET") == "" {
		slog.Info("LOOP_TRACE_S3_BUCKET is not set: turns are not recorded")
	}
	quiet, err := registry.Listen(os.Getenv(observe.Addr), slog.Default())
	if err != nil {
		return err
	}
	defer quiet()
	// Signals and views of long turns keep coming while this process drains.
	server := &http.Server{
		Addr: cmp.Or(os.Getenv("LOOP_WORKER_ADDR"), ":8080"), Handler: n.Handler(),
		ReadHeaderTimeout: 5 * time.Second, ReadTimeout: time.Minute, IdleTimeout: time.Minute, MaxHeaderBytes: 32 << 10,
	}
	// A second signal ends the process at once.
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, os.Interrupt)
	defer stop()
	failed := make(chan error, 1)
	go func() {
		if err := server.ListenAndServe(); !errors.Is(err, http.ErrServerClosed) {
			failed <- err
			stop()
		}
	}()
	go func() {
		<-ctx.Done()
		stop()
		slog.Info("the worker leaves when its turns are done")
		n.Drain()
	}()
	slog.Info("starting worker", "addr", server.Addr, "slots", slots)
	n.Run(context.Background())
	limit, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	err = errors.Join(server.Shutdown(limit), n.Close())
	select {
	case cause := <-failed:
		return errors.Join(cause, err)
	default:
		return err
	}
}
