package engine

import (
	"context"
	"errors"
	"log/slog"
	"maps"
	"runtime/debug"
	"sync"
	"time"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/proto"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentruntime/fleet"
	"github.com/lobehub/lobehub/go/internal/agentruntime/state"
	"github.com/lobehub/lobehub/go/internal/agentruntime/store"
	"github.com/lobehub/lobehub/go/internal/observe"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

const (
	// pollTime is how long a turn waits when the message about it got lost.
	pollTime = time.Second
	// renewTime leaves room for a few failed attempts within a lease.
	renewTime = state.Lease / 4
	// beatTime is how often the operation row shows that the turn is alive.
	beatTime = time.Minute

	deliverers = 4
	// deliverTime is how long the host may take for one event.
	deliverTime = time.Minute
	mostDelay   = time.Minute
	// excuseTime is how long a worker tries to tell that it did not crash.
	excuseTime = 15 * time.Minute
	// stepTries is how often a report about a step is sent again.
	stepTries = 5
)

// worker is the part of an Engine that changes while it runs.
type worker struct {
	// draining is closed when this process is about to leave.
	draining chan struct{}
	drain    sync.Once
	// due and outbox wake the loops that look for turns and for events.
	due, outbox chan struct{}

	mu      sync.Mutex
	running map[string]*turn
	groups  map[string]int
	work    sync.WaitGroup
}

func newWorker() *worker {
	return &worker{
		draining: make(chan struct{}), due: make(chan struct{}, 1), outbox: make(chan struct{}, 1),
		running: map[string]*turn{}, groups: map[string]int{},
	}
}

func nudge(c chan struct{}) {
	select {
	case c <- struct{}{}:
	default:
	}
}

// Drain makes the engine leave: it claims nothing more, lets the model
// requests and calls in flight end, and passes the turns on.
func (e *Engine) Drain() { e.drain.Do(func() { close(e.draining) }) }

// Running is how many turns this process holds.
func (e *Engine) Running() int {
	e.mu.Lock()
	defer e.mu.Unlock()
	return len(e.running)
}

// Run works on turns until Drain was called and nothing is left to do. When
// ctx ends it gives everything up at once.
func (e *Engine) Run(ctx context.Context) {
	helpers, stop := context.WithCancel(ctx)
	defer stop()
	var others sync.WaitGroup
	others.Go(func() { e.ledger.Watch(helpers, e.signaled) })
	others.Go(func() { e.report(helpers) })
	for range deliverers {
		others.Go(func() { e.deliverAll(helpers) })
	}
	e.claimAll(ctx)
	e.work.Wait()
	// What the last turns announced should not wait for another process.
	for ctx.Err() == nil && e.deliver(ctx) {
	}
	stop()
	others.Wait()
	e.ledger.Cleared()
	if err := e.ledger.Leave(context.WithoutCancel(ctx)); err != nil {
		e.Log.Warn("the worker could not sign off", "error", err)
	}
}

// signaled wakes the turn when it runs here, and otherwise looks whether it
// can be claimed.
func (e *Engine) signaled(id string) {
	e.mu.Lock()
	t := e.running[id]
	e.mu.Unlock()
	if t == nil {
		nudge(e.due)
		return
	}
	nudge(t.signaled)
}

// report tells the others that this process exists.
func (e *Engine) report(ctx context.Context) {
	tick := time.NewTicker(fleet.Interval)
	defer tick.Stop()
	draining := e.draining
	for {
		state := fleet.Ready
		if e.leaving() {
			state = fleet.Draining
		}
		e.mu.Lock()
		free := e.Slots - len(e.running)
		e.mu.Unlock()
		if err := e.ledger.Report(ctx, state, free); err != nil && ctx.Err() == nil {
			e.Log.Warn("the worker could not report", "error", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-draining:
			draining = nil
		case <-tick.C:
		}
	}
}

func (e *Engine) claimAll(ctx context.Context) {
	tick := time.NewTicker(pollTime)
	defer tick.Stop()
	for {
		for !e.leaving() && ctx.Err() == nil {
			free, room := e.load()
			if free <= 0 {
				break
			}
			claim, group, err := e.ledger.Next(ctx, room)
			if err != nil {
				if ctx.Err() == nil {
					e.Log.Warn("no turn could be claimed", "error", err)
				}
				break
			}
			if claim == nil {
				break
			}
			e.begin(ctx, claim, group)
		}
		select {
		case <-ctx.Done():
			return
		case <-e.draining:
			return
		case <-tick.C:
		case <-e.due:
		}
	}
}

// load says how many turns fit in, and what the next one may be like.
func (e *Engine) load() (free int, room state.Room) {
	e.mu.Lock()
	defer e.mu.Unlock()
	room.Running = maps.Clone(e.groups)
	large := 0
	for _, t := range e.running {
		room.Strained = room.Strained || t.strained
		if size := t.claim.Size(); size > light {
			large += size
		}
	}
	if large > 0 && e.LargeStates > 0 {
		// Without another large one here, every size fits in.
		room.Most = max(light, e.LargeStates-large)
	}
	return e.Slots - len(e.running), room
}

func (e *Engine) newTurn(claim *state.Claim) *turn {
	return &turn{
		Engine: e, id: claim.Turn, claim: claim, signaled: make(chan struct{}, 1), strained: claim.Crashes >= state.Strained,
		log: e.Log.With(observe.OperationID, claim.Turn, "epoch", claim.Epoch),
	}
}

func (e *Engine) begin(ctx context.Context, claim *state.Claim, group string) {
	t := e.newTurn(claim)
	t.claimed()
	e.mu.Lock()
	e.running[t.id] = t
	e.groups[group]++
	e.mu.Unlock()
	e.work.Go(func() {
		defer func() {
			e.mu.Lock()
			delete(e.running, t.id)
			if e.groups[group]--; e.groups[group] == 0 {
				delete(e.groups, group)
			}
			e.mu.Unlock()
			nudge(e.due)
			nudge(e.outbox)
			if e.Viewer != nil {
				e.Viewer.Show(t.id, Update{Kind: "left"})
			}
		}()
		_ = t.live(ctx)
	})
}

// ErrNotDue means that a turn waits for something, or runs elsewhere.
var ErrNotDue = errors.New("the turn is not due")

// Continue works on one turn that is due until it ends or waits. Nothing else
// may run on this engine.
func (e *Engine) Continue(ctx context.Context, id string) error {
	claim, err := e.ledger.Take(ctx, id)
	if err != nil {
		return err
	}
	if claim == nil {
		return ErrNotDue
	}
	return e.newTurn(claim).live(ctx)
}

// live runs the turn while it holds the lease. It returns why the turn broke
// off.
func (t *turn) live(process context.Context) error {
	ctx, cancel := context.WithCancelCause(process)
	var keeper sync.WaitGroup
	keeper.Go(func() { t.keep(ctx, cancel) })
	err := t.open(ctx)
	if err == nil {
		err = t.guarded(ctx)
	}
	if t.alarm != nil {
		t.alarm.Stop()
	}
	cancel(nil)
	keeper.Wait()
	if t.record != nil {
		t.record.Close()
	}
	var unread *unreadError
	switch {
	case errors.Is(err, errSettled), errors.Is(err, errHandedOver):
		return nil
	case process.Err() != nil:
		t.Metrics.BrokeOff("shutdown")
		// The process ends in the middle of a step. That is no crash.
		if err := t.claim.Release(context.WithoutCancel(process), 0, true); err != nil && !errors.Is(err, state.ErrLost) {
			t.log.Warn("the turn could not be released", "error", err)
		}
	case errors.Is(err, state.ErrLost), errors.Is(context.Cause(ctx), state.ErrLost):
		t.Metrics.BrokeOff("lost")
		t.log.Warn("another worker takes the turn over", "error", err)
		go t.excuse(process)
	case errors.As(err, &unread):
		t.Metrics.BrokeOff("unreadable")
		t.putBack(context.WithoutCancel(process), err)
	default:
		// This counts as a crash: a turn that always fails like this has to end
		// some day.
		cause := "error"
		if errors.Is(err, errPanic) {
			cause = "panic"
		}
		t.Metrics.BrokeOff(cause)
		t.log.Error("the turn broke off", "error", modelruntime.Brief(store.Loggable(err)))
		if err := t.claim.Broke(context.WithoutCancel(process)); err != nil && !errors.Is(err, state.ErrLost) {
			t.log.Warn("the turn could not be released", "error", err)
		}
	}
	return err
}

// excuse says that this process still runs, so that nobody takes the lost lease
// for a crash. Redis may be what is out of reach.
func (t *turn) excuse(process context.Context) {
	ctx, cancel := context.WithTimeout(process, excuseTime)
	defer cancel()
	if err := t.claim.Excuse(ctx); err != nil && process.Err() == nil {
		t.log.Warn("the turn counts a crash that was none", "error", err)
	}
}

var errPanic = errors.New("panic")

func (t *turn) guarded(ctx context.Context) (err error) {
	defer func() {
		if r := recover(); r != nil {
			t.log.Error("the turn panicked", "panic", r, "stack", string(debug.Stack()))
			err = errPanic
		}
	}()
	return t.run(ctx)
}

// keep renews the lease and wakes the turn when a signal waits.
func (t *turn) keep(ctx context.Context, lost context.CancelCauseFunc) {
	var heard uint64
	var renewed time.Time
	beat := time.Now()
	for wait := time.Duration(0); ; {
		select {
		case <-ctx.Done():
			return
		case <-time.After(wait):
		}
		accepted, err := t.claim.Renew(ctx, t.leaving())
		wait = renewTime
		switch {
		case err == nil:
			now := time.Now()
			if renewed.IsZero() {
				renewed = now
			}
			t.Metrics.Renewed("ok", now.Sub(renewed))
			renewed = now
			if accepted > heard {
				heard = accepted
				nudge(t.signaled)
			}
		case errors.Is(err, state.ErrLost), time.Now().After(t.claim.Expires()):
			t.Metrics.Renewed("lost", 0)
			lost(state.ErrLost)
			return
		case ctx.Err() != nil:
			return
		default:
			t.Metrics.Renewed("error", 0)
			wait = min(renewTime, time.Second)
		}
		if row := t.held.Load(); row != nil && time.Since(beat) >= beatTime {
			beat = time.Now()
			if err := t.Store.Heartbeat(ctx, *row); err != nil && ctx.Err() == nil {
				t.log.Warn("the operation could not be touched", "error", store.Loggable(err))
			}
		}
	}
}

func (e *Engine) deliverAll(ctx context.Context) {
	tick := time.NewTicker(pollTime)
	defer tick.Stop()
	for {
		for ctx.Err() == nil && e.deliver(ctx) {
		}
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		case <-e.outbox:
			nudge(e.outbox) // There may be work for the others too.
			if !e.deliver(ctx) {
				select {
				case <-e.outbox:
				default:
				}
			}
		}
	}
}

// deliver tells the host about one event. An event is repeated until the host
// confirms it, and those of a turn arrive in order.
func (e *Engine) deliver(ctx context.Context) bool {
	event, err := e.ledger.NextEvent(ctx, 2*deliverTime)
	if err != nil {
		if ctx.Err() == nil {
			e.Log.Warn("events could not be read", "error", err)
		}
		return false
	}
	if event == nil {
		return false
	}
	message, outcome := &agentruntimev1.TurnEvent{}, "delivered"
	defer func() { e.Metrics.Event(kindOf(message), outcome) }()
	if err = proto.Unmarshal(event.Body, message); err == nil {
		attempt, cancel := context.WithTimeout(ctx, deliverTime)
		err = e.Host.OnTurnEvent(attempt, message)
		if err == nil && e.Viewer != nil && message.GetFinished() != nil {
			err = e.Viewer.Settle(attempt, message)
		}
		cancel()
		switch connect.CodeOf(err) {
		case connect.CodeNotFound, connect.CodePermissionDenied, connect.CodeInvalidArgument:
			// Repeating it changes nothing, and would hold up what follows.
			e.Log.Error("the host refused an event", observe.OperationID, event.Turn, "event", message.GetEventId(), "error", err)
			err, outcome = nil, "refused"
		}
	}
	if err == nil {
		err = event.Confirm(ctx)
	}
	if err != nil {
		outcome = "retried"
		level := slog.LevelWarn
		if event.Tries > 5 {
			level = slog.LevelError
		}
		e.Log.Log(ctx, level, "an event was not delivered", observe.OperationID, event.Turn, "event", message.GetEventId(), "tries", event.Tries, "error", err)
		wait := min(time.Second<<min(event.Tries-1, 6), mostDelay)
		delay := event.Delay
		if message.GetStepCompleted() != nil && event.Tries > stepTries {
			// It says how far a run is, which is old by now.
			outcome = "dropped"
			return event.Confirm(context.WithoutCancel(ctx)) == nil
		}
		if message.GetApprovalRequested() != nil || message.GetToolCancelled() != nil || message.GetStepCompleted() != nil {
			// The others keep their order without these.
			delay = event.Later
		}
		if err = delay(context.WithoutCancel(ctx), wait); err != nil {
			return false
		}
	}
	return true
}
