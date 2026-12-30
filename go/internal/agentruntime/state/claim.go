package state

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"maps"
	"math/rand/v2"
	"slices"
	"sync"
	"sync/atomic"
	"time"

	"github.com/redis/go-redis/v9"

	"github.com/lobehub/lobehub/go/internal/agenda"
	"github.com/lobehub/lobehub/go/internal/redisdb"
)

type Phase string

const (
	Queued   Phase = "queued"
	Running  Phase = "running"
	Parking  Phase = "parking" // decided to wait, not stored everywhere yet
	Parked   Phase = "parked"
	Sealed   Phase = "sealed" // the result is final, only the commit is missing
	Finished Phase = "finished"
)

// Claim is the lease on one turn. Its methods are for one goroutine, except
// Renew and Size.
type Claim struct {
	Turn    string
	Epoch   uint64
	Phase   Phase
	Crashes int
	// Woken is set when the turn was parked until now.
	Woken bool
	// Orphan is set when the last worker did not give the turn back.
	Orphan bool
	// Park identifies the wait that is being entered.
	Park string
	// Parts is the saved state once Open has read it. After Loaded only the names
	// are left, and Save keeps those current.
	Parts map[string][]byte
	// Skipped are the parts that OpenHere left out.
	Skipped map[string]bool
	// Read is the last signal handed out by Signals, Seen the last one that the
	// saved state covers.
	Read, Seen uint64
	// Untraced is set when there was no room for the trace of the last Save.
	Untraced bool
	// Objects is set when the state is not in Redis alone.
	Objects bool
	// Stopping is set when somebody asked to stop the turn before this lease. An
	// earlier owner may have read that already.
	Stopping bool
	// Queued is when the turn became due.
	Queued time.Time

	l     *Ledger
	rev   uint64
	token string
	// sizes are those of the parts before they are packed. Their sum is in Redis,
	// so that whoever comes next knows it beforehand.
	sizes map[string]int
	size  atomic.Int64
	// traced is set once the trace is on the list of open ones.
	traced bool
	mu     sync.Mutex
	leased time.Time
}

// Size is how many bytes the state has when it is not packed.
func (c *Claim) Size() int { return int(c.size.Load()) }

func total(sizes map[string]int) (n int) {
	for _, one := range sizes {
		n += one
	}
	return n
}

func (c *Claim) measure(sizes map[string]int) {
	c.sizes = sizes
	c.size.Store(int64(total(sizes)))
}

// Room is what a worker has for one more turn.
type Room struct {
	// Running counts the turns here by group.
	Running map[string]int
	// Strained is set when one of them keeps losing its worker.
	Strained bool
	// Most is the size of the largest state that fits in, or 0 for any. A turn
	// that lost too many workers is only ended, and always fits in.
	Most int
}

type candidate struct {
	agenda.Item
	group string
	due   time.Time
}

const (
	// ready is how many turns that are due a worker looks at.
	ready = 1024
	// crowd is how many turns that waited longest are as good as each other. If
	// all workers wanted the very first one, a claim would cost each of them a
	// command.
	crowd = 64
)

// Next claims a due turn whose group holds the fewest places here, one of those
// that waited longest. It returns nil when there is nothing to do.
func (l *Ledger) Next(ctx context.Context, room Room) (*Claim, string, error) {
	found, err := l.book.Due(ctx, "due", ready)
	if err != nil || len(found) == 0 {
		return nil, "", err
	}
	due, err := l.grouped(ctx, found)
	if err != nil {
		return nil, "", err
	}
	slices.SortStableFunc(due, func(a, b candidate) int {
		return cmp.Or(room.Running[a.group]-room.Running[b.group], a.due.Compare(b.due))
	})
	for rest := due; len(rest) > 0; {
		here := room.Running[rest[0].group]
		end := slices.IndexFunc(rest, func(c candidate) bool { return room.Running[c.group] != here })
		if end < 0 {
			end = len(rest)
		}
		equal := rest[:min(end, crowd)]
		rand.Shuffle(len(equal), func(i, j int) { equal[i], equal[j] = equal[j], equal[i] })
		rest = rest[len(equal):]
	}
	// Those that cannot be claimed after all are on the list by mistake, or have
	// to wait for another worker.
	var others []agenda.Seen
	defer func() { l.correct(ctx, others) }()
	for _, c := range due {
		claim, group, err := l.claim(ctx, c.Member, room)
		if err != nil {
			return nil, "", err
		}
		if claim != nil {
			claim.Queued = c.due
			return claim, group, nil
		}
		others = append(others, l.seen("due", c.Item))
	}
	return nil, "", nil
}

