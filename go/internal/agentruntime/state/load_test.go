package state

import (
	"cmp"
	"context"
	"fmt"
	"maps"
	"os"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/redis/go-redis/v9"

	"github.com/lobehub/lobehub/go/internal/redisdb"
	"github.com/lobehub/lobehub/go/internal/testutil/testredis"
)

// tally counts the commands of each list, and what they carry. A serverless
// service bills a KiB, and lets one hash slot take only so many a second.
type tally struct {
	mu    sync.Mutex
	calls map[string]int
	bytes map[string]int
}

func (*tally) DialHook(next redis.DialHook) redis.DialHook { return next }

func (c *tally) ProcessHook(next redis.ProcessHook) redis.ProcessHook {
	return func(ctx context.Context, cmd redis.Cmder) error {
		c.add(cmd)
		return next(ctx, cmd)
	}
}

func (c *tally) ProcessPipelineHook(next redis.ProcessPipelineHook) redis.ProcessPipelineHook {
	return func(ctx context.Context, cmds []redis.Cmder) error {
		for _, cmd := range cmds {
			c.add(cmd)
		}
		return next(ctx, cmds)
	}
}

func (c *tally) add(cmd redis.Cmder) {
	name, size := "no list", 0
	for _, arg := range cmd.Args() {
		text := fmt.Sprint(arg)
		size += len(text)
		if strings.HasPrefix(text, "agent:") && name == "no list" {
			if name = "a turn"; !strings.Contains(text, "{") {
				name = text[strings.LastIndexByte(text, ':')+1:]
			}
		}
	}
	c.mu.Lock()
	c.calls[name]++
	c.bytes[name] += size
	c.mu.Unlock()
}

// TestWorkersDoNotRaceForTheSameEvent has many workers look for events at once. If
// all of them began with the oldest one, each event would cost a command for every
// worker, and all of them on the one slot of the list.
func TestWorkersDoNotRaceForTheSameEvent(t *testing.T) {
	const events, workers = 256, 32
	f := setup(t)
	host := New(f.db, Config{Deployment: f.dep, Worker: "host"})
	for n := range events {
		f.start(host, fmt.Sprint("t", n))
		c, _, err := host.Next(f.ctx, Room{})
		f.ok(err)
		f.ok(c.Seal(f.ctx, Change{}))
		f.ok(c.Finish(f.ctx, []byte("end")))
	}
	seen := &tally{calls: map[string]int{}, bytes: map[string]int{}}
	db, err := redisdb.Open(testredis.URL(t), f.dep, 64)
	f.ok(err)
	t.Cleanup(func() { db.Close() })
	db.AddHook(seen)
	var taken atomic.Int64
	var all sync.WaitGroup
	for n := range workers {
		l := New(db, Config{Deployment: f.dep, Worker: fmt.Sprint("w", n)})
		all.Go(func() {
			for taken.Load() < events {
				e, err := l.NextEvent(f.ctx, time.Minute)
				if err != nil {
					t.Error(err)
					return
				}
				if e == nil {
					continue
				}
				taken.Add(1)
				if err = e.Confirm(f.ctx); err != nil {
					t.Error(err)
				}
			}
		})
	}
	all.Wait()
	if taken.Load() != events {
		t.Error(taken.Load(), "events were taken")
	}
	t.Log(seen.calls)
	if each := float64(seen.calls["a turn"]) / events; each > 12 {
		t.Errorf("an event cost %.1f commands of its turn", each)
	}
}

