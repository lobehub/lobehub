package engine

import (
	"context"
	"errors"
	"sync/atomic"
	"testing"
	"time"

	"github.com/redis/go-redis/v9"

	"github.com/lobehub/lobehub/go/agent/ledger"
	"github.com/lobehub/lobehub/go/loop/provider"
)

func (w *world) crashes(n int) {
	w.t.Helper()
	for range n {
		claim, _, err := w.ledger("").Next(context.Background(), ledger.Room{})
		w.ok(err)
		if claim == nil {
			w.t.Fatal("nothing to claim")
		}
		w.die()
	}
}

func TestTheSixthTryCanStillSucceed(t *testing.T) {
	w := newWorld(t)
	w.replies = []reply{says("done")}
	w.start(w.request())
	w.crashes(ledger.MaxCrashes - 1)
	w.engine()
	w.finished("done", "done")
}

func TestStopWhileATurnWaitsForItsNextTry(t *testing.T) {
	w := newWorld(t)
	w.tryAgain = []time.Duration{time.Hour}
	w.start(w.request())
	w.crashes(1)
	w.engine()
	w.until("a wait", func() bool {
		return w.redis.HGet(context.Background(), ledger.HeadKey(w.dep, "op"), "crashes").Val() == "1"
	})
	w.equal(len(w.requests), 0)
	asked := time.Now()
	w.stop()
	w.finished("interrupted", "interrupted")
	if took := time.Since(asked); took > time.Second {
		t.Fatalf("it took %v", took)
	}
}

// A request that is made again after a crash has all its tries.
func TestACrashStartsTheTriesOfARequestAgain(t *testing.T) {
	w := newWorld(t)
	var asked atomic.Int32
	var kill func()
	w.replies = []reply{func(ctx context.Context, r *Request) (*provider.Completion, error) {
		switch asked.Add(1) {
		case 1:
			return busy(ctx, r)
		case 2:
			go kill()
			<-ctx.Done()
			return nil, context.Cause(ctx)
		}
		return says("done")(ctx, r)
	}}
	w.start(w.request())
	_, kill = w.engine()
	w.until("a second try", func() bool { return asked.Load() == 2 })
	// It could not say goodbye.
	head := ledger.HeadKey(w.dep, "op")
	w.until("the end of the worker", func() bool {
		return w.redis.HGet(context.Background(), head, "token").Val() == ""
	})
	w.ok(w.redis.HSet(context.Background(), head, "token", "gone", "draining", "").Err())
	w.die()
	w.engine()
	w.finished("done", "done")
	var tries []int
	for _, r := range w.requests {
		tries = append(tries, r.Attempt)
	}
	w.equal(tries, []int{1, 2, 1})
}

// away is a Redis that can be out of reach.
type away struct{ now atomic.Bool }

func (*away) DialHook(next redis.DialHook) redis.DialHook { return next }

func (a *away) ProcessPipelineHook(next redis.ProcessPipelineHook) redis.ProcessPipelineHook {
	return func(ctx context.Context, cmds []redis.Cmder) error {
		if a.now.Load() {
			return errors.New("no connection")
		}
		return next(ctx, cmds)
	}
}

func (a *away) ProcessHook(next redis.ProcessHook) redis.ProcessHook {
	return func(ctx context.Context, cmd redis.Cmder) error {
		if a.now.Load() {
			cmd.SetErr(errors.New("no connection"))
			return cmd.Err()
		}
		return next(ctx, cmd)
	}
}

// Every worker loses its leases when Redis is away for longer than that. No turn
// is to blame for it.
func TestRedisAwayIsNoCrash(t *testing.T) {
	w := newWorld(t)
	w.tryAgain = []time.Duration{time.Hour}
	redis := &away{}
	w.redis.AddHook(redis)
	var asked atomic.Int32
	w.replies = []reply{func(ctx context.Context, r *Request) (*provider.Completion, error) {
		if asked.Add(1) == 1 {
			<-ctx.Done()
			return nil, context.Cause(ctx)
		}
		return says("done")(ctx, r)
	}}
	w.start(w.request())
	w.engine()
	w.engine()
	w.until("a request", func() bool { return asked.Load() == 1 })
	redis.now.Store(true)
	time.Sleep(ledger.Lease + 2*time.Second)
	redis.now.Store(false)
	w.finished("done", "done")
}
