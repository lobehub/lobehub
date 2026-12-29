package ledger

import (
	"context"
	"errors"
	"maps"
	"slices"
	"strconv"
	"sync"
	"time"

	"github.com/redis/go-redis/v9"

	"github.com/lobehub/lobehub/go/agent/durable"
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
// Renew.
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
	// Parts is the saved state. Save keeps it current.
	Parts map[string][]byte
	// Read is the last signal handed out by Signals, Seen the last one that the
	// saved state covers.
	Read, Seen uint64
	// Untraced is set when there was no room for the trace of the last Save.
	Untraced bool
	// Queued is when the turn became due.
	Queued time.Time

	l      *Ledger
	rev    uint64
	token  string
	mu     sync.Mutex
	leased time.Time
}

type candidate struct {
	turn, group string
	due         float64
}

// Next claims the due turn whose group holds the fewest places here. running
// counts them. It returns nil when there is nothing to do.
func (l *Ledger) Next(ctx context.Context, running map[string]int, strained bool) (*Claim, string, error) {
	ready, err := l.due(ctx, "due", 64)
	if err != nil {
		return nil, "", err
	}
	slices.SortStableFunc(ready, func(a, b candidate) int {
		if d := running[a.group] - running[b.group]; d != 0 {
			return d
		}
		if a.due < b.due {
			return -1
		} else if a.due > b.due {
			return 1
		}
		return 0
	})
	for _, c := range ready {
		claim, err := l.claim(ctx, c.turn, strained)
		if err != nil {
			return nil, "", err
		}
		if claim != nil {
			claim.Queued = time.UnixMilli(int64(c.due))
			return claim, c.group, nil
		}
	}
	return nil, "", nil
}

func (l *Ledger) due(ctx context.Context, name string, limit int64) ([]candidate, error) {
	ctx, cancel := context.WithTimeout(ctx, durable.Timeout)
	defer cancel()
	now, err := l.db.Time(ctx).Result()
	if err != nil {
		return nil, err
	}
	pages := make([]*redis.ZSliceCmd, durable.Partitions)
	if _, err = l.db.Pipelined(ctx, func(p redis.Pipeliner) error {
		for i := range pages {
			pages[i] = p.ZRangeByScoreWithScores(ctx, l.index(i, name), &redis.ZRangeBy{Min: "-inf", Max: strconv.FormatInt(now.UnixMilli(), 10), Count: limit})
		}
		return nil
	}); err != nil {
		return nil, err
	}
	var out []candidate
	groups := make([]*redis.SliceCmd, durable.Partitions)
	_, err = l.db.Pipelined(ctx, func(p redis.Pipeliner) error {
		for i, page := range pages {
			var ids []string
			for _, z := range page.Val() {
				out = append(out, candidate{turn: text(z.Member), due: z.Score})
				ids = append(ids, text(z.Member))
			}
			if len(ids) > 0 {
				groups[i] = p.HMGet(ctx, l.index(i, "turns"), ids...)
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	at := 0
	for _, g := range groups {
		if g == nil {
			continue
		}
		for _, v := range g.Val() {
			out[at].group = text(v)
			at++
		}
	}
	return out, nil
}

func (l *Ledger) claim(ctx context.Context, turn string, strained bool) (*Claim, error) {
	token, leased := random(), time.Now()
	status, r, err := l.run(ctx, claimScript, turn, l.cfg.Worker, l.cfg.Release, token, Lease.Milliseconds(), strained)
	if err != nil {
		return nil, err
	}
	switch status {
	case "busy", "missing":
		return nil, nil
	case "ok":
	default:
		return nil, unexpected(status)
	}
	c := &Claim{
		Turn: turn, l: l, token: token, leased: leased, Phase: Phase(text(r[0])), Epoch: uint64(number(r[1])),
		rev: uint64(number(r[2])), Seen: uint64(number(r[3])), Read: uint64(number(r[3])),
		Crashes: int(number(r[5])), Woken: number(r[6]) == 1, Park: text(r[7]), Orphan: number(r[8]) == 1, Parts: map[string][]byte{},
	}
	read, cancel := context.WithTimeout(ctx, durable.Timeout)
	defer cancel()
	saved, err := l.db.HGetAll(read, l.key(turn, "parts")).Result()
	if err == nil && len(saved["start"]) == 0 {
		err = errors.New("execution state: turn without a request")
	}
	if err != nil {
		// Give it back. This is not a crash of the turn.
		return nil, errors.Join(err, c.Release(context.WithoutCancel(ctx), time.Second, false))
	}
	for k, v := range saved {
		c.Parts[k] = []byte(v)
	}
	return c, nil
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
	status, r, err := c.l.run(ctx, renewScript, c.Turn, c.token, c.Epoch, Lease.Milliseconds(), draining)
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
	ctx, cancel := context.WithTimeout(ctx, durable.Timeout)
	defer cancel()
	accepted, err := c.l.db.HGet(ctx, c.l.key(c.Turn, "head"), "accepted").Uint64()
	if errors.Is(err, redis.Nil) {
		return nil, ErrLost
	}
	if err != nil || accepted <= c.Read {
		return nil, err
	}
	seqs := make([]uint64, 0, accepted-c.Read)
	for seq := c.Read + 1; seq <= accepted; seq++ {
		seqs = append(seqs, seq)
	}
	// A withdrawn steer leaves a gap.
	out, err := c.l.bodies(ctx, c.Turn, seqs)
	if err == nil {
		c.Read = accepted
	}
	return out, err
}

// Steers returns the steers that wait to be adopted.
func (c *Claim) Steers(ctx context.Context) ([]Received, error) { return c.l.pending(ctx, c.Turn) }

type Dispatch struct{ ID, Executor string }

type Change struct {
	Set    map[string][]byte
	Delete []string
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
	args := []any{c.token, c.Epoch, random(), c.rev, c.Read, change.Current, string(change.phase), change.park, deadline, change.Progress}
	args = append(args, 2*len(change.Set))
	for _, k := range slices.Sorted(maps.Keys(change.Set)) {
		args = append(args, k, change.Set[k])
	}
	args = append(args, len(change.Delete))
	for _, k := range change.Delete {
		args = append(args, k)
	}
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
	args = append(args, change.Trace.args()...)
	r, err := c.retry(ctx, saveScript, args...)
	if err != nil {
		return err
	}
	c.rev, c.Seen, c.Untraced = uint64(number(r[0])), c.Read, number(r[1]) == 1
	if change.phase != "" {
		c.Phase, c.Park = change.phase, change.park
	}
	if change.Progress {
		c.Crashes = 0
	}
	for k, v := range change.Set {
		c.Parts[k] = v
	}
	for _, k := range change.Delete {
		delete(c.Parts, k)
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
func (c *Claim) retry(ctx context.Context, s *redis.Script, args ...any) ([]any, error) {
	for wait := 50 * time.Millisecond; ; wait = min(2*wait, time.Second) {
		status, r, err := c.l.run(ctx, s, c.Turn, args...)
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
		if ctx.Err() != nil || time.Now().Add(wait).After(c.Expires()) {
			return nil, errors.Join(ErrLost, err)
		}
		select {
		case <-ctx.Done():
			return nil, errors.Join(ErrLost, err)
		case <-time.After(wait):
		}
	}
}