// TestWorkersDoNotRaceForTheSameTurn is the same for turns that a worker can claim,
// as after a deployment that all workers left at once.
func TestWorkersDoNotRaceForTheSameTurn(t *testing.T) {
	const turns, workers = 256, 32
	f := setup(t)
	host := New(f.db, Config{Deployment: f.dep, Worker: "host"})
	for n := range turns {
		f.start(host, fmt.Sprint("t", n))
	}
	seen := &tally{calls: map[string]int{}, bytes: map[string]int{}}
	db, err := redisdb.Open(testredis.URL(t), f.dep, 64)
	f.ok(err)
	t.Cleanup(func() { db.Close() })
	db.AddHook(seen)
	var taken atomic.Int64
	var all sync.WaitGroup
	for n := range workers {
		l := New(db, Config{Deployment: f.dep, Worker: fmt.Sprint("w", n)})
		all.Go(func() {
			for taken.Load() < turns {
				c, _, err := l.Next(f.ctx, Room{})
				if err != nil {
					t.Error(err)
					return
				}
				if c != nil {
					taken.Add(1)
				}
			}
		})
	}
	all.Wait()
	t.Log(seen.calls)
	if each := float64(seen.calls["a turn"]) / turns; each > 12 {
		t.Errorf("a claim cost %.1f commands of its turn", each)
	}
}

