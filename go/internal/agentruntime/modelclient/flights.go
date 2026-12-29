package modelclient

import (
	"context"
	"sync"
)

// flights lets those who need the same thing at the same time wait for one
// piece of work.
type flights[V any] struct {
	mu   sync.Mutex
	open map[string]*flight[V]
}

type flight[V any] struct {
	done    chan struct{}
	cancel  context.CancelFunc
	waiting int
	value   V
	err     error
}

// do starts the work unless it is under way. The work outlives the caller who
// started it, and ends early only when nobody waits for it any more.
func (f *flights[V]) do(ctx context.Context, key string, work func(context.Context) (V, error)) (V, error) {
	f.mu.Lock()
	one := f.open[key]
	if one == nil {
		if f.open == nil {
			f.open = map[string]*flight[V]{}
		}
		shared, cancel := context.WithCancel(context.WithoutCancel(ctx))
		one = &flight[V]{done: make(chan struct{}), cancel: cancel}
		f.open[key] = one
		go func() {
			one.value, one.err = work(shared)
			f.mu.Lock()
			f.forget(key, one)
			f.mu.Unlock()
			cancel()
			close(one.done)
		}()
	}
	one.waiting++
	f.mu.Unlock()

	select {
	case <-one.done:
		return one.value, one.err
	case <-ctx.Done():
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if one.waiting--; one.waiting == 0 {
		f.forget(key, one)
		one.cancel()
	}
	var none V
	return none, ctx.Err()
}

// forget lets the next caller start anew.
func (f *flights[V]) forget(key string, one *flight[V]) {
	if f.open[key] == one {
		delete(f.open, key)
	}
}
