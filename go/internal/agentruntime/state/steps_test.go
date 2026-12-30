package state

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/redis/go-redis/v9"

	"github.com/lobehub/lobehub/go/internal/redisdb"
	"github.com/lobehub/lobehub/go/internal/testutil/testredis"
)

var errDead = errors.New("the process is dead")

// mortal kills its process: after so many commands none reaches Redis any more.
type mortal struct {
	left atomic.Int64
	// die ends whatever the process does.
	die context.CancelFunc
}

// greets reports what the client sends by itself on a new connection. When it
// needs one differs from run to run, and would hide the last commands.
func greets(cmd redis.Cmder) bool {
	return slices.Contains([]string{"hello", "client", "select"}, cmd.Name())
}

func (m *mortal) DialHook(next redis.DialHook) redis.DialHook { return next }

func (m *mortal) ProcessHook(next redis.ProcessHook) redis.ProcessHook {
	return func(ctx context.Context, cmd redis.Cmder) error {
		if !greets(cmd) && m.left.Add(-1) < 0 {
			m.die()
			cmd.SetErr(errDead)
			return errDead
		}
		return next(ctx, cmd)
	}
}

func (m *mortal) ProcessPipelineHook(next redis.ProcessPipelineHook) redis.ProcessPipelineHook {
	return func(ctx context.Context, cmds []redis.Cmder) error {
		if !greets(cmds[0]) && m.left.Add(-1) < 0 {
			m.die()
			for _, cmd := range cmds {
				cmd.SetErr(errDead)
			}
			return errDead
		}
		return next(ctx, cmds)
	}
}

// age lets the time pass that the others wait for a silent process.
func (f *fixture) age(l *Ledger, turn string) {
	f.t.Helper()
	head := l.key(turn, "head")
	for _, list := range []string{"due", "outbox"} {
		if f.db.HExists(f.ctx, head, "at:"+list).Val() {
			f.ok(f.db.HSet(f.ctx, head, "at:"+list, 1).Err())
		}
		// Also of a turn that is gone, when its process died before it changed the list.
		if f.db.ZScore(f.ctx, l.book.Key(list), turn).Err() == nil {
			f.ok(f.db.ZAdd(f.ctx, l.book.Key(list), redis.Z{Score: 1, Member: turn}).Err())
		}
	}
	if f.db.Exists(f.ctx, head).Val() == 0 {
		if f.db.HExists(f.ctx, l.turns(), turn).Val() {
			f.ok(f.db.HSet(f.ctx, l.turns(), turn, "1:abc:group").Err())
		}
		return
	}
	if f.db.HGet(f.ctx, head, "leaseUntil").Val() != "" {
		f.ok(f.db.HSet(f.ctx, head, "leaseUntil", 1).Err())
	}
}

