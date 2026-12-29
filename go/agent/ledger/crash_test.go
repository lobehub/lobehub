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
	// It only ends now.
	f.lose(l, "t")
	if c := f.claimed(l); c.Crashes != MaxCrashes {
		t.Fatalf("%d crashes", c.Crashes)
	}
}

func TestAStoppedTurnDoesNotWaitAfterACrash(t *testing.T) {
	f := setup(t)
	l := New(f.db, Config{Deployment: f.dep, Worker: "w", Waits: []time.Duration{time.Hour, time.Hour}})
	f.start(l, "t")
	f.claimed(l)
	f.lose(l, "t")
	if f.next(l) != nil {
		t.Fatal("claimed at once")
	}
	f.signal(l, Signal{Turn: "t", ID: "s", Kind: Stop, Body: []byte("stop")}, Accepted, "")
	f.claimed(l)
	f.lose(l, "t")
	if c := f.claimed(l); c.Crashes != 2 {
		t.Fatalf("%d crashes", c.Crashes)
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
