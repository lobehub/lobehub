package engine

import (
	"context"
	"fmt"
	"log/slog"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"
	"weak"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentruntime/state"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

func TestMemoryDecidesWhatFitsIn(t *testing.T) {
	const mb = 1 << 20
	many := func(n int, one weight) (out []weight) {
		for range n {
			out = append(out, one)
		}
		return out
	}
	small, large := weight{size: mb, settled: true}, weight{size: 30 * mb, settled: true}
	for name, c := range map[string]struct {
		used int64 // in MiB
		here []weight
		fits bool
		most int
	}{
		"nothing runs":                {3300, nil, true, 0},
		"many turns that take little": {300, many(99, small), true, 0},
		"more than without a defect":  {300, many(100, small), false, 0},
		// The autoscaler of production adds workers from 2000 MiB, and tolerates a tenth.
		"below the target of an autoscaler": {2200, many(1, small), true, 0},
		"only smaller ones":                 {2600, many(1, small), true, (200 - 17) * mb / 9},
		"almost full":                       {2760, many(1, small), false, 0},
		"full":                              {2900, many(1, small), false, 0},
		"one that was just claimed":         {2200, []weight{{size: 30 * mb}}, true, (600 - 270 - 2*17) * mb / 9},
		"many that were just claimed":       {300, many(70, weight{size: 2 * mb}), false, 0},
		// It takes more than any worker has to spare.
		"a huge one that was just claimed": {1500, []weight{{size: 300 * mb}}, true, 200 * mb},
		"a large one":                      {300, []weight{large}, true, 470 * mb},
		"a large one and little memory":    {2600, []weight{large}, true, (200 - 17) * mb / 9},
	} {
		config := Config{Slots: 100, LargeStates: 500 * mb, Memory: Memory{Limit: 3400 * mb, Used: func() int64 { return c.used * mb }}}
		if fits, room := config.room(c.here); fits != c.fits || fits && room.Most != c.most {
			t.Errorf("%s: %v with room for %d, want %v and %d", name, fits, room.Most, c.fits, c.most)
		}
	}
	// Without a measure only the number counts.
	config := Config{Slots: 2}
	if fits, _ := config.room(many(1, large)); !fits {
		t.Error("one turn of two fills a worker")
	}
	if fits, _ := config.room(many(2, large)); fits {
		t.Error("a third turn fits in")
	}
}

// A worker that takes too much keeps its turns when that was garbage, and
// otherwise passes one on at its next step. Another worker continues it.
func TestATurnLeavesWhenMemoryRunsOut(t *testing.T) {
	for name, run := range map[string]struct {
		turns            int
		garbage, recover bool
		leaves           bool
	}{
		"two turns":                 {turns: 2, leaves: true},
		"garbage":                   {turns: 2, garbage: true},
		"the last one":              {turns: 1},
		"there is room again after": {turns: 2, recover: true, leaves: true},
	} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			w.release = "one"
			var used, collected atomic.Int64
			used.Store(300 << 20)
			w.memory = Memory{Limit: 3400 << 20, Used: used.Load, Collect: func() {
				collected.Add(1)
				if run.garbage {
					used.Store(300 << 20)
				}
			}}
			started, finish := make(chan struct{}, 2), make(chan struct{})
			// Each turn does a step, and is in the middle of the next one.
			for range run.turns {
				w.replies = append(w.replies, says("", `write {}`))
			}
			for range run.turns {
				w.replies = append(w.replies, func(ctx context.Context, r *Request) (*modelruntime.Completion, error) {
					started <- struct{}{}
					select {
					case <-finish:
					case <-ctx.Done():
						return nil, ctx.Err()
					}
					return says("", `write {}`)(ctx, r)
				})
			}
			for range run.turns {
				w.replies = append(w.replies, says("done"))
			}
			w.tools["write"] = gives("written")
			w.start(w.request())
			if run.turns > 1 {
				w.startAnother()
			}
			w.engine()
			first := w.latest
			for range run.turns {
				<-started
			}
			used.Store(3300 << 20)
			w.until("a look at the memory", func() bool { return collected.Load() > 0 })
			leaving := func() (n int) {
				first.mu.Lock()
				defer first.mu.Unlock()
				for _, t := range first.running {
					if t.moving.Load() != stays {
						n++
					}
				}
				return n
			}
			if run.leaves {
				w.until("a turn that leaves", func() bool { return leaving() == 1 })
			} else {
				time.Sleep(50 * time.Millisecond)
				w.equal(leaving(), 0)
			}
			if run.recover {
				used.Store(300 << 20)
				w.until("no turn that leaves", func() bool { return leaving() == 0 })
			}
			close(finish)
			moves := run.leaves && !run.recover
			if moves {
				// This one has no room for it.
				w.until("a turn that waits for another worker", func() bool { return first.Running() == 1 })
				for _, id := range []string{"op", "op2"} {
					// Only what a worker leaves behind that is replaced avoids its release.
					w.equal(w.redis.HGet(t.Context(), state.HeadKey(w.dep, id), "avoid").Val(), "")
				}
				w.memory = Memory{}
				w.engine()
			}
			w.until("the end of all", func() bool {
				return w.read(`SELECT count(*) FROM agent_operations WHERE status = 'done'`) == fmt.Sprint(run.turns)
			})
			w.is(fmt.Sprint(2*run.turns), `SELECT count(*) FROM messages WHERE role = 'tool' AND content = 'written'`)
			w.lines.mu.Lock()
			logged := w.lines.text.String()
			w.lines.mu.Unlock()
			w.equal(regexp.MustCompile(`"epoch":2,"reason":"handover"[^}]*"crashes":0`).MatchString(logged), moves)
			w.equal(strings.Contains(logged, `"epoch":3`), false)
		})
	}
}

