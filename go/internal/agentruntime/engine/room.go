package engine

import (
	"context"
	"maps"
	"time"

	"github.com/lobehub/lobehub/go/internal/agentruntime/state"
	"github.com/lobehub/lobehub/go/internal/observe"
)

// Memory decides how many turns run here. How much one takes depends on the
// length of its conversation, so their number says little.
type Memory struct {
	// Limit is what the process should stay below.
	Limit int64
	// Used is what it takes now. It has to be the number that adds workers:
	// otherwise all of them can refuse turns while none is added.
	Used func() int64
	// Collect gives back what is held and not needed.
	Collect func()
}

// The shares of Memory.Limit. With a limit of 3400 MiB they are 2800, 3200 and
// 570 MiB. Workers have to be added well below the first less the last, since a
// turn of any size is taken below that.
func (m Memory) admits() int64 { return m.Limit * 14 / 17 }
func (m Memory) sheds() int64  { return m.Limit * 16 / 17 }
func (m Memory) spare() int64  { return m.Limit / 6 }

const (
	// What a turn takes at first: this, and so much for each byte of its state.
	memoryPerTurn = 17 << 20
	memoryPerByte = 9
	// settleTime is how long after it was read a turn counts with what it may
	// take. From then on it is part of what is used.
	settleTime = 5 * time.Second

	// relieveTime is how often a worker looks whether it takes too much.
	relieveTime = time.Second
	// collectTime is how often it collects garbage for that, at most.
	collectTime = 10 * time.Second
	// moveTime is how long a turn has to get to its next step before another one
	// is asked to leave too.
	moveTime = time.Minute
)

// Accepts reports whether another turn fits in.
func (e *Engine) Accepts() bool {
	fits, _ := e.load()
	return fits && !e.leaving()
}

// weight is what counts of a turn that runs here.
type weight struct {
	size int
	// settled is set once what the turn takes is part of what is used.
	settled, strained bool
}

// load says whether one more turn fits in, and what it may be like.
func (e *Engine) load() (bool, state.Room) {
	e.mu.Lock()
	groups, here := maps.Clone(e.groups), make([]weight, 0, len(e.running))
	for _, t := range e.running {
		read := t.read.Load()
		here = append(here, weight{t.claim.Size(), read != nil && time.Since(*read) >= settleTime, t.strained})
	}
	e.mu.Unlock()
	fits, room := e.room(here)
	room.Running = groups
	return fits, room
}

func (c *Config) room(here []weight) (fits bool, room state.Room) {
	large, coming := 0, int64(0)
	for _, t := range here {
		room.Strained = room.Strained || t.strained
		if t.size > light {
			large += t.size
		}
		if !t.settled {
			coming += memoryPerTurn + c.Memory.reserved(t.size)
		}
	}
	if large > 0 && c.LargeStates > 0 {
		// Without another large one here, every size fits in.
		room.Most = max(light, c.LargeStates-large)
	}
	if len(here) >= c.Slots {
		return false, room
	}
	if c.Memory.Used == nil || len(here) == 0 {
		// A worker with nothing to do takes whatever there is: nobody has more room.
		return true, room
	}
	left := c.Memory.admits() - c.Memory.Used() - coming - memoryPerTurn
	if left >= c.Memory.spare() {
		return true, room
	}
	// Turns that are not worth counting always fit in, or this worker would look
	// at all that wait and find none.
	most := int(left / memoryPerByte)
	if most < light {
		return false, room
	}
	if room.Most == 0 || most < room.Most {
		room.Most = most
	}
	return true, room
}

// reserved is what a state may take. One that takes more than the spare room
// gets in where that much is left, and would find no worker otherwise.
func (m Memory) reserved(size int) int64 {
	if m.Used == nil {
		return 0
	}
	return min(int64(size)*memoryPerByte, m.spare())
}

// Whether a turn has to leave this worker at its next step. It can be taken back
// until the turn acts on it: a step that started only some of its calls for that
// reason cannot go on.
const (
	stays int32 = iota
	told
	goes
)

// leaving reports whether the turn has to go on elsewhere.
func (t *turn) leaving() bool {
	return t.moving.CompareAndSwap(told, goes) || t.moving.Load() == goes || t.Engine.leaving()
}

// relieve keeps garbage from taking the place of turns, and passes turns on, one
// after another, while this process takes too much even so. Its death would
// interrupt them all.
func (e *Engine) relieve(ctx context.Context) {
	if e.Memory.Used == nil {
		return
	}
	tick := time.NewTicker(relieveTime)
	defer tick.Stop()
	var moved *turn
	var since, collected time.Time
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
		used := e.Memory.Used()
		if used < e.Memory.admits() || e.Running() < 2 {
			e.stay()
			moved = nil
		}
		if moved != nil && !e.runs(moved) {
			// It would keep all that the turn took.
			moved = nil
		}
		// Below that, a turn of any size fits in.
		if e.leaving() || used < e.Memory.admits()-e.Memory.spare() || time.Since(collected) < collectTime {
			continue
		}
		// Go lets half of it be garbage, also what turns that are gone left behind.
		e.Memory.Collect()
		collected = time.Now()
		if used = e.Memory.Used(); used < e.Memory.sheds() {
			nudge(e.due)
			continue
		}
		if moved != nil && time.Since(since) < moveTime {
			continue
		}
		next := e.heaviest()
		if next == nil {
			continue
		}
		moved, since = next, time.Now()
		moved.moving.Store(told)
		e.Metrics.Moved()
		e.Log.Warn("a turn leaves because this worker takes too much memory", observe.OperationID, moved.id, "used", used, "state", moved.claim.Size(), "turns", e.Running())
	}
}

func (e *Engine) runs(t *turn) bool {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.running[t.id] == t
}

// stay takes back what was asked of turns that did not act on it yet.
func (e *Engine) stay() {
	e.mu.Lock()
	defer e.mu.Unlock()
	for _, t := range e.running {
		t.moving.CompareAndSwap(told, stays)
	}
}

// heaviest returns the turn with the largest state that was not asked to leave
// yet. The last one stays: it would take as much anywhere. So does one that did
// no step here: workers could pass it around without an end.
func (e *Engine) heaviest() (most *turn) {
	e.mu.Lock()
	defer e.mu.Unlock()
	staying := 0
	for _, t := range e.running {
		if t.moving.Load() != stays {
			continue
		}
		staying++
		if t.advanced.Load() && (most == nil || t.claim.Size() > most.claim.Size()) {
			most = t
		}
	}
	if staying < 2 {
		return nil
	}
	return most
}
