// Package agenda keeps the lists that remind the processes of a deployment of
// something to do: turns that a worker can claim, events for the host, traces to
// upload.
//
// Such a list has a hash slot of its own, so no script can change it together
// with the turn that it names. Therefore a list decides nothing. The record of
// the turn has the times, and whoever works on a turn asks the record first. The
// list follows right after the record. When that fails or two changes cross, one
// of these repairs it:
//
//   - A time that is too early leads somebody to the record, who finds out. See
//     Correct.
//   - One that is too late or missing is found by the watchdog, which compares
//     the lists with the records.
//
// A list gets earlier at any time. Only who knows its time may move it back or
// take it off, because a reminder that arrived meanwhile must stay.
package agenda

import (
	"context"
	_ "embed"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"time"

	"github.com/redis/go-redis/v9"

	"github.com/lobehub/lobehub/go/internal/redisdb"
)

//go:embed agenda.lua
var functions string

// Script returns a script whose source can use the functions of agenda.lua, with
// more in front of it. Only Run and Book.Reply can read its reply.
func Script(before, source string) *redis.Script {
	return redis.NewScript(functions + before + "\nlocal function main()\n" + source + "\nend\nlocal result = main()\nif result == nil then result = false end\nreturn {moves, result}")
}

// ErrBehind means that the record changed and a list did not follow. The
// watchdog repairs it, or the same change made once more.
var ErrBehind = errors.New("a list does not show the change yet")

// Book finds the lists of a deployment.
type Book struct {
	DB *redis.Client
	// Key returns the key of a list.
	Key func(list string) string
}

// Move is a change of a list: Old is what it shows if nothing else happened, and
// New what it should. Either is empty when the member is not on it.
type Move struct {
	List, Old, New string
	// Urgent is set for a time that has come. It counts whatever the list shows.
	Urgent bool
}

var moveScript = redis.NewScript(`
local shown = redis.call("ZSCORE", KEYS[1], ARGV[1])
local same = shown and ARGV[2] ~= "" and tonumber(shown) == tonumber(ARGV[2])
if ARGV[3] == "" then
  if same then redis.call("ZREM", KEYS[1], ARGV[1]) end
elseif ARGV[4] == "1" or not shown or same or tonumber(ARGV[3]) < tonumber(shown) then
  redis.call("ZADD", KEYS[1], ARGV[3], ARGV[1])
  return 1
end
return 0`)

// Run runs a script of a member and lets the lists follow. When only the latter
// fails, the reply is there together with ErrBehind.
func (b Book) Run(ctx context.Context, script *redis.Script, keys []string, member string, args ...any) (any, error) {
	reply, moves, err := b.Reply(script.Run(ctx, b.DB, keys, args...))
	if err != nil {
		return nil, err
	}
	return reply, b.Follow(ctx, member, moves)
}

// Reply takes apart what a script returned.
func (Book) Reply(cmd *redis.Cmd) (any, []Move, error) {
	parts, err := cmd.Slice()
	if err != nil {
		return nil, nil, err
	}
	if len(parts) == 0 {
		return nil, nil, errors.New("empty reply of a script")
	}
	raw, _ := parts[0].([]any)
	moves := make([]Move, 0, len(raw))
	for _, one := range raw {
		fields, _ := one.([]any)
		if len(fields) != 4 {
			return nil, nil, errors.New("invalid reply of a script")
		}
		text := func(i int) string { s, _ := fields[i].(string); return s }
		moves = append(moves, Move{List: text(0), Old: text(1), New: text(2), Urgent: text(3) == "1"})
	}
	if len(parts) < 2 {
		return nil, moves, nil
	}
	return parts[1], moves, nil
}

// Follow changes the lists. New entries come first: a member that is moved from
// one list to another is never on none. The record has changed already, so this
// happens even when the caller gave up meanwhile.
func (b Book) Follow(ctx context.Context, member string, moves []Move) error {
	if len(moves) == 0 {
		return nil
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), redisdb.Timeout)
	defer cancel()
	for _, leaving := range []bool{false, true} {
		var now []Move
		for _, m := range moves {
			if (m.New == "") == leaving && (m.New != "" || m.Old != "") {
				now = append(now, m)
			}
		}
		if len(now) == 0 {
			continue
		}
		if _, err := b.DB.Pipelined(ctx, func(p redis.Pipeliner) error {
			for _, m := range now {
				moveScript.Eval(ctx, p, []string{b.Key(m.List)}, member, m.Old, m.New, m.Urgent)
			}
			return nil
		}); err != nil {
			return fmt.Errorf("%w: %w", ErrBehind, err)
		}
	}
	return nil
}

// Item is a member of a list. At is its time as the list has it.
type Item struct {
	Member, At string
}

// Time is when the member became due.
func (i Item) Time() time.Time {
	at, _ := strconv.ParseFloat(i.At, 64)
	return time.UnixMilli(int64(at))
}

func item(z redis.Z) Item {
	member, _ := z.Member.(string)
	return Item{member, strconv.FormatFloat(z.Score, 'f', -1, 64)}
}

// Due returns the members of a list whose time has come, up to most of them, the
// first ones first.
func (b Book) Due(ctx context.Context, list string, most int) ([]Item, error) {
	ctx, cancel := context.WithTimeout(ctx, redisdb.Timeout)
	defer cancel()
	now, err := b.DB.Time(ctx).Result()
	if err != nil {
		return nil, err
	}
	return b.Until(ctx, list, now, most)
}