func (l *Ledger) grouped(ctx context.Context, found []agenda.Item) ([]candidate, error) {
	ctx, cancel := context.WithTimeout(ctx, redisdb.Timeout)
	defer cancel()
	ids := make([]string, len(found))
	for i, one := range found {
		ids[i] = one.Member
	}
	entries, err := l.db.HMGet(ctx, l.turns(), ids...).Result()
	if err != nil {
		return nil, err
	}
	out := make([]candidate, len(found))
	for i, one := range found {
		_, group := listed(text(entries[i]))
		out[i] = candidate{one, group, one.Time()}
	}
	return out, nil
}

func (l *Ledger) seen(list string, one agenda.Item) agenda.Seen {
	return agenda.Seen{List: list, Record: l.key(one.Member, "head"), Member: one.Member, At: one.At}
}

// correct has a list show what the turns say. Whoever looks next does it again
// when it fails.
func (l *Ledger) correct(ctx context.Context, seen []agenda.Seen) {
	if len(seen) > 0 && ctx.Err() == nil {
		_, _ = l.book.Correct(ctx, seen...)
	}
}

func (l *Ledger) claim(ctx context.Context, turn string, room Room) (*Claim, string, error) {
	token, leased := random(), time.Now()
	elsewhere, leaving := l.releases()
	args := []any{l.cfg.Worker, l.cfg.Release, token, Lease.Milliseconds(), room.Strained, room.Most, elsewhere, MaxCrashes, l.pauses()}
	for _, release := range leaving {
		args = append(args, release)
	}
	status, r, err := l.try(ctx, claimScript, turn, args...)
	if err != nil {
		return nil, "", err
	}
	switch status {
	case "busy", "missing":
		return nil, "", nil
	case "ok":
	default:
		return nil, "", unexpected(status)
	}
	c := &Claim{
		Turn: turn, l: l, token: token, leased: leased, Phase: Phase(text(r[0])), Epoch: uint64(number(r[1])),
		rev: uint64(number(r[2])), Seen: uint64(number(r[3])), Read: uint64(number(r[3])),
		Crashes: int(number(r[4])), Woken: number(r[5]) == 1, Park: text(r[6]),
		Objects: text(r[9]) == "1", Stopping: number(r[10]) == 1, Orphan: number(r[11]) == 1,
	}
	c.size.Store(number(r[8]))
	return c, text(r[7]), nil
}

// Open reads the saved state. This can take longer than a lease, so the caller
// renews that meanwhile. It fails with ErrGone when it would fail every time.
func (c *Claim) Open(ctx context.Context) error { return c.open(ctx, false) }

// OpenHere reads what Redis has of the state and leaves out every part that needs
// the object store. It is for a turn that is only going to end. Skipped then
// names what is missing.
func (c *Claim) OpenHere(ctx context.Context) error { return c.open(ctx, true) }

func (c *Claim) open(ctx context.Context, here bool) error {
	parts, sizes, skipped := map[string][]byte{}, map[string]int{}, map[string]bool{}
	for cursor := uint64(0); ; {
		// Each page has its own time, however many there are.
		page, cancel := context.WithTimeout(ctx, redisdb.Timeout)
		found, next, err := c.l.db.HScan(page, c.l.key(c.Turn, "parts"), cursor, "", 32).Result()
		cancel()
		if err != nil {
			return fmt.Errorf("execution state: %w", err)
		}
		for i := 0; i+1 < len(found); i += 2 {
			name := found[i]
			if parts[name] != nil {
				continue // A scan can return a field twice. Nobody else writes them.
			}
			if here && outside(found[i+1]) {
				skipped[name] = true
				continue
			}
			if parts[name], err = c.l.unpack(ctx, []byte(found[i+1])); err != nil {
				return err
			}
			// Two copies of a long history are one too many.
			sizes[name], found[i+1] = len(parts[name]), ""
		}
		if cursor = next; cursor == 0 {
			break
		}
	}
	if len(parts[StartPart]) == 0 {
		return fmt.Errorf("%w: its request", ErrGone)
	}
	c.Parts, c.Skipped = parts, skipped
	c.measure(sizes)
	return nil
}