func TestATurnThatDidNothingHereStays(t *testing.T) {
	e := &Engine{worker: &worker{}}
	e.running = map[string]*turn{}
	claims := map[string]*turn{"a": {claim: &state.Claim{}}, "b": {claim: &state.Claim{}}}
	for id, one := range claims {
		one.id = id
		e.running[id] = one
	}
	if got := e.heaviest(); got != nil {
		t.Fatalf("%s was just taken over", got.id)
	}
	claims["b"].advanced.Store(true)
	if got := e.heaviest(); got != claims["b"] {
		t.Fatalf("got %v", got)
	}
	claims["a"].moving.Store(goes)
	if got := e.heaviest(); got != nil {
		t.Fatalf("%s is the last one that stays", got.id)
	}
}

// closing records nothing, and does something when this worker is done with a turn.
type closing func()

func (c closing) Open(*agentruntimev1.StartRequest) Record { return c }
func (c closing) Close()                                   { c() }
func (closing) Path() string                               { return "" }
func (closing) Add(Part)                                   {}
func (closing) Sent(int, string, []byte)                   {}
func (closing) Pending(...Part) *state.Trace               { return nil }
func (closing) Saved(bool)                                 {}

// There can be room again before a turn that left is cleaned up here.
func TestAWorkerTakesATurnBackThatItPassedOn(t *testing.T) {
	w := newWorld(t)
	var used atomic.Int64
	used.Store(300 << 20)
	w.memory = Memory{Limit: 3400 << 20, Used: used.Load, Collect: func() {}}
	left, clean := make(chan struct{}), make(chan struct{})
	var once sync.Once
	w.recorder = closing(func() {
		once.Do(func() {
			used.Store(300 << 20)
			close(left)
			<-clean
		})
	})
	started, leave, finish := make(chan struct{}, 4), make(chan struct{}), make(chan struct{})
	waits := func(until chan struct{}, then reply) reply {
		return func(ctx context.Context, r *Request) (*modelruntime.Completion, error) {
			started <- struct{}{}
			select {
			case <-until:
			case <-ctx.Done():
				return nil, ctx.Err()
			}
			return then(ctx, r)
		}
	}
	// Both did a step. One leaves after its second, the other one goes on.
	w.replies = []reply{
		says("", `write {}`), says("", `write {}`),
		waits(leave, says("", `write {}`)), waits(leave, says("", `write {}`)),
		waits(finish, says("done")), waits(finish, says("done")),
	}
	w.tools["write"] = gives("written")
	w.start(w.request())
	w.startAnother()
	w.engine()
	<-started
	<-started
	used.Store(3300 << 20)
	w.until("a turn that leaves", func() bool {
		w.latest.mu.Lock()
		defer w.latest.mu.Unlock()
		for _, t := range w.latest.running {
			if t.moving.Load() != stays {
				return true
			}
		}
		return false
	})
	close(leave)
	<-left
	// It is here again, in the middle of its next step.
	<-started
	<-started
	close(clean)
	time.Sleep(50 * time.Millisecond)
	w.equal(w.latest.Running(), 2)
	w.mu.Lock()
	for _, u := range w.shown {
		if u.Kind == "left" {
			t.Error("those who watch the turn hear nothing more of it")
		}
	}
	w.mu.Unlock()
	close(finish)
	w.until("the end of both", func() bool {
		return w.read(`SELECT count(*) FROM agent_operations WHERE status = 'done'`) == "2"
	})
}

// shedding is a worker that takes too much, with turns of these sizes.
func shedding(t *testing.T, used *atomic.Int64, ids ...string) *Engine {
	e := &Engine{worker: newWorker(), Config: Config{
		Log: slog.New(slog.DiscardHandler), Memory: Memory{Limit: 3400 << 20, Used: used.Load, Collect: func() {}},
	}}
	for _, id := range ids {
		one := &turn{id: id, claim: &state.Claim{}}
		one.advanced.Store(true)
		e.running[id] = one
	}
	used.Store(3300 << 20)
	ctx, stop := context.WithCancel(t.Context())
	done := make(chan struct{})
	go func() {
		e.relieve(ctx)
		close(done)
	}()
	t.Cleanup(func() { stop(); <-done })
	return e
}

func (e *Engine) told() (out []string) {
	e.mu.Lock()
	defer e.mu.Unlock()
	for id, t := range e.running {
		if t.moving.Load() != stays {
			out = append(out, id)
		}
	}
	return out
}

