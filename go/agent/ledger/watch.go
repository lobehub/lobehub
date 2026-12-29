package ledger

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"time"

	"github.com/redis/go-redis/v9"

	"github.com/lobehub/lobehub/go/agent/durable"
	"github.com/lobehub/lobehub/go/agent/fleet"
)

// LostPart is set in a turn whose execution state is gone.
const LostPart = "lost"

var (
	restoreScript = script("restore")
	checkScript   = script("check")
	wakeScript    = script("wake")
)

// Health is what somebody who looks after the turns learns about one.
type Health struct {
	Turn string
	// Repaired is set when nobody would have found the turn anymore.
	Repaired bool
	// Crashes counts the workers the turn lost in a row.
	Crashes int
	// Free is set when no worker holds the turn.
	Free bool
}

// Check looks at a page of the unfinished turns of one partition, and puts
// those back into the queue that are missing from it. Every process that does
// this may repeat it. It returns where the next page begins, or 0.
func (l *Ledger) Check(ctx context.Context, partition int, cursor uint64, page int64) ([]Health, uint64, error) {
	read, cancel := context.WithTimeout(ctx, durable.Timeout)
	defer cancel()
	found, next, err := l.db.HScan(read, l.index(partition, "turns"), cursor, "", page).Result()
	if err != nil {
		return nil, cursor, err
	}
	var ids []string
	for i := 0; i+1 < len(found); i += 2 {
		ids = append(ids, found[i])
	}
	if len(ids) == 0 {
		return nil, next, nil
	}
	replies := make([]*redis.Cmd, len(ids))
	if _, err = l.db.Pipelined(read, func(p redis.Pipeliner) error {
		checkScript.Load(read, p)
		for i, id := range ids {
			replies[i] = checkScript.EvalSha(read, p, l.keys(id), id)
		}
		return nil
	}); err != nil {
		return nil, cursor, fmt.Errorf("execution state: %w", err)
	}
	all := make([]Health, len(ids))
	for i, reply := range replies {
		r, err := reply.Slice()
		if err != nil || len(r) != 4 {
			return nil, cursor, errors.Join(errors.New("execution state: a turn cannot be checked"), err)
		}
		all[i] = Health{Turn: ids[i], Repaired: number(r[1]) == 1, Crashes: int(number(r[2])), Free: number(r[3]) == 1}
	}
	return all, next, nil
}

// Unfinished is a turn as Walk found it.
type Unfinished struct {
	Turn string
	// Parked is set while it waits and no worker has it.
	Parked bool
	// Catalog is the hash of the catalog that it refers to, or empty.
	Catalog    string
	epoch, rev string
}

// Walk reads a page of the unfinished turns of one partition, like Check, and
// changes nothing.
func (l *Ledger) Walk(ctx context.Context, partition int, cursor uint64, page int64) ([]Unfinished, uint64, error) {
	ctx, cancel := context.WithTimeout(ctx, durable.Timeout)
	defer cancel()
	found, next, err := l.db.HScan(ctx, l.index(partition, "turns"), cursor, "", page).Result()
	if err != nil {
		return nil, cursor, err
	}
	heads := make([]*redis.SliceCmd, len(found)/2)
	if _, err = l.db.Pipelined(ctx, func(p redis.Pipeliner) error {
		for i := range heads {
			heads[i] = p.HMGet(ctx, l.key(found[2*i], "head"), "phase", "epoch", "rev", "token", "catalog")
		}
		return nil
	}); err != nil {
		return nil, cursor, err
	}
	all := make([]Unfinished, len(heads))
	for i, head := range heads {
		row := head.Val()
		all[i] = Unfinished{Turn: found[2*i], Parked: text(row[0]) == string(Parked) && text(row[3]) == "", epoch: text(row[1]), rev: text(row[2]), Catalog: text(row[4])}
	}
	return all, next, nil
}

// Wake has a worker look at a parked turn. It returns false when the turn went
// on since it was read, or is due already.
func (l *Ledger) Wake(ctx context.Context, u Unfinished) (bool, error) {
	status, _, err := l.run(ctx, wakeScript, u.Turn, u.epoch, u.rev, l.channel())
	if err != nil {
		return false, err
	}
	switch status {
	case "ok", "busy":
		return status == "ok", nil
	}
	return false, unexpected(status)
}