// Stopped reports whether a request to stop waits that Signals has not returned.
func (c *Claim) Stopped(ctx context.Context) bool {
	return c.stoppedAfter(ctx, c.Read)
}

func (c *Claim) stoppedAfter(ctx context.Context, signal uint64) bool {
	ctx, cancel := context.WithTimeout(ctx, redisdb.Timeout)
	defer cancel()
	seq, err := c.l.db.HGet(ctx, c.l.key(c.Turn, "head"), "stop").Uint64()
	return err == nil && seq > signal
}

// UntilStopped ends when a request to stop waits that Signals has not returned.
func (c *Claim) UntilStopped(ctx context.Context) (context.Context, context.CancelFunc) {
	return c.untilStopped(ctx, c.Read)
}

// untilStopped ends when a request to stop arrives after the signal.
func (c *Claim) untilStopped(ctx context.Context, signal uint64) (context.Context, context.CancelFunc) {
	ctx, cancel := context.WithCancel(ctx)
	go func() {
		for {
			select {
			case <-ctx.Done():
				return
			case <-time.After(stopCheck):
			}
			if c.stoppedAfter(ctx, signal) {
				cancel()
			}
		}
	}()
	return ctx, cancel
}

// uploads ends as soon as the user stops the turn: its end must not wait for the
// object store. Without anything large there are none.
func (c *Claim) uploads(ctx context.Context, set map[string][]byte) (context.Context, context.CancelFunc) {
	if c.l.cfg.Objects == nil || !slices.ContainsFunc(slices.Collect(maps.Values(set)), func(value []byte) bool { return len(value) >= large }) {
		return context.WithCancel(ctx)
	}
	if c.stoppedAfter(ctx, 0) {
		uploads, cancel := context.WithCancel(ctx)
		cancel()
		return uploads, cancel
	}
	return c.untilStopped(ctx, 0)
}

// Loaded lets go of the values that Open read. The names stay.
func (c *Claim) Loaded() {
	for name := range c.Parts {
		c.Parts[name] = []byte{}
	}
}

// Forget gives up the saved state, except for the start, and marks the turn as
// one that lost it. Signals stay.
func (c *Claim) Forget(ctx context.Context) error {
	if _, err := c.retry(ctx, forgetScript, c.token, c.Epoch); err != nil {
		return err
	}
	read, cancel := context.WithTimeout(ctx, redisdb.Timeout)
	defer cancel()
	start, err := c.l.db.HGet(read, c.l.key(c.Turn, "parts"), StartPart).Bytes()
	if err != nil {
		return fmt.Errorf("execution state: %w", err)
	}
	c.Phase, c.Skipped, c.Parts = Running, nil, map[string][]byte{StartPart: start, LostPart: []byte("1")}
	c.measure(map[string]int{StartPart: len(start), LostPart: 1})
	return nil
}

// Unread gives back a turn whose state could not be read this time. That is no
// crash. Whoever claims it next comes later every time, but soon when the turn is
// to stop. It returns how often this happened in a row.
func (c *Claim) Unread(ctx context.Context) (int, error) {
	r, err := c.retry(ctx, unreadScript, c.token, c.Epoch)
	if err != nil {
		return 0, err
	}
	return int(number(r[0])), nil
}

// Broke gives back a turn on which this worker failed in a way that counts as a
// crash: one that always fails like this has to end some day.
func (c *Claim) Broke(ctx context.Context) error {
	_, err := c.retry(ctx, brokeScript, c.token, c.Epoch, c.l.pauses())
	return err
}

// Excuse tells that this worker lives although it lost its lease, for example
// because Redis was out of reach. What another worker counted as a crash is taken
// back. It repeats that until Redis answers or ctx ends.
func (c *Claim) Excuse(ctx context.Context) error {
	for wait := 100 * time.Millisecond; ; wait = min(2*wait, 2*time.Second) {
		_, _, err := c.l.try(ctx, excuseScript, c.Turn, c.token)
		if err == nil {
			c.l.call(ctx, c.Turn)
			return nil
		}
		select {
		case <-ctx.Done():
			return err
		case <-time.After(wait):
		}
	}
}

