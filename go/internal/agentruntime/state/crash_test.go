package ledger

import (
	"errors"
	"testing"
	"time"
)

// waits is how long nobody may claim the turn, in seconds.
func (f *fixture) waits(l *Ledger, turn string) int {
	f.t.Helper()
	at, err := f.db.HGet(f.ctx, l.key(turn, "head"), "at:due").Float64()
	f.ok(err)
	now, err := f.db.Time(f.ctx).Result()
	f.ok(err)
	return int((time.Duration(at)*time.Millisecond - time.Duration(now.UnixMilli())*time.Millisecond + 500*time.Millisecond) / time.Second)
}

// What kills a worker every time may go away by itself. A turn is tried six times
// in more than 20 minutes, the second time at once.
func TestATurnWaitsLongerAfterEachCrash(t *testing.T) {
	f := setup(t)
	l := New(f.db, Config{Deployment: f.dep, Worker: "w"})
	f.start(l, "t")
	f.claimed(l)
	for i, want := range []int{0, 30, 120, 300, 900} {
		f.lose(l, "t")
		c := f.next(l)
		if want > 0 {
			if c != nil {
				t.Fatalf("claimed at once after %d crashes", i+1)
			}
			if left := f.waits(l, "t"); left != want {
				t.Fatalf("waits %ds after %d crashes, want %ds", left, i+1, want)
			}
			f.dueAt(l, "due", "t", 1)
			c = f.claimed(l)
		}
		if c == nil || c.Crashes != i+1 {
			t.Fatalf("got %+v, want %d crashes", c, i+1)
		}
	}
	// It only ends now, which is tried at once.
	f.lose(l, "t")
	c := f.claimed(l)
	if c.Crashes != MaxCrashes {
		t.Fatalf("%d crashes", c.Crashes)
	}
	// When the end fails as well, nobody tries it again and again.
	for i := range 3 {
		f.ok(c.Broke(f.ctx))
		if left := f.waits(l, "t"); f.next(l) != nil || left != 900 {
			t.Fatalf("waits %ds after its end failed %d times", left, i+1)
		}
		f.dueAt(l, "due", "t", 1)
		c = f.claimed(l)
	}
	f.lose(l, "t")
	if left := f.waits(l, "t"); f.next(l) != nil || f.waits(l, "t") != 900 {
		t.Fatalf("waits %ds after a worker died of the end", left)
	}
}

// The user waits for the end of a turn that was stopped. It is tried again soon,
// but not without a pause: what fails can fail every time.
func TestAStoppedTurnIsTriedAgainSoon(t *testing.T) {
	f := setup(t)
	l := New(f.db, Config{Deployment: f.dep, Worker: "w"})
	f.start(l, "t")
	f.claimed(l)
	for range 4 {
		f.lose(l, "t")
		if f.next(l) == nil {
			f.dueAt(l, "due", "t", 1)
			f.claimed(l)
		}
	}
	f.lose(l, "t")
	if f.next(l) != nil {
		t.Fatal("claimed at once")
	}
	f.signal(l, Signal{Turn: "t", ID: "s", Kind: Stop, Body: []byte("stop")}, Accepted, "")
	c := f.claimed(l)
	// The sixth try is the end, at once as ever. The pauses begin after it, and
	// are never longer than those of another turn.
	f.ok(c.Broke(f.ctx))
	c = f.claimed(l)
	for i, want := range []int{1, 2, 4, 8, 16, 32, 64, 128, 256, 512, 900, 900} {
		f.ok(c.Broke(f.ctx))
		if left := f.waits(l, "t"); f.next(l) != nil || left != want {
			t.Fatalf("pause %d: %ds, want %ds", i+1, left, want)
		}
		f.dueAt(l, "due", "t", 1)
		c = f.claimed(l)
	}
}

// The same for one whose state cannot be read, however often that failed before.
func TestAStoppedTurnIsReadAgainSoon(t *testing.T) {
	f := setup(t)
	l := New(f.db, Config{Deployment: f.dep, Worker: "w"})
	f.start(l, "t")
	unread := func(c *Claim) {
		t.Helper()
		_, err := c.Unread(f.ctx)
		f.ok(err)
	}
	for range 8 {
		unread(f.claimed(l))
		f.dueAt(l, "due", "t", 1)
	}
	unread(f.claimed(l))
	f.signal(l, Signal{Turn: "t", ID: "s", Kind: Stop, Body: []byte("stop")}, Accepted, "")
	for i, want := range []int{1, 2, 4, 8, 16, 32, 60, 60} {
		unread(f.claimed(l))
		if left := f.waits(l, "t"); f.next(l) != nil || left != want {
			t.Fatalf("pause %d: %ds, want %ds", i+1, left, want)
		}
		f.dueAt(l, "due", "t", 1)
	}
}

