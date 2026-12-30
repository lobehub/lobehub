package modelclient

import (
	"context"
	"log/slog"
	"maps"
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
	// open is what still goes on. A request that is given up leaves its download
	// to others who wait for it.
	open map[*span]struct{}
}

type span struct {
	kind  work
	start time.Time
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

func (e *effort) begin(kind work) *span {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.open == nil {
		e.open = map[*span]struct{}{}
	}
	one := &span{kind, time.Now()}
	e.open[one] = struct{}{}
	return one
}

// end stops the clock. What was not kept does not count.
func (e *effort) end(one *span, keep bool) {
	e.mu.Lock()
	defer e.mu.Unlock()
	delete(e.open, one)
	if keep {
		if e.kinds == nil {
			e.kinds = map[work]tally{}
		}
		e.kinds[one.kind] = e.kinds[one.kind].with(one)
	}
}

func (t tally) with(one *span) tally {
	return tally{t.times + 1, t.took + time.Since(one.start)}
}

// timed starts the clock for some work. The result stops it.
func timed(ctx context.Context, kind work) (done func()) {
	stop := clocked(ctx, kind)
	return func() { stop(true) }
}

func clocked(ctx context.Context, kind work) (stop func(keep bool)) {
	e, _ := ctx.Value(effortKey{}).(*effort)
	if e == nil {
		return func(bool) {}
	}
	one := e.begin(kind)
	return func(keep bool) { e.end(one, keep) }
}

// join is flights.do, and counts the wait when the work was under way.
func join[V any](ctx context.Context, f *flights[V], key string, work func(context.Context) (V, error)) (V, error) {
	var own atomic.Bool
	stop := clocked(ctx, sharing)
	value, err := f.do(ctx, key, func(ctx context.Context) (V, error) {
		own.Store(true)
		return work(ctx)
	})
	stop(!own.Load())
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
	kinds := map[work]tally{}
	maps.Copy(kinds, e.kinds)
	for one := range e.open {
		kinds[one.kind] = kinds[one.kind].with(one)
	}
	ms := func(kind work) int64 { return kinds[kind].took.Milliseconds() }
	log.Info("a model request took long to build", append(about(request, route),
		"ms", took.Milliseconds(),
		"downloads", kinds[downloading].times, "downloadMs", ms(downloading),
		"checks", kinds[checking].times, "checkMs", ms(checking),
		"resizes", kinds[resizing].times, "resizeMs", ms(resizing), "roomMs", ms(queueing),
		"shared", kinds[sharing].times, "sharedMs", ms(sharing),
		"kept", kinds[keeping].times,
	)...)
}
