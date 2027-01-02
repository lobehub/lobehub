// Package watchdog looks after turns that nobody is working on. It runs
// nothing. Workers take over expired leases by themselves, so an outage of the
// watchdog costs its alerts and its safety net, never the recovery.
//
// Any number of replicas can run. Every repair can be repeated, and none takes
// a turn from a worker that still holds it.
package watchdog

import (
	"context"
	"errors"
	"log/slog"
	"slices"
	"sync"
	"time"

	"github.com/lobehub/lobehub/go/internal/agentruntime/engine"
	"github.com/lobehub/lobehub/go/internal/agentruntime/state"
	"github.com/lobehub/lobehub/go/internal/agentruntime/store"
	"github.com/lobehub/lobehub/go/internal/observe"
)

// A Check inspects one aspect of the deployment. It reports what it finds
// through Raise. An alert that a run does not raise again is over.
type Check struct {
	Name  string
	Every time.Duration // defaults to one second
	Run   func(ctx context.Context, w *Watchdog) error
}

type Config struct {
	Ledger *state.Ledger
	// Engine ends turns with the same code as a worker. It never runs one.
	Engine *engine.Engine
	Store  *store.Store
	Checks []Check // in addition to the ones in this package
	Log    *slog.Logger
	// Metrics is where the numbers go. It makes one of its own unless it is set.
	Metrics *observe.Registry
	// patience replaces unclaimed in tests.
	patience time.Duration
}

type Watchdog struct {
	Config
	checks   []*runner
	mu       sync.Mutex
	gauges   map[string]float64
	counters map[string]float64
	// alone is since when no worker accepts turns.
	alone time.Time
}

type runner struct {
	Check
	raised  map[string]bool // in the current run
	active  map[string]time.Time
	healthy time.Time
	cursor  uint64
}

// repeatAlert is how often an alert that stays active is logged again.
const repeatAlert = 5 * time.Minute

func New(c Config) (*Watchdog, error) {
	if c.Log == nil {
		c.Log = slog.Default()
	}
	if c.Metrics == nil {
		c.Metrics = observe.NewRegistry(observe.Info{Service: "watchdog"})
	}
	if c.patience == 0 {
		c.patience = unclaimed
	}
	w := &Watchdog{Config: c, gauges: map[string]float64{}, counters: map[string]float64{}}
	for _, c := range append(slices.Clone(builtin), c.Checks...) {
		if c.Name == "" || c.Run == nil {
			return nil, errors.New("invalid watchdog check")
		}
		if c.Every <= 0 {
			c.Every = time.Second
		}
		w.checks = append(w.checks, &runner{Check: c, active: map[string]time.Time{}, healthy: time.Now()})
	}
	// A counter that appears with its first event hides that event from rates.
	for _, name := range []string{"requeued_turns_total", "abandoned_turns_total", "orphaned_turns_total", "lost_turns_total", "traces_requeued_total", "check_errors_total"} {
		w.counters[name] = 0
	}
	return w, c.Metrics.Registerer().Register(w)
}

// Run repeats all checks until ctx ends, and returns when those that have begun
// are done: one can be in the middle of a repair. A slow or failing check delays
// only itself.
func (w *Watchdog) Run(ctx context.Context) {
	var all sync.WaitGroup
	for _, c := range w.checks {
		all.Go(func() {
			tick := time.NewTicker(c.Every)
			defer tick.Stop()
			for ctx.Err() == nil {
				w.run(context.WithoutCancel(ctx), c)
				select {
				case <-ctx.Done():
					return
				case <-tick.C:
				}
			}
		})
	}
	all.Wait()
}

type current struct{}

func (w *Watchdog) run(ctx context.Context, c *runner) {
	limit, cancel := context.WithTimeout(context.WithValue(ctx, current{}, c), max(c.Every, time.Minute))
	defer cancel()
	c.raised = map[string]bool{}
	if err := c.Run(limit, w); err != nil {
		w.Count("check_errors_total", 1)
		w.Log.Error("watchdog check failed", "check", c.Name, "error", err)
		return
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	c.healthy = time.Now()
	for name := range c.active {
		if !c.raised[name] {
			delete(c.active, name)
			w.Log.Info("watchdog alert resolved", "check", c.Name, "alert", name)
		}
	}
}

// Raise reports a condition that needs a person. The name identifies it across
// runs. Attributes must not contain user content.
func (w *Watchdog) Raise(ctx context.Context, name, message string, attrs ...any) {
	c, ok := ctx.Value(current{}).(*runner)
	if !ok {
		return
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	c.raised[name] = true
	if last, ok := c.active[name]; ok && time.Since(last) < repeatAlert {
		return
	}
	c.active[name] = time.Now()
	w.Log.Error("watchdog alert: "+message, append([]any{"check", c.Name, "alert", name}, attrs...)...)
}

// Gauge and Count publish numbers as agent_runtime_watchdog_<name>.
func (w *Watchdog) Gauge(name string, value float64) {
	w.mu.Lock()
	w.gauges[name] = value
	w.mu.Unlock()
}

func (w *Watchdog) Count(name string, n float64) {
	w.mu.Lock()
	w.counters[name] += n
	w.mu.Unlock()
}
