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
	"github.com/lobehub/lobehub/go/agent/settings"
	"github.com/lobehub/lobehub/go/loop/node"
	"github.com/lobehub/lobehub/go/observe"
)

var about = observe.Info{
	Service: "worker", Deployment: settings.DeploymentID(), Release: os.Getenv("AGENT_RUNTIME_RELEASE"), Version: settings.Version(),
}

func main() {
	slog.SetDefault(observe.NewLogger(os.Stderr, about))
	if err := run(); err != nil {
		slog.Error("worker stopped", "error", err)
		os.Exit(1)
	}
}

func run() error {
	version := settings.Version()
	if version == settings.UnknownVersion {
		slog.Warn("this build does not know its version, and providers are told that")
	}
	slots, err := strconv.Atoi(cmp.Or(os.Getenv("AGENT_RUNTIME_CONCURRENCY"), "8"))
	if err != nil {
		return errors.New("invalid AGENT_RUNTIME_CONCURRENCY")
	}
	mark, err := edge.Secret(os.Getenv(edge.Env))
	if err != nil {
		return err
	}
	registry := observe.NewRegistry(about)
	n, err := node.New(node.Config{
		Metrics:  registry,
		RedisURL: os.Getenv("AGENT_RUNTIME_REDIS_URL"), Deployment: settings.DeploymentID(), DatabaseURL: os.Getenv("DATABASE_URL"),
		HostURL: os.Getenv("AGENT_RUNTIME_HOST_URL"), ServiceToken: os.Getenv("AGENT_RUNTIME_SERVICE_TOKEN"),
		RPCURL: os.Getenv("AGENT_RUNTIME_HOST_RPC_URL"), RPCToken: os.Getenv("AGENT_RUNTIME_HOST_RPC_TOKEN"),
		GatewayURL: os.Getenv("AGENT_RUNTIME_GATEWAY_INTERNAL_URL"), GatewayToken: os.Getenv("AGENT_RUNTIME_GATEWAY_SERVICE_TOKEN"), RequestSecret: mark,
		Release: os.Getenv("AGENT_RUNTIME_RELEASE"), Version: version, Slots: slots, Env: os.LookupEnv,
	})
	if err != nil {
		return err
	}
	if os.Getenv("AGENT_RUNTIME_RELEASE") == "" {
		slog.Warn("AGENT_RUNTIME_RELEASE is not set: turns do not avoid the release that is being replaced")
	}
	if os.Getenv("AGENT_RUNTIME_S3_BUCKET") == "" {
		slog.Info("AGENT_RUNTIME_S3_BUCKET is not set: turns are not recorded")
	}
	quiet, err := registry.Listen(os.Getenv(observe.Addr), slog.Default())
	if err != nil {
		return err
	}
	defer quiet()
	// Signals and views of long turns keep coming while this process drains.
	server := &http.Server{
		Addr: cmp.Or(os.Getenv("AGENT_RUNTIME_WORKER_ADDR"), ":8080"), Handler: n.Handler(),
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
