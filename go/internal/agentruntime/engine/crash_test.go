package engine

import (
	"context"
	"errors"
	"slices"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/redis/go-redis/v9"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentruntime/state"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

func (w *world) crashes(n int) {
	w.t.Helper()
	for range n {
		claim, _, err := w.ledger("").Next(context.Background(), state.Room{})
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
	w.crashes(state.MaxCrashes - 1)
	w.engine()
	w.finished("done", "done")
}

// An end that the database refuses for good is tried now and then. Without a pause
// each try would be a few queries and a line in the log, thousands of times a
// minute.
func TestAnEndThatIsRefusedIsNotTriedWithoutAPause(t *testing.T) {
	for name, stopped := range map[string]bool{"done": false, "stopped": true} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			w.tryAgain = []time.Duration{0, 0, 0, 0, time.Second}
			var tries atomic.Int32
			w.refuse = func() error {
				tries.Add(1)
				return &pgconn.PgError{Code: "23514", Message: "refused for good"}
			}
			w.replies = []reply{func(ctx context.Context, r *Request) (*modelruntime.Completion, error) {
				if stopped {
					w.stop()
					<-ctx.Done()
					return nil, context.Cause(ctx)
				}
				return says("done")(ctx, r)
			}}
			w.start(w.request())
			w.engine()
			w.engine()
			w.until("more tries than a turn has", func() bool { return tries.Load() > state.MaxCrashes })
			tries.Store(0)
			time.Sleep(3 * time.Second)
			// Every try is one with the details of the end and one without them.
			if n := tries.Load(); n > 8 {
				t.Fatalf("%d requests in 3 seconds, two a second are meant", n)
			}
		})
	}
}

func TestStopWhileATurnWaitsForItsNextTry(t *testing.T) {
	w := newWorld(t)
	w.tryAgain = []time.Duration{time.Hour}
	w.start(w.request())
	w.crashes(1)
	w.engine()
	w.until("a wait", func() bool {
		return w.redis.HGet(context.Background(), state.HeadKey(w.dep, "op"), "crashes").Val() == "1"
	})
	w.equal(len(w.requests), 0)
	asked := time.Now()
	w.stop()
	w.finished("interrupted", "interrupted")
	// A worker that does not listen yet finds it when it looks again by itself.
	if took := time.Since(asked); took > 5*time.Second {
		t.Fatalf("it took %v", took)
	}
}

// A request that is made again after a crash has all its tries.
func TestACrashStartsTheTriesOfARequestAgain(t *testing.T) {
	w := newWorld(t)
	var asked atomic.Int32
	var kill func()
	w.replies = []reply{func(ctx context.Context, r *Request) (*modelruntime.Completion, error) {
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
	head := state.HeadKey(w.dep, "op")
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

// cutOff is a Redis that can be out of reach.
type cutOff struct{ now atomic.Bool }

func (*cutOff) DialHook(next redis.DialHook) redis.DialHook { return next }

func (a *cutOff) ProcessPipelineHook(next redis.ProcessPipelineHook) redis.ProcessPipelineHook {
	return func(ctx context.Context, cmds []redis.Cmder) error {
		if a.now.Load() {
			return errors.New("no connection")
		}
		return next(ctx, cmds)
	}
}

func (a *cutOff) ProcessHook(next redis.ProcessHook) redis.ProcessHook {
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
	redis := &cutOff{}
	w.redis.AddHook(redis)
	var asked atomic.Int32
	w.replies = []reply{func(ctx context.Context, r *Request) (*modelruntime.Completion, error) {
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
	time.Sleep(state.Lease + 2*time.Second)
	redis.now.Store(false)
	w.finished("done", "done")
}

// A host that is away while a device of the user calls the model says nothing
// about the worker, even when the turn moves to another one in the meantime.
func TestTheHostAwayIsNoCrash(t *testing.T) {
	w := newWorld(t)
	w.quick, w.tryAgain = true, []time.Duration{time.Hour}
	var asked atomic.Int32
	moves, counted := make(chan struct{}), atomic.Int32{}
	w.devices = []relayed{func(ctx context.Context, r *agentruntimev1.RelayModelCallRequest, receive func(*agentruntimev1.RelayModelCallEvent) error) error {
		if crashes := w.redis.HGet(context.Background(), state.HeadKey(w.dep, "op"), "crashes").Val(); crashes != "" && crashes != "0" {
			counted.Add(1)
		}
		switch n := asked.Add(1); {
		case n == 10:
			close(moves)
			return errGone
		case n < 4*state.MaxCrashes:
			return errGone
		}
		return deviceSays("hello")(ctx, r, receive)
	}}
	w.start(w.relaying())
	leave, _ := w.engine()
	<-moves
	leave()
	w.engine()
	w.finished("done", "done")
	w.equal(counted.Load(), int32(0))
	w.equal(w.attempts(), slices.Repeat([]uint32{1}, 4*state.MaxCrashes))
}
