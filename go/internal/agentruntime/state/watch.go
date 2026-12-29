package state

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"strconv"
	"time"

	"github.com/redis/go-redis/v9"

	"github.com/lobehub/lobehub/go/internal/agenda"
	"github.com/lobehub/lobehub/go/internal/agentruntime/fleet"
	"github.com/lobehub/lobehub/go/internal/observe"
	"github.com/lobehub/lobehub/go/internal/redisdb"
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

const (
	// unborn is how long a turn may be listed without a state. A start gives up
	// long before.
	unborn = 10 * time.Minute
)

// page reads a part of the list of all turns.
func (l *Ledger) page(ctx context.Context, cursor uint64, most int64) (ids, entries []string, next uint64, err error) {
	ctx, cancel := context.WithTimeout(ctx, redisdb.Timeout)
	defer cancel()
	found, next, err := l.db.HScan(ctx, l.turns(), cursor, "", most).Result()
	if err != nil {
		return nil, nil, cursor, err
	}
	for i := 0; i+1 < len(found); i += 2 {
		ids, entries = append(ids, found[i]), append(entries, found[i+1])
	}
	return ids, entries, next, nil
}

// Check looks at a page of all turns and repairs the lists: a turn that ended is
// removed or announced again, one that nobody would find is due again. Every
// process that does this may repeat it. It returns where the next page begins, or
// 0.
func (l *Ledger) Check(ctx context.Context, cursor uint64, most int64) ([]Health, uint64, error) {
	ids, entries, next, err := l.page(ctx, cursor, most)
	if err != nil || len(ids) == 0 {
		return nil, next, err
	}
	now, err := l.db.Time(ctx).Result()
	if err != nil {
		return nil, cursor, err
	}
	seen := make([]agenda.Seen, 0, 2*len(ids))
	for _, id := range ids {
		for _, list := range []string{"due", "outbox"} {
			seen = append(seen, l.seen(list, agenda.Item{Member: id}))
		}
	}
	// The lists come first: whatever changes from here on does not count as lost.
	if err = l.book.Look(ctx, seen); err != nil {
		return nil, cursor, err
	}
	replies := make([]*redis.Cmd, len(ids))
	read, cancel := context.WithTimeout(ctx, redisdb.Timeout)
	defer cancel()
	if _, err = l.db.Pipelined(read, func(p redis.Pipeliner) error {
		for i, id := range ids {
			replies[i] = checkScript.Eval(read, p, l.keys(id))
		}
		return nil
	}); err != nil {
		return nil, cursor, fmt.Errorf("execution state: %w", err)
	}
	all := make([]Health, 0, len(ids))
	place := make(map[string]int, len(ids))
	var living []agenda.Seen
	for i, id := range ids {
		raw, moves, err := l.book.Reply(replies[i])
		r, _ := raw.([]any)
		switch {
		case err != nil || len(r) == 0:
			return nil, cursor, errors.Join(errors.New("execution state: a turn cannot be checked"), err)
		case text(r[0]) == "missing":
			if at, _ := listed(entries[i]); now.Sub(at) > unborn {
				if err = l.unlist(ctx, id, entries[i]); err != nil {
					return nil, cursor, err
				}
			}
			continue
		case len(r) != 4:
			return nil, cursor, errors.New("execution state: a turn cannot be checked")
		}
		if _, twice := place[id]; twice {
			continue
		}
		place[id] = len(all)
		living = append(living, seen[2*i], seen[2*i+1])
		// A turn whose state says that it is due nowhere was lost as well.
		all = append(all, Health{Turn: id, Repaired: len(moves) > 0 && number(r[3]) == 0, Crashes: int(number(r[1])), Free: number(r[2]) == 1})
	}
	late, err := l.book.Correct(ctx, living...)
	if err != nil {
		return nil, cursor, err
	}
	for _, one := range late {
		all[place[one.Member]].Repaired = true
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

// Walk reads a page of all turns, like Check, and changes nothing.
func (l *Ledger) Walk(ctx context.Context, cursor uint64, most int64) ([]Unfinished, uint64, error) {
	ids, _, next, err := l.page(ctx, cursor, most)
	if err != nil || len(ids) == 0 {
		return nil, next, err
	}
	ctx, cancel := context.WithTimeout(ctx, redisdb.Timeout)
	defer cancel()
	heads := make([]*redis.SliceCmd, len(ids))
	if _, err = l.db.Pipelined(ctx, func(p redis.Pipeliner) error {
		for i, id := range ids {
			heads[i] = p.HMGet(ctx, l.key(id, "head"), "phase", "epoch", "rev", "token", "catalog")
		}
		return nil
	}); err != nil {
		return nil, cursor, err
	}
	all := make([]Unfinished, len(heads))
	for i, head := range heads {
		row := head.Val()
		all[i] = Unfinished{Turn: ids[i], Parked: text(row[0]) == string(Parked) && text(row[3]) == "", epoch: text(row[1]), rev: text(row[2]), Catalog: text(row[4])}
	}
	return all, next, nil
}

// Wake has a worker look at a parked turn. It returns false when the turn went
// on since it was read, or is due already.
func (l *Ledger) Wake(ctx context.Context, u Unfinished) (bool, error) {
	status, _, err := l.try(ctx, wakeScript, u.Turn, u.epoch, u.rev)
	if err != nil {
		return false, err
	}
	switch status {
	case "ok", "busy":
		if status == "ok" {
			l.call(ctx, u.Turn)
		}
		return status == "ok", nil
	}
	return false, unexpected(status)
}

// Overdue counts the turns that nobody claimed for this long, and says how long
// the oldest of them waits. A turn that a worker holds is not due.
func (l *Ledger) Overdue(ctx context.Context, wait time.Duration) (count int, oldest time.Duration, err error) {
	ctx, cancel := context.WithTimeout(ctx, 2*redisdb.Timeout)
	defer cancel()
	now, err := l.db.Time(ctx).Result()
	if err != nil {
		return 0, 0, err
	}
	// With more than these, one that is on the list by mistake changes nothing.
	const most = 1024
	found, err := l.book.Until(ctx, "due", now.Add(-wait), most)
	if err != nil || len(found) == 0 {
		return 0, 0, err
	}
	truth := make([]*redis.StringCmd, len(found))
	if _, err = l.db.Pipelined(ctx, func(p redis.Pipeliner) error {
		for i, one := range found {
			truth[i] = p.HGet(ctx, l.key(one.Member, "head"), "at:due")
		}
		return nil
	}); err != nil && !errors.Is(err, redis.Nil) {
		return 0, 0, err
	}
	for _, one := range truth {
		at, _ := one.Float64()
		if since := now.Sub(time.UnixMilli(int64(at))); at > 0 && since >= wait {
			count++
			oldest = max(oldest, since)
		}
	}
	if len(found) == most {
		all, err := l.db.ZCount(ctx, l.book.Key("due"), "-inf", strconv.FormatInt(now.Add(-wait).UnixMilli(), 10)).Result()
		if err != nil {
			return 0, 0, err
		}
		count += max(0, int(all)-most)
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
	ctx, cancel := context.WithTimeout(ctx, redisdb.Timeout)
	defer cancel()
	turns, events := l.db.HLen(ctx, l.turns()), l.db.ZCard(ctx, l.book.Key("outbox"))
	if err := cmp.Or(turns.Err(), events.Err()); err != nil {
		return Load{}, err
	}
	return Load{Due: int64(due), Oldest: oldest, Unfinished: turns.Val(), Unconfirmed: events.Val()}, nil
}

// Refused lists turns whose oldest event the host did not take that often.
func (l *Ledger) Refused(ctx context.Context, tries int64, most int64) ([]string, error) {
	found, err := l.book.First(ctx, "outbox", most)
	if err != nil || len(found) == 0 {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, redisdb.Timeout)
	defer cancel()
	tried := make([]*redis.StringCmd, len(found))
	if _, err = l.db.Pipelined(ctx, func(p redis.Pipeliner) error {
		for i, one := range found {
			tried[i] = p.HGet(ctx, l.key(one.Member, "head"), "deliveries")
		}
		return nil
	}); err != nil && !errors.Is(err, redis.Nil) {
		return nil, err
	}
	var out []string
	for i, one := range found {
		if n, _ := tried[i].Int64(); n >= tries {
			out = append(out, one.Member)
		}
	}
	return out, nil
}

// Missing returns those of the turns that have no execution state. One that has a
// state and is not on the list of all turns is put there again.
func (l *Ledger) Missing(ctx context.Context, turns []string) ([]string, error) {
	if len(turns) == 0 {
		return nil, nil
	}
	read, cancel := context.WithTimeout(ctx, redisdb.Timeout)
	defer cancel()
	var entries *redis.SliceCmd
	found := make([]*redis.SliceCmd, len(turns))
	if _, err := l.db.Pipelined(read, func(p redis.Pipeliner) error {
		entries = p.HMGet(read, l.turns(), turns...)
		for i, id := range turns {
			found[i] = p.HMGet(read, l.key(id, "head"), "phase", "group")
		}
		return nil
	}); err != nil {
		return nil, err
	}
	var out []string
	for i, id := range turns {
		head := found[i].Val()
		if head[0] == nil {
			out = append(out, id)
		} else if entries.Val()[i] == nil {
			if err := l.register(ctx, id, text(head[1]), 0); err != nil {
				return nil, err
			}
			l.cfg.Log.Warn("a turn was not on the list of all turns", observe.OperationID, id)
		}
	}
	return out, nil
}

// Restore records a turn whose execution state is gone, so that it can be
// ended in the ordinary way. epoch is the last one the database saw. It does
// nothing when there is a state after all.
func (l *Ledger) Restore(ctx context.Context, turn, owner, group string, request []byte, epoch uint64) (bool, error) {
	if err := l.register(ctx, turn, group, 0); err != nil {
		return false, err
	}
	status, _, err := l.try(ctx, restoreScript, turn, digest(owner), group, request, epoch, MaxCrashes)
	if err != nil {
		return false, err
	}
	switch status {
	case "ok", "exists":
		if status == "ok" {
			l.call(ctx, turn)
		}
		return status == "ok", nil
	}
	return false, unexpected(status)
}

// Take claims one turn. It returns nil when the turn is not due.
func (l *Ledger) Take(ctx context.Context, turn string) (*Claim, error) {
	claim, _, err := l.claim(ctx, turn, Room{})
	return claim, err
}

// Workers lists the processes of this deployment.
func (l *Ledger) Workers(ctx context.Context) ([]fleet.Worker, error) {
	return fleet.List(ctx, l.db, l.cfg.Deployment)
}

// Ping fails when Redis does not answer.
func (l *Ledger) Ping(ctx context.Context) error {
	ctx, cancel := context.WithTimeout(ctx, redisdb.Timeout)
	defer cancel()
	return l.db.Ping(ctx).Err()
}