// Whoever loses its lease and lives says so, before or after somebody else took
// the turn over. Only a worker that is gone counts.
func TestALostLeaseIsNoCrash(t *testing.T) {
	f := setup(t)
	l := New(f.db, Config{Deployment: f.dep, Worker: "w", Waits: []time.Duration{0, time.Hour}})
	f.start(l, "t")
	c := f.claimed(l)
	for i := range 2 * MaxCrashes {
		f.lose(l, "t")
		lost := c
		if i%2 == 0 {
			f.ok(lost.Excuse(f.ctx))
			c = f.claimed(l)
		} else {
			c = f.claimed(l)
			if c.Crashes != 1 {
				t.Fatalf("%d crashes", c.Crashes)
			}
			f.ok(lost.Excuse(f.ctx))
			f.ok(lost.Excuse(f.ctx)) // The reply to the first one was lost.
		}
		if crashes, _ := f.db.HGet(f.ctx, l.key("t", "head"), "crashes").Int(); crashes != 0 {
			t.Fatalf("%d crashes after %d lost leases", crashes, i+1)
		}
		if _, err := c.Renew(f.ctx, false); err != nil {
			t.Fatalf("the new owner lost the turn: %v", err)
		}
	}
	// Both workers are gone, and the second one makes the turn wait.
	f.lose(l, "t")
	c = f.claimed(l)
	f.lose(l, "t")
	if f.next(l) != nil {
		t.Fatal("claimed at once after two crashes")
	}
	f.ok(c.Excuse(f.ctx))
	if c = f.claimed(l); c.Crashes != 1 {
		t.Fatalf("%d crashes", c.Crashes)
	}
}

// Redis renewed the lease, but the worker did not hear of it and gave up.
func TestAWorkerGivesUpWhatRedisStillRenewed(t *testing.T) {
	f := setup(t)
	l := New(f.db, Config{Deployment: f.dep, Worker: "w", Waits: []time.Duration{time.Hour}})
	f.start(l, "t")
	c := f.claimed(l)
	f.ok(c.Excuse(f.ctx))
	if _, err := c.Renew(f.ctx, false); !errors.Is(err, ErrLost) {
		t.Fatal(err)
	}
	if h := f.check(l, "t"); h.Repaired {
		t.Fatal("a list did not follow")
	}
	if c = f.claimed(l); c.Crashes != 0 {
		t.Fatalf("%d crashes", c.Crashes)
	}
}

// A step was completed since, so the lost lease does not count any more. The
// excuse of its owner must not take back a later failure.
func TestALateExcuseTakesBackNoLaterFailure(t *testing.T) {
	f := setup(t)
	l := New(f.db, Config{Deployment: f.dep, Worker: "w", Waits: []time.Duration{0, time.Hour}})
	f.start(l, "t")
	lost := f.claimed(l)
	f.lose(l, "t")
	c := f.claimed(l)
	f.ok(c.Save(f.ctx, Change{Progress: true}))
	f.ok(c.Broke(f.ctx))
	f.ok(lost.Excuse(f.ctx))
	if c = f.claimed(l); c.Crashes != 1 {
		t.Fatalf("%d crashes", c.Crashes)
	}
}

func TestAWorkerThatFailsCountsAtOnce(t *testing.T) {
	f := setup(t)
	l := New(f.db, Config{Deployment: f.dep, Worker: "w", Waits: []time.Duration{0, time.Hour}})
	f.start(l, "t")
	c := f.claimed(l)
	f.ok(c.Broke(f.ctx))
	f.ok(c.Excuse(f.ctx))
	if c = f.claimed(l); c.Crashes != 1 {
		t.Fatalf("%d crashes", c.Crashes)
	}
	f.ok(c.Broke(f.ctx))
	if left := f.waits(l, "t"); f.next(l) != nil || left < 3590 {
		t.Fatalf("waits %ds", left)
	}
}

// Orphan tells a turn that lost its worker from one that was handed over, also
// when it had to wait before it could be claimed.
func TestATurnThatLostItsWorkerIsAnOrphan(t *testing.T) {
	f := setup(t)
	l := New(f.db, Config{Deployment: f.dep, Worker: "w", Waits: []time.Duration{0, time.Hour, time.Hour}})
	is := func(c *Claim, want bool) *Claim {
		t.Helper()
		if c.Orphan != want {
			t.Fatalf("orphan: %t, want %t", c.Orphan, want)
		}
		return c
	}
	f.start(l, "t")
	is(f.claimed(l), false)
	f.lose(l, "t")
	is(f.claimed(l), true)
	f.lose(l, "t")
	if f.next(l) != nil {
		t.Fatal("claimed at once")
	}
	f.dueAt(l, "due", "t", 1)
	c := is(f.claimed(l), true)
	f.ok(c.Release(f.ctx, 0, false))
	c = is(f.claimed(l), false)
	f.ok(c.Broke(f.ctx))
	f.dueAt(l, "due", "t", 1)
	c = is(f.claimed(l), true)
	f.ok(c.Excuse(f.ctx))
	is(f.claimed(l), true)
}