// Until is like Due for another moment.
func (b Book) Until(ctx context.Context, list string, end time.Time, most int) ([]Item, error) {
	ctx, cancel := context.WithTimeout(ctx, redisdb.Timeout)
	defer cancel()
	// The reminders of this millisecond have a fraction.
	found, err := b.DB.ZRangeByScoreWithScores(ctx, b.Key(list), &redis.ZRangeBy{Min: "-inf", Max: "(" + strconv.FormatInt(end.UnixMilli()+1, 10), Count: int64(most)}).Result()
	if err != nil {
		return nil, err
	}
	out := make([]Item, len(found))
	for i, z := range found {
		out[i] = item(z)
	}
	return out, nil
}

// First returns the first members of a list, whatever their time.
func (b Book) First(ctx context.Context, list string, most int64) ([]Item, error) {
	return b.from(ctx, list, "-inf", most)
}

func (b Book) from(ctx context.Context, list, at string, most int64) ([]Item, error) {
	ctx, cancel := context.WithTimeout(ctx, redisdb.Timeout)
	defer cancel()
	found, err := b.DB.ZRangeByScoreWithScores(ctx, b.Key(list), &redis.ZRangeBy{Min: at, Max: "+inf", Count: most}).Result()
	if err != nil {
		return nil, err
	}
	out := make([]Item, len(found))
	for i, z := range found {
		out[i] = item(z)
	}
	return out, nil
}

// Each shows look all members of a list, whatever their time, a page at a time
// and each of them once. Look may move them or take them off. That shifts the
// places of the others, so this goes on from a time and not from a place.
func (b Book) Each(ctx context.Context, list string, page int64, look func([]Item) error) error {
	shown := map[string]bool{}
	at, most := "-inf", page
	for {
		found, err := b.from(ctx, list, at, most)
		if err != nil {
			return err
		}
		more := int64(len(found)) == most
		if more {
			// Those with this time come again, and as many others.
			at, most = found[len(found)-1].At, page
			for _, one := range found {
				if one.At == at {
					most++
				}
			}
		}
		found = slices.DeleteFunc(found, func(one Item) bool { return shown[one.Member] })
		for _, one := range found {
			shown[one.Member] = true
		}
		if len(found) > 0 {
			if err = look(found); err != nil {
				return err
			}
		}
		if !more {
			return nil
		}
	}
}

// Seen is what a list shows for a member, next to its record.
type Seen struct {
	List, Record, Member string
	// At is empty when the member is not on the list.
	At string
}

// Look reads what a list shows for members of it.
func (b Book) Look(ctx context.Context, seen []Seen) error {
	if len(seen) == 0 {
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, redisdb.Timeout)
	defer cancel()
	scores := make([]*redis.FloatCmd, len(seen))
	if _, err := b.DB.Pipelined(ctx, func(p redis.Pipeliner) error {
		for i, one := range seen {
			scores[i] = p.ZScore(ctx, b.Key(one.List), one.Member)
		}
		return nil
	}); err != nil && !errors.Is(err, redis.Nil) {
		return err
	}
	for i := range seen {
		if at, err := scores[i].Result(); err == nil {
			seen[i].At = strconv.FormatFloat(at, 'f', -1, 64)
		} else if !errors.Is(err, redis.Nil) {
			return err
		}
	}
	return nil
}

// Correct makes lists show what the records say. What they show must have been
// read before. It returns the members that nobody would have found, or too late.
func (b Book) Correct(ctx context.Context, seen ...Seen) ([]Seen, error) {
	if len(seen) == 0 {
		return nil, nil
	}
	ctx, cancel := context.WithTimeout(ctx, 2*redisdb.Timeout)
	defer cancel()
	records := make([]*redis.StringCmd, len(seen))
	if _, err := b.DB.Pipelined(ctx, func(p redis.Pipeliner) error {
		for i, one := range seen {
			records[i] = p.HGet(ctx, one.Record, "at:"+one.List)
		}
		return nil
	}); err != nil && !errors.Is(err, redis.Nil) {
		return nil, err
	}
	var wrong []int
	for i, one := range seen {
		at, err := records[i].Result()
		if err != nil && !errors.Is(err, redis.Nil) {
			return nil, err
		}
		shown, _ := strconv.ParseFloat(one.At, 64)
		truth, _ := strconv.ParseFloat(at, 64)
		if shown == truth {
			continue
		}
		wrong = append(wrong, i)
	}
	if len(wrong) == 0 {
		return nil, nil
	}
	changed := make([]*redis.Cmd, len(wrong))
	if _, err := b.DB.Pipelined(ctx, func(p redis.Pipeliner) error {
		for n, i := range wrong {
			one := seen[i]
			changed[n] = moveScript.Eval(ctx, p, []string{b.Key(one.List)}, one.Member, one.At, records[i].Val(), false)
		}
		return nil
	}); err != nil {
		return nil, err
	}
	var late []Seen
	for n, i := range wrong {
		// Whoever changed the record may have changed the list since.
		done, _ := changed[n].Int()
		shown, _ := strconv.ParseFloat(seen[i].At, 64)
		truth, _ := strconv.ParseFloat(records[i].Val(), 64)
		if done == 1 && (seen[i].At == "" || shown > truth) {
			late = append(late, seen[i])
		}
	}
	return late, nil
}