// A turn goes on whichever command was the last one of a process, and nothing of
// it stays behind.
func TestATurnSurvivesEveryStep(t *testing.T) {
	f := setup(t)
	die := &mortal{die: func() {}}
	db, err := redisdb.Open(testredis.URL(t), f.dep, 8)
	f.ok(err)
	t.Cleanup(func() { db.Close() })
	db.AddHook(die)
	content := noise(large + 1)
	for steps := int64(0); ; steps++ {
		turn, m := fmt.Sprint("t", steps), newMemory()
		// The first process does everything until it dies.
		doomed := New(db, Config{Deployment: f.dep, Worker: "doomed", Objects: m})
		first := *f
		first.ctx, die.die = context.WithCancel(f.ctx)
		die.left.Store(steps)
		started, done, err := first.life(doomed, turn, content)
		doomed.Cleared()
		die.die()
		survived := die.left.Load() >= 0
		if survived && err != nil {
			t.Fatal(err)
		}

		// The others find what it left.
		other := New(f.db, Config{Deployment: f.dep, Worker: "other", Objects: m})
		if !started {
			// LobeHub Server starts the turn again. It may be there already.
			if f.db.Exists(f.ctx, other.key(turn, "head")).Val() == 0 && steps%2 == 0 {
				// Or it gives up, and the entry goes.
				f.age(other, turn)
				_, _, err := other.Check(f.ctx, 0, 100)
				f.ok(err)
				if left := f.left(); len(left) != 0 {
					t.Fatalf("after %d commands: %q", steps, left)
				}
				continue
			}
			f.ok(f.begin(other, turn, content))
		}
		for try := 0; f.db.HExists(f.ctx, other.turns(), turn).Val(); try++ {
			if try == 20 {
				t.Fatalf("after %d commands the turn does not end: %v", steps, f.db.HGetAll(f.ctx, other.key(turn, "head")).Val())
			}
			f.age(other, turn)
			_, _, err := other.Check(f.ctx, 0, 100)
			f.ok(err)
			if f.db.HGet(f.ctx, other.key(turn, "head"), "phase").Val() == string(Parked) {
				f.ok(f.decide(turn)) // The user may have done so already.
			}
			if c := f.next(other); c != nil {
				if !slices.Equal(c.Parts[ContentPart], content) {
					t.Fatalf("after %d commands: other content", steps)
				}
				if _, _, err = f.work(other, c); err != nil {
					t.Fatalf("after %d commands: %v", steps, err)
				}
			}
			ended, err := f.confirm(other)
			f.ok(err)
			done = done || ended
			other.Cleared()
		}
		if !done {
			t.Fatalf("after %d commands: the host never heard of the end", steps)
		}
		// The recording is for the tracing package.
		for _, key := range f.left() {
			if key != other.book.Key("open") && key != other.book.Key("ended") && key != other.book.Key("final") && key != other.book.Key("upload") && !slices.Contains(TraceKeys(f.dep, turn), key) {
				t.Fatalf("after %d commands %s stays", steps, key)
			}
			f.db.Del(f.ctx, key)
		}
		if len(m.names()) != 0 {
			t.Fatalf("after %d commands: %q stay", steps, m.names())
		}
		if survived {
			t.Log("a turn takes", steps, "commands")
			return
		}
	}
}

// life is a whole turn: it starts, runs, waits for a decision and ends.
func (f *fixture) life(l *Ledger, turn string, content []byte) (started, done bool, err error) {
	if err = f.begin(l, turn, content); err != nil {
		return false, false, err
	}
	for range 2 {
		c, err := l.Take(f.ctx, turn)
		if err != nil || c == nil {
			return true, done, errors.Join(err, errors.New("not due"))
		}
		if err = c.Open(f.ctx); err != nil {
			return true, done, err
		}
		if _, _, err = f.work(l, c); err != nil {
			return true, done, err
		}
		if done, err = f.confirm(l); err != nil {
			return true, done, err
		}
	}
	return true, done, nil
}

// work does the next part of the turn, as its state says.
func (f *fixture) work(l *Ledger, c *Claim) (parked, ended bool, err error) {
	if c.Phase == Sealed {
		return false, true, c.Finish(f.ctx, []byte("end"))
	}
	if c.Phase == Parking {
		return true, false, c.Wait(f.ctx, []byte("parked"))
	}
	got, err := c.Signals(f.ctx)
	if err != nil {
		return false, false, err
	}
	if len(got) == 0 && c.Parts["decided"] == nil {
		if err = c.Save(f.ctx, Change{Set: map[string][]byte{"state": []byte("asked")}, Progress: true, Trace: &Trace{About: []byte("{}"), Items: []TraceItem{{Step: 0, Last: true, Body: []byte("{}")}}}}); err != nil {
			return false, false, err
		}
		if err = c.Enter(f.ctx, "p", time.Time{}, Change{}); err != nil {
			return false, false, err
		}
		if err = c.Wait(f.ctx, []byte("parked")); err != nil {
			return false, false, err
		}
		// The user decides, whoever runs the turn. LobeHub Server repeats that
		// until it hears of it.
		_, err = l.Signal(f.ctx, Signal{Turn: c.Turn, ID: "d", Kind: Decision, Subject: "a", Body: []byte("yes")})
		if err != nil {
			f.ok(f.decide(c.Turn))
		}
		return true, false, err
	}
	if len(got) > 0 {
		if err = c.Save(f.ctx, Change{Set: map[string][]byte{"decided": []byte("1")}}); err != nil {
			return false, false, err
		}
	}
	if err = c.Seal(f.ctx, Change{Trace: &Trace{About: []byte("{}"), End: []byte("{}")}}); err != nil {
		return false, false, err
	}
	return false, true, c.Finish(f.ctx, []byte("end"))
}

