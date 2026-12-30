// Command worker runs turns.
package main

import (
	"cmp"
	"context"
	"errors"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"syscall"
	"time"

	"github.com/lobehub/lobehub/go/internal/agentruntime/worker"
	"github.com/lobehub/lobehub/go/internal/bridge"
	"github.com/lobehub/lobehub/go/internal/observe"
	"github.com/lobehub/lobehub/go/internal/settings"
	"github.com/lobehub/lobehub/go/pkg/mtls"
)

var about = observe.Info{
	Service: "worker", Deployment: settings.DeploymentID(), Release: os.Getenv("AGENT_RUNTIME_RELEASE"), Version: settings.Version(),
}

func main() {
	slog.SetDefault(observe.NewLogger(os.Stderr, about))
	// A second signal ends the process at once.
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, os.Interrupt)
	context.AfterFunc(ctx, stop)
	if err := run(ctx, observe.NewRegistry(about), announce); err != nil {
		slog.Error("worker stopped", "error", err)
		os.Exit(1)
	}
}

// ports are where a worker listens: main for callers with a token, internal for
// those with a certificate. One of them can be nil.
type ports struct{ main, internal net.Listener }

func announce(open ports) {
	if open.main != nil {
		slog.Info("services with a token connect here", "addr", open.main.Addr().String())
	}
	if open.internal != nil {
		slog.Info("services with a certificate connect here", "addr", open.internal.Addr().String())
	}
}

// run works until ctx ends and the turns in hand are done. It calls listening
// once its ports are open.
func run(ctx context.Context, registry *observe.Registry, listening func(ports)) error {
	version := settings.Version()
	if version == settings.UnknownVersion {
		slog.Warn("this build does not know its version, and providers are told that")
	}
	slots, err := strconv.Atoi(cmp.Or(os.Getenv("AGENT_RUNTIME_CONCURRENCY"), "8"))
	if err != nil {
		return errors.New("invalid AGENT_RUNTIME_CONCURRENCY")
	}
	mark, err := bridge.Secret(os.Getenv(bridge.Env))
	if err != nil {
		return err
	}
	// The turns in hand go on after ctx, and so does what they need.
	life, end := context.WithCancel(context.WithoutCancel(ctx))
	defer end()
	certificate, internal, err := mtls.FromEnv(os.Getenv)
	if err != nil {
		return err
	}
	open := ports{internal: internal}
	if certificate != nil {
		defer internal.Close()
		certificate.Register(registry.Registerer())
		go certificate.Watch(life)
	}
	token := os.Getenv("AGENT_RUNTIME_SERVICE_TOKEN")
	n, err := worker.New(worker.Config{
		Metrics:  registry,
		RedisURL: os.Getenv("AGENT_RUNTIME_REDIS_URL"), Deployment: settings.DeploymentID(), DatabaseURL: os.Getenv("DATABASE_URL"),
		Certificate: certificate,
		HostURL:     os.Getenv("AGENT_RUNTIME_HOST_URL"), ServiceToken: token,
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
	served := map[net.Listener]http.Handler{}
	if internal != nil {
		served[internal] = n.Internal()
	}
	if token != "" {
		if open.main, err = net.Listen("tcp", cmp.Or(os.Getenv("AGENT_RUNTIME_WORKER_ADDR"), ":8080")); err != nil {
			return errors.Join(err, n.Close())
		}
		defer open.main.Close()
		served[open.main] = n.Handler()
	}
	// Ready means that the ports above are open.
	quiet, err := registry.Listen(os.Getenv(observe.Addr), n.Ready, slog.Default())
	if err != nil {
		return errors.Join(err, n.Close())
	}
	defer quiet()
	// Signals and views of long turns keep coming while this process drains.
	leaving, leave := context.WithCancelCause(ctx)
	defer leave(nil)
	var servers []*http.Server
	for listener, handler := range served {
		server := &http.Server{
			Handler: handler, ReadHeaderTimeout: 5 * time.Second, ReadTimeout: time.Minute, IdleTimeout: time.Minute, MaxHeaderBytes: 32 << 10,
		}
		servers = append(servers, server)
		go func() {
			if err := server.Serve(listener); !errors.Is(err, http.ErrServerClosed) {
				slog.Error("a port of the worker closed", "addr", listener.Addr().String(), "error", err)
				leave(err)
			}
		}()
	}
	go func() {
		<-leaving.Done()
		slog.Info("the worker leaves when its turns are done")
		n.Drain()
	}()
	slog.Info("starting worker", "slots", slots)
	listening(open)
	n.Run(life)
	limit, cancel := context.WithTimeout(life, 10*time.Second)
	defer cancel()
	failed := context.Cause(leaving)
	if ctx.Err() != nil && failed == context.Cause(ctx) {
		// Somebody asked it to stop.
		failed = nil
	}
	for _, server := range servers {
		failed = errors.Join(failed, server.Shutdown(limit))
	}
	return errors.Join(failed, n.Close())
}