// Expires is when the lease ends unless it is renewed.
func (c *Claim) Expires() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.leased.Add(Lease)
}

// Renew keeps the lease and reports whether signals wait that Signals has not
// returned. draining tells Redis that this process is about to leave, so that
// being killed does not count as a crash.
func (c *Claim) Renew(ctx context.Context, draining bool) (accepted uint64, err error) {
	started := time.Now()
	status, r, err := c.l.try(ctx, renewScript, c.Turn, c.token, c.Epoch, Lease.Milliseconds(), draining)
	if err != nil {
		return 0, err
	}
	if status != "ok" {
		return 0, ErrLost
	}
	c.mu.Lock()
	c.leased = started
	c.mu.Unlock()
	return uint64(number(r[0])), nil
}

// Signals returns what arrived since the last call.
func (c *Claim) Signals(ctx context.Context) ([]Received, error) {
	read, cancel := context.WithTimeout(ctx, redisdb.Timeout)
	defer cancel()
	head, err := c.l.db.HMGet(read, c.l.key(c.Turn, "head"), "accepted", "stop").Result()
	if err != nil {
		return nil, err
	}
	if head[0] == nil {
		return nil, ErrLost
	}
	accepted, stop := uint64(number(head[0])), uint64(number(head[1]))
	if accepted <= c.Read {
		return nil, nil
	}
	seqs := make([]uint64, 0, accepted-c.Read)
	for seq := c.Read + 1; seq <= accepted; seq++ {
		seqs = append(seqs, seq)
	}
	skip := stop > c.Read
	var reads context.Context
	if skip {
		// What the object store does not return at once does not matter to a turn
		// that is stopped.
		reads, cancel = context.WithTimeout(ctx, 2*redisdb.Timeout)
	} else {
		reads, cancel = c.untilStopped(ctx, c.Read)
	}
	defer cancel()
	// A withdrawn steer leaves a gap.
	out, err := c.l.bodies(reads, c.Turn, seqs, skip)
	if err != nil && !skip && reads.Err() != nil && ctx.Err() == nil {
		return c.Signals(ctx) // The stop is one of them now.
	}
	if err == nil {
		c.Read = accepted
	}
	return out, err
}

// Steers returns the steers that wait to be adopted.
func (c *Claim) Steers(ctx context.Context) ([]Received, error) { return c.l.pending(ctx, c.Turn) }

type Dispatch struct{ ID, Executor string }

type Change struct {
	// Delete happens first, so Set may write the same names anew.
	Delete []string
	Set    map[string][]byte
	// Adopt takes steers into the turn. They cannot be withdrawn afterwards. One
	// that was withdrawn before refuses the change.
	Adopt []string
	Open  []Dispatch
	// Events are delivered to the host in order, each until it is confirmed.
	Events [][]byte
	// Current refuses the change when a signal arrived after Read.
	Current bool
	// Progress is set when a step completed: an answer or a tool result.
	Progress bool
	// Trace is what people read later about how this came about, or nil.
	Trace *Trace

	phase    Phase
	park     string
	deadline time.Time
}

// Save records the change and that the state now covers all signals read.
func (c *Claim) Save(ctx context.Context, change Change) error {
	deadline := int64(0)
	if !change.deadline.IsZero() {
		deadline = change.deadline.UnixMilli()
	}
	sizes := maps.Clone(c.sizes)
	if sizes == nil {
		sizes = map[string]int{}
	}
	for _, k := range change.Delete {
		delete(sizes, k)
	}
	objects := false
	var set []any
	uploads, done := c.uploads(ctx, change.Set)
	defer done()
	for _, k := range slices.Sorted(maps.Keys(change.Set)) {
		stored, outside, err := c.l.pack(ctx, uploads, c.Turn, change.Set[k], moved)
		if err != nil {
			return errors.Join(ErrLost, err) // Only the end of the context gets here.
		}
		objects = objects || outside
		sizes[k] = len(change.Set[k])
		set = append(set, k, stored)
	}
	args := []any{c.token, c.Epoch, random(), c.rev, c.Read, change.Current, string(change.phase), change.park, deadline, change.Progress, total(sizes), objects}
	args = append(args, len(change.Delete))
	for _, k := range change.Delete {
		args = append(args, k)
	}
	args = append(append(args, len(set)), set...)
	args = append(args, len(change.Adopt))
	for _, id := range change.Adopt {
		args = append(args, id)
	}
	args = append(args, 2*len(change.Open))
	for _, d := range change.Open {
		args = append(args, d.ID, d.Executor)
	}
	args = append(args, len(change.Events))
	for _, e := range change.Events {
		args = append(args, e)
	}
	args = append(args, change.Trace.args(c.l.untraced.Load())...)
	if change.Trace != nil && !c.traced {
		c.traced = c.l.expectTrace(ctx, c.Turn) == nil
	}
	r, err := c.retry(ctx, saveScript, args...)
	if err != nil {
		if objects {
			c.l.leftover(ctx, c.Turn)
		}
		return err
	}
	c.rev, c.Seen, c.Untraced = uint64(number(r[0])), c.Read, number(r[1]) == 1
	if change.phase != "" {
		c.Phase, c.Park = change.phase, change.park
	}
	if change.Progress {
		c.Crashes = 0
	}
	c.measure(sizes)
	c.Objects = c.Objects || objects
	for _, k := range change.Delete {
		delete(c.Parts, k)
	}
	for k := range change.Set {
		c.Parts[k] = []byte{}
	}
	return nil
}