func (f *fixture) decide(turn string) error {
	_, err := f.worker("host", "").Signal(context.WithoutCancel(f.ctx), Signal{Turn: turn, ID: "d", Kind: Decision, Subject: "a", Body: []byte("yes")})
	return err
}

// confirm has the host take all events.
func (f *fixture) confirm(l *Ledger) (ended bool, err error) {
	for {
		e, err := l.NextEvent(f.ctx, time.Minute)
		if e == nil || err != nil {
			return ended, err
		}
		ended = ended || string(e.Body) == "end"
		if err = e.Confirm(f.ctx); err != nil {
			return ended, err
		}
	}
}

// A list may be lost while the turns are there, and the other way round.
func TestListsAndTurnsCanBeLostAlone(t *testing.T) {
	f := setup(t)
	l := f.worker("w", "")
	check := func() (repaired int) {
		t.Helper()
		all, _, err := l.Check(f.ctx, 0, 100)
		f.ok(err)
		for _, one := range all {
			if one.Repaired {
				repaired++
			}
		}
		return repaired
	}
	for _, turn := range []string{"queued", "waits", "runs", "ended"} {
		f.start(l, turn)
	}
	take := func(turn string) *Claim {
		t.Helper()
		c, err := l.Take(f.ctx, turn)
		return f.opened(c, err)
	}
	waits, runs, ended := take("waits"), take("runs"), take("ended")
	f.ok(waits.Enter(f.ctx, "p", time.Time{}, Change{}))
	f.ok(waits.Wait(f.ctx))
	f.ok(ended.Seal(f.ctx, Change{}))
	f.ok(ended.Finish(f.ctx, []byte("end")))

	f.ok(f.db.Del(f.ctx, l.book.Key("due")).Err())
	f.ok(f.db.Del(f.ctx, l.book.Key("outbox")).Err())
	if n := check(); n != 3 {
		t.Fatal(n, "were repaired")
	}
	due := f.db.ZRange(f.ctx, l.book.Key("due"), 0, -1).Val()
	if fmt.Sprint(due) != "[queued runs]" || f.db.ZScore(f.ctx, l.book.Key("outbox"), "ended").Err() != nil {
		t.Fatal(due)
	}
	if n := check(); n != 0 {
		t.Fatal(n, "were repaired again")
	}
	if c := f.next(l); c == nil || c.Turn != "queued" {
		t.Fatal("the turn that runs was taken away", c)
	}

	// The list of all turns comes back from the database.
	f.ok(f.db.Del(f.ctx, l.turns()).Err())
	missing, err := l.Missing(f.ctx, []string{"queued", "waits", "runs", "ended", "never"})
	f.ok(err)
	if fmt.Sprint(missing) != "[never]" || f.db.HLen(f.ctx, l.turns()).Val() != 4 {
		t.Fatal(missing)
	}
	// The lists name turns that are gone.
	for _, turn := range []string{"queued", "waits", "runs", "ended"} {
		f.ok(f.db.Del(f.ctx, l.keys(turn)...).Err())
		f.ok(f.db.HSet(f.ctx, l.turns(), turn, "1:abc:group").Err())
		f.ok(f.db.ZAdd(f.ctx, l.book.Key("due"), redis.Z{Score: 1, Member: turn}).Err())
	}
	if c := f.next(l); c != nil {
		t.Fatal(c)
	}
	if e, err := l.NextEvent(f.ctx, time.Minute); e != nil || err != nil {
		t.Fatal(e, err)
	}
	check()
	if left := f.left(); len(left) != 0 {
		t.Fatal(left)
	}
	_ = runs
}