// A turn leaves for the memory it takes, so nothing may hold on to it.
func TestATurnThatLeftTakesNoMemory(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var used atomic.Int64
		e := shedding(t, &used, "a", "b", "c")
		time.Sleep(2 * relieveTime)
		told := e.told()
		if len(told) != 1 {
			t.Fatalf("%v leave", told)
		}
		left := weak.Make(e.running[told[0]])
		e.mu.Lock()
		delete(e.running, told[0])
		e.mu.Unlock()
		// Not enough to take back what was asked, and not so much that another one leaves.
		used.Store(3000 << 20)
		time.Sleep(2 * relieveTime)
		synctest.Wait()
		runtime.GC()
		if left.Value() != nil {
			t.Error("the worker holds on to a turn that left")
		}
	})
}

func TestEveryTurnStaysOnceThereIsRoom(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var used atomic.Int64
		e := shedding(t, &used, "a", "b", "c", "d")
		time.Sleep(2 * relieveTime)
		first := e.told()
		// It is in the middle of a long step, so another one is asked too.
		time.Sleep(moveTime + collectTime)
		both := e.told()
		if len(first) != 1 || len(both) != 2 {
			t.Fatalf("%v and then %v leave", first, both)
		}
		e.mu.Lock()
		for _, id := range both {
			if id != first[0] {
				delete(e.running, id)
			}
		}
		e.mu.Unlock()
		used.Store(3000 << 20)
		time.Sleep(2 * relieveTime)
		used.Store(300 << 20)
		time.Sleep(2 * relieveTime)
		if told := e.told(); len(told) != 0 {
			t.Errorf("%v leave a worker with room", told)
		}
	})
}

// What a turn may take is set aside until it shows in what is used.
func TestANewTurnCountsBeforeItTakesMemory(t *testing.T) {
	w := newWorld(t)
	w.memory = Memory{Limit: 102 << 20, Used: func() int64 { return 40 << 20 }, Collect: func() {}}
	started, finish := make(chan struct{}), make(chan struct{})
	w.replies = []reply{func(ctx context.Context, r *Request) (*modelruntime.Completion, error) {
		close(started)
		select {
		case <-finish:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
		return says("done")(ctx, r)
	}}
	w.start(w.request())
	w.engine()
	<-started
	w.equal(w.latest.Accepts(), false)
	w.latest.mu.Lock()
	before := time.Now().Add(-settleTime)
	w.latest.running["op"].read.Store(&before)
	w.latest.mu.Unlock()
	w.equal(w.latest.Accepts(), true)
	close(finish)
	w.finished("done", "done")
}

func TestGarbageDoesNotKeepTurnsWaiting(t *testing.T) {
	w := newWorld(t)
	var used atomic.Int64
	used.Store(2900 << 20)
	w.memory = Memory{Limit: 3400 << 20, Used: used.Load, Collect: func() { used.Store(300 << 20) }}
	started, finish := make(chan struct{}, 2), make(chan struct{})
	answer := func(ctx context.Context, r *Request) (*modelruntime.Completion, error) {
		started <- struct{}{}
		select {
		case <-finish:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
		return says("done")(ctx, r)
	}
	w.replies = []reply{answer, answer}
	w.start(w.request())
	w.startAnother()
	w.engine()
	<-started
	select {
	case <-started:
	case <-time.After(20 * time.Second):
		t.Error("the second turn waits for memory that nothing uses")
	}
	close(finish)
	w.until("the end of both", func() bool {
		return w.read(`SELECT count(*) FROM agent_operations WHERE status = 'done'`) == "2"
	})
}

// startAnother starts a second turn, in a topic of its own.
func (w *world) startAnother() {
	w.t.Helper()
	w.exec(`INSERT INTO topics (id, user_id, status, metadata) VALUES ('tpc2', 'u', 'running',
		'{"runningOperation":{"operationId":"op2"},"turnBranch":{"id":"b2","activeTurnId":"op2","generation":1,"historyRev":4,"tailMessageId":"q2"}}')`)
	w.exec(`INSERT INTO messages (id, role, content, user_id, topic_id) VALUES ('q2', 'user', 'hi', 'u', 'tpc2'), ('b1', 'assistant', '...', 'u', 'tpc2')`)
	w.exec(`INSERT INTO agent_operations (id, user_id, topic_id, status, started_at, metadata) VALUES ('op2', 'u', 'tpc2', 'running', now(), '{"turn":{"generation":1}}')`)
	r := w.request()
	r.TurnId, r.UserMessageId, r.AssistantMessageId = "op2", "q2", "b1"
	r.Scope.TopicId, r.Scope.BranchId = "tpc2", "b2"
	r.Context.MaterialsJson = strings.Replace(r.Context.MaterialsJson, `"id":"q"`, `"id":"q2"`, 1)
	head, content, err := Divide(r)
	w.ok(err)
	_, err = w.ledger("").Start(context.Background(), state.Request{Turn: "op2", Owner: "tpc2", Group: "u", Catalog: r.GetToolset().GetCatalogHash(), Start: head, Content: content})
	w.ok(err)
}
