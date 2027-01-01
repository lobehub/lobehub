// Command watchdog alerts on turns nobody works on, puts lost ones back into the
// queue and ends those that cannot go on. Run at least two replicas.
package main

import (
	"crypto/rand"
	"log/slog"
	"os"
	"time"

	"github.com/lobehub/lobehub/go/internal/agentruntime/engine"
	"github.com/lobehub/lobehub/go/internal/agentruntime/metrics"
	"github.com/lobehub/lobehub/go/internal/agentruntime/state"
	"github.com/lobehub/lobehub/go/internal/agentruntime/store"
	"github.com/lobehub/lobehub/go/internal/agentruntime/watchdog"
	"github.com/lobehub/lobehub/go/internal/agentruntime/worker"
	"github.com/lobehub/lobehub/go/internal/observe"
	"github.com/lobehub/lobehub/go/internal/redisdb"
	"github.com/lobehub/lobehub/go/internal/settings"
	"github.com/lobehub/lobehub/go/pkg/shutdown"
)

var about = observe.Info{
	Service: "watchdog", Deployment: settings.DeploymentID(), Release: os.Getenv("AGENT_RUNTIME_RELEASE"), Version: settings.Version(),
}

// limit is for a platform with the usual half a minute. Nobody calls the
// watchdog, so it gives no notice.
const limit = 25 * time.Second

func main() { start(shutdown.Plan{Limit: limit}) }

func start(plan shutdown.Plan) {
	slog.SetDefault(observe.NewLogger(os.Stderr, about))
	if err := run(plan.OnSignal(), observe.NewRegistry(about)); err != nil {
		slog.Error("watchdog stopped", "error", err)
		os.Exit(1)
	}
}

// run watches until the stop, and finishes the checks that have begun. It has no port but the one for metrics and probes.
func run(stop *shutdown.Stop, registry *observe.Registry) error {
	deployment := settings.DeploymentID()
	counted := metrics.NewWatchdog(registry.Registerer())
	pool, err := worker.OpenDatabase(os.Getenv("DATABASE_URL"), 4, counted)
	if err != nil {
		return err
	}
	defer pool.Close()
	shared, err := redisdb.Open(os.Getenv("AGENT_RUNTIME_REDIS_URL"), deployment, 4)
	if err != nil {
		return err
	}
	defer shared.Close()
	shared.AddHook(counted.Redis())
	shared.AddHook(observe.Notifications(registry.Registerer(), observe.NotifyTurn))
	metrics.Pool(registry.Registerer(), "agent_runtime_watchdog", pool.Stat)
	db, turns := store.New(pool), state.New(shared, state.Config{Deployment: deployment, Worker: "watchdog-" + rand.Text()})
	w, err := watchdog.New(watchdog.Config{Ledger: turns, Store: db, Metrics: registry, Engine: engine.New(turns, engine.Config{Store: db, Metrics: counted}), Checks: []watchdog.Check{watchdog.Traces(shared, deployment), watchdog.Receipts(shared, deployment)}})
	if err != nil {
		return err
	}
	quiet, err := registry.Listen(os.Getenv(observe.Addr), stop.Ready(w.Ready), slog.Default())
	if err != nil {
		return err
	}
	defer quiet()
	slog.Info("starting watchdog")
	w.Run(stop.Told())
	return nil
}