// Workers race for a turn that gets a signal at the same time. It has one owner,
// and the signal is heard.
func TestWorkersRaceWhileASignalArrives(t *testing.T) {
	f := setup(t)
	host := f.worker("host", "")
	for n := range 40 {
		turn := fmt.Sprint("t", n)
		f.start(host, turn)
		c := f.claimed(f.worker("first", ""))
		f.ok(c.Enter(f.ctx, "p", time.Time{}, Change{}))
		var all sync.WaitGroup
		var mu sync.Mutex
		var owners []*Claim
		all.Go(func() { f.ok(c.Wait(f.ctx)) })
		all.Go(func() {
			_, err := host.Signal(f.ctx, Signal{Turn: turn, ID: "d", Kind: Decision, Subject: "a", Body: []byte("yes")})
			f.ok(err)
		})
		for i := range 2 {
			all.Go(func() {
				l := f.worker(fmt.Sprint("w", i), "")
				for end := time.Now().Add(5 * time.Second); time.Now().Before(end); time.Sleep(time.Millisecond) {
					got, _, err := l.Next(f.ctx, Room{})
					f.ok(err)
					mu.Lock()
					if got != nil {
						owners = append(owners, got)
					}
					over := len(owners) > 0
					mu.Unlock()
					if over {
						return
					}
				}
			})
		}
		all.Wait()
		if len(owners) != 1 || owners[0].Epoch != 2 {
			t.Fatal("owners:", len(owners))
		}
		got, err := owners[0].Signals(f.ctx)
		f.ok(err)
		if texts(got) != "yes" {
			t.Fatal("heard", texts(got))
		}
		f.ok(owners[0].Seal(f.ctx, Change{}))
		f.ok(owners[0].Finish(f.ctx, []byte("end")))
	}
}

// Reminders for the same millisecond differ by a fraction. All of them are due.
func TestATurnIsDueAtOnce(t *testing.T) {
	f := setup(t)
	l := f.worker("a", "")
	for n := range 200 {
		turn := fmt.Sprint("t", n)
		f.ok(f.begin(l, turn, nil))
		if c, err := l.Take(f.ctx, turn); err != nil || c == nil {
			t.Fatal(turn, c, err)
		}
	}
}

// A worker that is almost full leaves a large turn to another one, and takes the
// smaller ones behind it.
func TestALargeTurnWaitsForRoom(t *testing.T) {
	f := setup(t)
	l := f.worker("a", "")
	f.ok(f.begin(l, "large", noise(4000)))
	f.ok(f.begin(l, "small", noise(1000)))
	f.dueAt(l, "due", "large", 1)
	c, _, err := l.Next(f.ctx, Room{Most: 3000})
	if f.opened(c, err); c == nil || c.Turn != "small" {
		t.Fatalf("got %+v", c)
	}
	if size := len("request") + 1000; c.Size() != size {
		t.Fatal("size", c.Size(), size)
	}
	if c, _, err = l.Next(f.ctx, Room{Most: 3000}); c != nil || err != nil {
		t.Fatalf("got %+v %v", c, err)
	}
	// It stays first in the queue for whoever has the room.
	if c = f.claimed(l); c.Turn != "large" || c.Size() <= 3000 {
		t.Fatalf("got %s with %d", c.Turn, c.Size())
	}
	// Only to end it takes little.
	for range MaxCrashes - 1 {
		f.lose(l, "large")
		if c, err = l.Take(f.ctx, "large"); err != nil {
			t.Fatal(err)
		}
	}
	f.lose(l, "large")
	if c, _, err = l.Next(f.ctx, Room{Most: 3000}); err != nil || c == nil || c.Turn != "large" {
		t.Fatalf("got %+v %v", c, err)
	}
}