// Overdue counts the turns that nobody claimed for this long, and says how long
// the oldest of them waits. A turn that a worker holds is not due.
func (l *Ledger) Overdue(ctx context.Context, wait time.Duration) (count int64, oldest time.Duration, err error) {
	ctx, cancel := context.WithTimeout(ctx, durable.Timeout)
	defer cancel()
	now, err := l.db.Time(ctx).Result()
	if err != nil {
		return 0, 0, err
	}
	late := strconv.FormatInt(now.Add(-wait).UnixMilli(), 10)
	var counts [durable.Partitions]*redis.IntCmd
	var first [durable.Partitions]*redis.ZSliceCmd
	if _, err = l.db.Pipelined(ctx, func(p redis.Pipeliner) error {
		for i := range durable.Partitions {
			counts[i] = p.ZCount(ctx, l.index(i, "due"), "-inf", late)
			first[i] = p.ZRangeByScoreWithScores(ctx, l.index(i, "due"), &redis.ZRangeBy{Min: "-inf", Max: late, Count: 1})
		}
		return nil
	}); err != nil {
		return 0, 0, err
	}
	for i := range durable.Partitions {
		count += counts[i].Val()
		for _, z := range first[i].Val() {
			oldest = max(oldest, now.Sub(time.UnixMilli(int64(z.Score))))
		}
	}
	return count, oldest, nil
}

// Load is how much there is to do.
type Load struct {
	// Due are turns that no worker has and that could go on, Oldest is how long
	// the first of them waits.
	Due    int64
	Oldest time.Duration
	// Unfinished are all turns with an execution state, Unconfirmed those with
	// an event that the host has not confirmed.
	Unfinished, Unconfirmed int64
}

func (l *Ledger) Load(ctx context.Context) (Load, error) {
	due, oldest, err := l.Overdue(ctx, 0)
	if err != nil {
		return Load{}, err
	}
	ctx, cancel := context.WithTimeout(ctx, durable.Timeout)
	defer cancel()
	var turns, events [durable.Partitions]*redis.IntCmd
	if _, err = l.db.Pipelined(ctx, func(p redis.Pipeliner) error {
		for i := range durable.Partitions {
			turns[i], events[i] = p.HLen(ctx, l.index(i, "turns")), p.ZCard(ctx, l.index(i, "outbox"))
		}
		return nil
	}); err != nil {
		return Load{}, err
	}
	out := Load{Due: due, Oldest: oldest}
	for i := range durable.Partitions {
		out.Unfinished += turns[i].Val()
		out.Unconfirmed += events[i].Val()
	}
	return out, nil
}

// Refused lists turns whose oldest event the host did not take that often.
func (l *Ledger) Refused(ctx context.Context, tries int64, most int64) ([]string, error) {
	ctx, cancel := context.WithTimeout(ctx, durable.Timeout)
	defer cancel()
	var out []string
	for i := range durable.Partitions {
		ids, err := l.db.ZRange(ctx, l.index(i, "outbox"), 0, most-1).Result()
		if err != nil {
			return nil, err
		}
		if len(ids) == 0 {
			continue
		}
		tried := make([]*redis.StringCmd, len(ids))
		if _, err = l.db.Pipelined(ctx, func(p redis.Pipeliner) error {
			for i, id := range ids {
				tried[i] = p.HGet(ctx, l.key(id, "head"), "deliveries")
			}
			return nil
		}); err != nil && !errors.Is(err, redis.Nil) {
			return nil, err
		}
		for i, id := range ids {
			if n, _ := tried[i].Int64(); n >= tries {
				out = append(out, id)
			}
		}
	}
	return out, nil
}

// Missing returns those of the turns that have no execution state.
func (l *Ledger) Missing(ctx context.Context, turns []string) ([]string, error) {
	ctx, cancel := context.WithTimeout(ctx, durable.Timeout)
	defer cancel()
	found := make([]*redis.IntCmd, len(turns))
	if _, err := l.db.Pipelined(ctx, func(p redis.Pipeliner) error {
		for i, id := range turns {
			found[i] = p.Exists(ctx, l.key(id, "head"))
		}
		return nil
	}); err != nil {
		return nil, err
	}
	var out []string
	for i, id := range turns {
		if found[i].Val() == 0 {
			out = append(out, id)
		}
	}
	return out, nil
}

// Restore records a turn whose execution state is gone, so that it can be
// ended in the ordinary way. epoch is the last one the database saw. It does
// nothing when there is a state after all.
func (l *Ledger) Restore(ctx context.Context, turn, owner, group string, request []byte, epoch uint64) (bool, error) {
	status, _, err := l.run(ctx, restoreScript, turn, digest(owner), group, request, epoch, MaxCrashes, l.channel())
	if err != nil {
		return false, err
	}
	switch status {
	case "ok", "exists":
		return status == "ok", nil
	}
	return false, unexpected(status)
}

// Take claims one turn. It returns nil when the turn is not due.
func (l *Ledger) Take(ctx context.Context, turn string) (*Claim, error) {
	return l.claim(ctx, turn, false)
}

// Workers lists the processes of this deployment.
func (l *Ledger) Workers(ctx context.Context) ([]fleet.Worker, error) {
	return fleet.List(ctx, l.db, l.cfg.Deployment)
}

// Ping fails when Redis does not answer.
func (l *Ledger) Ping(ctx context.Context) error {
	ctx, cancel := context.WithTimeout(ctx, durable.Timeout)
	defer cancel()
	return l.db.Ping(ctx).Err()
}