// TestManyTurnsAtOnce holds many turns at the same time, as many workers do. It
// says how long a turn waits for a worker and what each list has to take. A
// Redis that is too slow for a while makes commands fail. As in a deployment, a
// start is repeated, another worker goes on with a turn and the watchdog finds
// what the lists forgot, so that every turn still ends and nothing stays.
func TestManyTurnsAtOnce(t *testing.T) {
	turns, _ := strconv.Atoi(os.Getenv("GO_TEST_TURNS"))
	if turns == 0 {
		t.Skip("set GO_TEST_TURNS=10000 to measure the lists under load")
	}
	const slots, work, starting = 16, 30 * time.Second, 20 * time.Second
	f := setup(t)
	seen := &tally{calls: map[string]int{}, bytes: map[string]int{}}
	// Processes share connections here: a laptop has no room for those of all.
	pool := make([]*redis.Client, 16)
	for i := range pool {
		db, err := redisdb.Open(testredis.URL(t), f.dep, 32)
		f.ok(err)
		t.Cleanup(func() { db.Close() })
		db.AddHook(seen)
		pool[i] = db
	}
	ctx, stop := context.WithCancel(f.ctx)
	defer stop()
	var held, most, renewals, late, repeated, lost, repaired atomic.Int64
	var troubles sync.Map
	trouble := func(err error) {
		if ctx.Err() == nil {
			n, _ := troubles.LoadOrStore(regexp.MustCompile(`[\d.:]+->`).ReplaceAllString(err.Error(), ""), new(atomic.Int64))
			n.(*atomic.Int64).Add(1)
		}
	}
	var ended sync.Map
	var mu sync.Mutex
	var waited []time.Duration
	var others sync.WaitGroup
	one := func(l *Ledger, c *Claim) error {
		if err := c.Open(ctx); err != nil {
			return err
		}
		tick := time.NewTicker(Lease / 4)
		defer tick.Stop()
		for end := time.Now().Add(work); time.Now().Before(end); {
			<-tick.C
			if time.Until(c.Expires()) < Lease/2 {
				late.Add(1)
			}
			if _, err := c.Renew(ctx, false); err != nil {
				return err
			}
			renewals.Add(1)
			if err := c.Save(ctx, Change{Set: map[string][]byte{"state": noise(2000)}, Progress: true}); err != nil {
				return err
			}
		}
		if err := c.Seal(ctx, Change{}); err != nil {
			return err
		}
		return c.Finish(ctx, []byte("end"))
	}
	for n := range (turns + slots - 1) / slots * 5 / 4 {
		l := New(pool[n%len(pool)], Config{Deployment: f.dep, Worker: fmt.Sprint("w", n)})
		due, free := make(chan struct{}, 1), make(chan struct{}, slots)
		nudge := func() {
			select {
			case due <- struct{}{}:
			default:
			}
		}
		if n < len(pool) { // One connection per process hears of new turns.
			others.Go(func() { l.Watch(ctx, func(string) { nudge() }) })
		}
		others.Go(func() {
			// Everybody looks once a second, not all of them at once.
			time.Sleep(time.Duration(n%100) * 10 * time.Millisecond)
			tick := time.NewTicker(time.Second)
			defer tick.Stop()
			for ctx.Err() == nil {
				for len(free) < slots {
					c, _, err := l.Next(ctx, Room{})
					if err != nil {
						trouble(err)
					}
					if c == nil {
						break
					}
					mu.Lock()
					waited = append(waited, time.Since(c.Queued))
					mu.Unlock()
					free <- struct{}{}
					most.Store(max(most.Load(), held.Add(1)))
					others.Go(func() {
						defer func() { <-free; held.Add(-1); nudge() }()
						if err := one(l, c); err != nil {
							lost.Add(1)
							trouble(err)
						}
					})
				}
				for {
					e, err := l.NextEvent(ctx, time.Minute)
					if err == nil && e != nil {
						ended.Store(e.Turn, true)
						err = e.Confirm(ctx)
					}
					if err != nil {
						trouble(err)
					}
					if err != nil || e == nil {
						break
					}
				}
				select {
				case <-ctx.Done():
				case <-due:
				case <-tick.C:
				}
			}
		})
	}
	began := time.Now()
	host := New(pool[0], Config{Deployment: f.dep, Worker: "host"})
	var starts sync.WaitGroup
	for n := range turns {
		time.Sleep(time.Until(began.Add(starting * time.Duration(n) / time.Duration(turns))))
		starts.Go(func() {
			for body := noise(4000); ctx.Err() == nil; time.Sleep(time.Second) {
				err := f.begin(host, fmt.Sprint("t", n), body)
				if err == nil {
					return
				}
				repeated.Add(1)
				trouble(err)
			}
		})
	}
	starts.Wait()
	others.Go(func() {
		tick := time.NewTicker(10 * time.Second)
		defer tick.Stop()
		for cursor := uint64(0); ctx.Err() == nil; {
			page, next, err := host.Check(ctx, cursor, 256)
			if err != nil {
				trouble(err)
			}
			for _, turn := range page {
				if turn.Repaired {
					repaired.Add(1)
				}
			}
			if cursor = next; cursor == 0 || err != nil {
				select {
				case <-ctx.Done():
				case <-tick.C:
				}
			}
		}
	})
	count := func() (n int) {
		ended.Range(func(any, any) bool { n++; return true })
		return n
	}
	for end := time.Now().Add(5 * time.Minute); count() < turns; time.Sleep(100 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatal("only", count(), "turns ended,", held.Load(), "still run")
		}
	}
	took := time.Since(began)
	// Somebody who looked at an event while another process confirmed it can put a
	// reminder of it back. It is found out as soon as it is due, a minute later.
	for end := time.Now().Add(80 * time.Second); len(f.left()) > 0 && time.Now().Before(end); {
		time.Sleep(200 * time.Millisecond)
	}
	stop()
	others.Wait()
	slices.Sort(waited)
	// A worker that lost a turn did so because of Redis, and nobody else took one twice.
	if again := len(waited) - turns; again > int(lost.Load()+repeated.Load()) {
		t.Error("turns were claimed", len(waited), "times, but only", lost.Load(), "were lost")
	}
	t.Logf("%d starts repeated, %d turns taken over, %d found by the watchdog", repeated.Load(), lost.Load(), repaired.Load())
	troubles.Range(func(what, n any) bool { t.Log(n.(*atomic.Int64).Load(), what); return true })
	t.Logf("%d turns in %s, %d at once, %d renewals of which %d came late; waited p50 %s, p99 %s, max %s", turns, took.Round(time.Second), most.Load(), renewals.Load(), late.Load(),
		waited[len(waited)/2], waited[len(waited)*99/100], waited[len(waited)-1])
	for _, name := range slices.SortedFunc(maps.Keys(seen.calls), func(a, b string) int { return cmp.Compare(seen.calls[b], seen.calls[a]) }) {
		t.Logf("%-10s %8d commands, %6.0f a second, %5d bytes each", name, seen.calls[name], float64(seen.calls[name])/took.Seconds(), seen.bytes[name]/seen.calls[name])
	}
	for _, line := range strings.Split(f.db.Info(f.ctx, "commandstats").Val(), "\n") {
		if strings.Contains(line, "eval") || strings.Contains(line, "zrangebyscore") {
			t.Log(strings.TrimSpace(line))
		}
	}
	if left := f.left(); len(left) > 0 {
		t.Error("these stay:", left)
	}
}
