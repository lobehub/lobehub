// Command watchdog alerts on turns nobody works on, puts lost ones back into the
// queue and ends those that cannot go on. Run at least two replicas.
package main

import (
	"cmp"
	"context"
	"crypto/rand"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/lobehub/lobehub/go/agent/durable"
	"github.com/lobehub/lobehub/go/agent/ledger"
	"github.com/lobehub/lobehub/go/agent/settings"
	"github.com/lobehub/lobehub/go/loop/engine"
	"github.com/lobehub/lobehub/go/loop/metrics"
	"github.com/lobehub/lobehub/go/loop/node"
	"github.com/lobehub/lobehub/go/loop/store"
	"github.com/lobehub/lobehub/go/loop/watchdog"
	"github.com/lobehub/lobehub/go/observe"
)

var about = observe.Info{
	Service: "watchdog", Deployment: settings.DeploymentID(), Release: os.Getenv("AGENT_RUNTIME_RELEASE"), Version: settings.Version(),
}

func main() {
	slog.SetDefault(observe.NewLogger(os.Stderr, about))
	if err := run(); err != nil {
		slog.Error("watchdog stopped", "error", err)
		os.Exit(1)
	}
}

func run() error {
	deployment := settings.DeploymentID()
	registry := observe.NewRegistry(about)
	counted := metrics.NewWatchdog(registry.Registerer())
	pool, err := node.OpenDatabase(os.Getenv("DATABASE_URL"), 0, counted)
	if err != nil {
		return err
	}
	defer pool.Close()
	shared, err := durable.Open(os.Getenv("AGENT_RUNTIME_REDIS_URL"), deployment, 4)
	if err != nil {
		return err
	}
	defer shared.Close()
	shared.AddHook(counted.Redis())
	shared.AddHook(observe.Notifications(registry.Registerer(), observe.NotifyTurn))
	metrics.Pool(registry.Registerer(), "agent_runtime_watchdog", pool.Stat)
	db, turns := store.New(pool), ledger.New(shared, ledger.Config{Deployment: deployment, Worker: "watchdog-" + rand.Text()})
	w, err := watchdog.New(watchdog.Config{Ledger: turns, Store: db, Metrics: registry, Engine: engine.New(turns, engine.Config{Store: db, Metrics: counted}), Checks: []watchdog.Check{watchdog.Traces(shared, deployment), watchdog.Receipts(shared, deployment)}})
	if err != nil {
		return err
	}
	quiet, err := registry.Listen(os.Getenv(observe.Addr), slog.Default())
	if err != nil {
		return err
	}
	defer quiet()
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, os.Interrupt)
	defer stop()
	server := &http.Server{
		Addr: cmp.Or(os.Getenv("AGENT_RUNTIME_WATCHDOG_ADDR"), ":8082"), Handler: w.Handler(),
		ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 15 * time.Second, WriteTimeout: 15 * time.Second, MaxHeaderBytes: 32 << 10,
	}
	failed := make(chan error, 1)
	go func() {
		if err := server.ListenAndServe(); !errors.Is(err, http.ErrServerClosed) {
			failed <- err
			stop()
		}
	}()
	slog.Info("starting watchdog", "addr", server.Addr)
	w.Run(ctx)
	limit, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	err = server.Shutdown(limit)
	select {
	case cause := <-failed:
		return errors.Join(cause, err)
	default:
		return err
	}
}
