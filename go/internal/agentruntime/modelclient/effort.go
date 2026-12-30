package modelclient

import (
	"context"
	"log/slog"
	"sync"
	"sync/atomic"
	"time"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentruntime/engine"
)

// slowBuilding is how long a request may be built before the log says why. Most
// have nothing to load and take a few milliseconds.
const slowBuilding = 500 * time.Millisecond

// effort is what the files of one request took. Several are loaded at once, so
// that the times of one kind together can be longer than all of it took.
type effort struct {
	mu    sync.Mutex
	kinds map[work]tally
}

type work int

const (
	downloading work = iota
	// checking asks whether a link is open for everyone.
	checking
	resizing
	// queueing waits for the memory to resize a picture in.
	queueing
	// sharing waits for what another request began to load or to resize.
	sharing
	// keeping has the file from an earlier request.
	keeping
)

type tally struct {
	times int
	took  time.Duration
}

type effortKey struct{}

// measured is a context whose files count for the effort. What several requests
// wait for counts for the one that began it.
func (e *effort) measured(ctx context.Context) context.Context {
	return context.WithValue(ctx, effortKey{}, e)
}

func (e *effort) add(kind work, took time.Duration) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.kinds == nil {
		e.kinds = map[work]tally{}
	}
	now := e.kinds[kind]
	e.kinds[kind] = tally{now.times + 1, now.took + took}
}

// timed starts the clock for some work. The result stops it.
func timed(ctx context.Context, kind work) (done func()) {
	e, _ := ctx.Value(effortKey{}).(*effort)
	if e == nil {
		return func() {}
	}
	start := time.Now()
	return func() { e.add(kind, time.Since(start)) }
}

// join is flights.do, and counts the wait when the work was under way.
func join[V any](ctx context.Context, f *flights[V], key string, work func(context.Context) (V, error)) (V, error) {
	var own atomic.Bool
	done := timed(ctx, sharing)
	value, err := f.do(ctx, key, func(ctx context.Context) (V, error) {
		own.Store(true)
		return work(ctx)
	})
	if !own.Load() {
		done()
	}
	return value, err
}

// tell logs what a request was built from when that took long, also when it was
// given up. It names no file: an address can be a key to it.
func (e *effort) tell(log *slog.Logger, slow, took time.Duration, request *engine.Request, route *agentruntimev1.ModelRoute) {
	if took < slow {
		return
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	ms := func(kind work) int64 { return e.kinds[kind].took.Milliseconds() }
	log.Info("a model request took long to build", append(about(request, route),
		"ms", took.Milliseconds(),
		"downloads", e.kinds[downloading].times, "downloadMs", ms(downloading),
		"checks", e.kinds[checking].times, "checkMs", ms(checking),
		"resizes", e.kinds[resizing].times, "resizeMs", ms(resizing), "roomMs", ms(queueing),
		"shared", e.kinds[sharing].times, "sharedMs", ms(sharing),
		"kept", e.kinds[keeping].times,
	)...)
}