// ending does to a change that gives a lease up what the worker does meanwhile:
// it renews the lease, hears that it has none, and gives the turn up.
type ending struct {
	giveUp context.CancelCauseFunc
	claim  *Claim
	// mute loses the reply, too.
	mute bool
}

func (e *ending) DialHook(next redis.DialHook) redis.DialHook { return next }

func (e *ending) ProcessPipelineHook(next redis.ProcessPipelineHook) redis.ProcessPipelineHook {
	return next
}

func (e *ending) ProcessHook(next redis.ProcessHook) redis.ProcessHook {
	return func(ctx context.Context, cmd redis.Cmder) error {
		err := next(ctx, cmd)
		if c := e.claim; c != nil && err == nil && strings.HasPrefix(cmd.Name(), "eval") {
			e.claim = nil
			if _, lost := c.Renew(ctx, false); errors.Is(lost, ErrLost) {
				e.giveUp(ErrLost)
			}
			if e.mute {
				cmd.SetErr(errDead)
				return errDead
			}
		}
		return err
	}
}

// A lease that its owner gives up is not lost, and the lists still follow.
func TestARenewalDoesNotDisturbTheEnd(t *testing.T) {
	for name, end := range map[string]func(context.Context, *Claim) error{
		"wait":    func(ctx context.Context, c *Claim) error { return c.Wait(ctx, []byte("parked")) },
		"finish":  func(ctx context.Context, c *Claim) error { return c.Finish(ctx, []byte("end")) },
		"release": func(ctx context.Context, c *Claim) error { return c.Release(ctx, 0, false) },
	} {
		for _, mute := range []bool{false, true} {
			t.Run(fmt.Sprint(name, " mute ", mute), func(t *testing.T) {
				f := setup(t)
				db, err := redisdb.Open(testredis.URL(t), f.dep, 8)
				f.ok(err)
				t.Cleanup(func() { db.Close() })
				l := New(db, Config{Deployment: f.dep, Worker: "w"})
				f.start(l, "t")
				c := f.claimed(l)
				switch name {
				case "wait":
					f.ok(c.Enter(f.ctx, "p", time.Time{}, Change{}))
				case "finish":
					f.ok(c.Seal(f.ctx, Change{}))
				}
				// Redis has to know the script.
				f.ok(settleScript.Load(f.ctx, db).Err())
				ctx, giveUp := context.WithCancelCause(f.ctx)
				defer giveUp(nil)
				db.AddHook(&ending{giveUp: giveUp, claim: c, mute: mute})
				if err := end(ctx, c); err != nil {
					t.Fatal(err)
				}
				if ctx.Err() == nil {
					t.Fatal("the renewal did not come in between")
				}
				if h := f.check(l, "t"); h.Repaired {
					t.Fatal("a list did not follow")
				}
			})
		}
	}
}

// A turn that was given up changes nothing any more.
func TestNoChangeBeginsAfterTheTurnWasGivenUp(t *testing.T) {
	f := setup(t)
	l := f.worker("w", "")
	f.start(l, "t")
	c := f.claimed(l)
	ctx, giveUp := context.WithCancel(f.ctx)
	giveUp()
	if err := c.Save(ctx, Change{Set: map[string][]byte{"state": []byte("late")}}); !errors.Is(err, ErrLost) {
		t.Fatal(err)
	}
	f.lose(l, "t")
	if c = f.claimed(l); c.Parts["state"] != nil {
		t.Fatal("it was saved")
	}
}