// Enter records that the turn is about to wait. A signal that arrived after
// Read is handled first. Wait follows once the rows are written.
func (c *Claim) Enter(ctx context.Context, park string, deadline time.Time, change Change) error {
	change.phase, change.park, change.deadline, change.Current = Parking, park, deadline, true
	return c.Save(ctx, change)
}

// Wait gives the lease up until a signal or the deadline wakes the turn. A
// signal that came in since Enter does so at once.
func (c *Claim) Wait(ctx context.Context, events ...[]byte) error {
	return c.settle(ctx, "parked", events, 0, "")
}

// Seal fixes the outcome. Signals that arrive later find an ended turn.
func (c *Claim) Seal(ctx context.Context, change Change) error {
	change.phase, change.Current = Sealed, true
	return c.Save(ctx, change)
}

// Finish follows the commit. Only the event is kept until it is confirmed.
func (c *Claim) Finish(ctx context.Context, event []byte) error {
	return c.settle(ctx, "finished", [][]byte{event}, 0, "")
}

// Release puts the turn back into the queue. With leave set it prefers another
// release for a while.
func (c *Claim) Release(ctx context.Context, delay time.Duration, leave bool) error {
	avoid := ""
	if leave {
		avoid = c.l.cfg.Release
	}
	return c.settle(ctx, "released", nil, delay, avoid)
}

func (c *Claim) settle(ctx context.Context, result string, events [][]byte, delay time.Duration, avoid string) error {
	args := []any{c.token, c.Epoch, random(), result, delay.Milliseconds(), avoid}
	for _, event := range events {
		args = append(args, event)
	}
	_, err := c.retry(ctx, settleScript, args...)
	return err
}

// retry repeats a script whose reply was lost. The scripts recognize a change
// they already made. It gives up when the lease can have ended.
//
// Once begun, a change does not end with ctx: one that gives the lease up makes
// the next renewal fail, which cancels ctx. It is tried once more then.
func (c *Claim) retry(ctx context.Context, s *redis.Script, args ...any) ([]any, error) {
	if err := ctx.Err(); err != nil {
		return nil, errors.Join(ErrLost, err)
	}
	behind := 0
	for wait := 50 * time.Millisecond; ; wait = min(2*wait, time.Second) {
		last := ctx.Err() != nil
		status, r, err := c.l.run(context.WithoutCancel(ctx), s, c.Turn, args...)
		if errors.Is(err, agenda.ErrBehind) {
			// The change is made. After a few times the lists are left to the
			// watchdog.
			if behind++; behind == 3 || last || status != "ok" {
				err = nil
			}
		}
		if err == nil {
			switch status {
			case "ok":
				return r, nil
			case "stale":
				return nil, ErrLost
			case "ahead":
				return nil, ErrAhead
			case "withdrawn":
				return nil, ErrWithdrawn
			}
			return nil, unexpected(status)
		}
		if last || time.Now().Add(wait).After(c.Expires()) {
			return nil, errors.Join(ErrLost, err)
		}
		select {
		case <-ctx.Done():
		case <-time.After(wait):
		}
	}
}
