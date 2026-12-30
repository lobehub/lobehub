package state

import (
	"errors"
	"slices"
	"testing"
	"time"

	"github.com/lobehub/lobehub/go/internal/testutil/testredis"
)

// traced reads what a turn left for the tracing package.
type traced struct {
	record map[string]string
	items  []string
	due    map[string]time.Duration
}

func (f *fixture) traced(turn string) traced {
	f.t.Helper()
	keys := TraceKeys(f.dep, turn)
	out := traced{record: f.db.HGetAll(f.ctx, keys[0]).Val(), items: f.db.LRange(f.ctx, keys[1], 0, -1).Val(), due: map[string]time.Duration{}}
	for _, name := range []string{"upload", "open", "ended", "final"} {
		if at, err := f.db.ZScore(f.ctx, Lists(f.db, f.dep).Key(name), turn).Result(); err == nil {
			out.due[name] = time.Until(time.UnixMilli(int64(at)))
		}
	}
	return out
}

func item(step int, last bool, body string) TraceItem {
	return TraceItem{Step: step, Last: last, Body: []byte(body)}
}

func TestATraceIsSavedWithItsChange(t *testing.T) {
	f := setup(t)
	l := f.worker("w", "")
	f.start(l, "t")
	c := f.claimed(l)
	about := []byte("about")
	f.ok(c.Save(f.ctx, Change{Trace: &Trace{About: about, Items: []TraceItem{item(0, false, "asked")}}}))
	if got := f.traced("t"); !slices.Equal(got.items, []string{"p0:asked"}) || got.record["received"] != "0" || len(got.due) != 1 {
		t.Fatalf("an open step: %+v", got)
	}
	f.ok(c.Save(f.ctx, Change{Trace: &Trace{About: []byte("later"), Items: []TraceItem{item(0, true, "answered"), item(1, false, "next")}}}))
	got := f.traced("t")
	if !slices.Equal(got.items, []string{"p0:asked", "e0:answered", "p1:next"}) || got.record["received"] != "1" || got.record["about"] != "about" {
		t.Fatalf("a closed step: %+v", got)
	}
	if wait := got.due["upload"]; wait < 5*time.Second || wait > 10*time.Second {
		t.Fatalf("uploaded in %v", wait)
	}

	// The end is known with the outcome and counts once that is committed.
	f.ok(c.Seal(f.ctx, Change{Trace: &Trace{About: about, Items: []TraceItem{item(1, true, "done")}, End: []byte("end")}}))
	got = f.traced("t")
	if got.record["end"] != "end" || got.record["endedAt"] == "" || got.due["upload"] > 0 || got.due["final"] > 0 {
		t.Fatalf("the end: %+v", got)
	}
	if _, ongoing := got.due["open"]; ongoing {
		t.Fatal("a finished turn goes on")
	}
	testredis.Due(t, f.db, l.book.Key("final"), "final", TraceKeys(f.dep, "t")[0], "t", 9e15)
	f.ok(c.Finish(f.ctx, nil))
	if f.traced("t").due["final"] > 0 {
		t.Fatal("the commit does not bring the final write forward")
	}
	// The trace outlives the turn.
	f.ok(l.Drop(f.ctx, "t"))
	if got := f.traced("t"); len(got.items) != 4 || got.record["end"] != "end" {
		t.Fatalf("dropped with its turn: %+v", got)
	}
}

func TestATraceNeverStopsAChange(t *testing.T) {
	f := setup(t)
	l := f.worker("w", "")
	f.start(l, "t")
	c := f.claimed(l)
	keys := TraceKeys(f.dep, "t")
	step := func(n int) Change {
		return Change{Set: map[string][]byte{"n": []byte{byte('0' + n)}}, Trace: &Trace{About: []byte("a"), Items: []TraceItem{item(n, true, "step")}}}
	}
	f.ok(f.db.HSet(f.ctx, keys[0], "bytes", 64<<20).Err())
	f.ok(c.Save(f.ctx, step(0)))
	if got := f.traced("t"); !c.Untraced || len(got.items) != 0 || got.record["gap"] != "1" || got.record["received"] != "1" || got.record["steps"] != "0" {
		t.Fatalf("no room: %v %+v", c.Untraced, got)
	}
	f.ok(f.db.HSet(f.ctx, keys[0], "bytes", 0).Err())
	f.ok(c.Save(f.ctx, step(1)))
	if got := f.traced("t"); c.Untraced || !slices.Equal(got.items, []string{"e1:step"}) {
		t.Fatalf("room again: %v %+v", c.Untraced, got)
	}
	f.ok(f.db.Del(f.ctx, keys[1]).Err())
	f.ok(f.db.Set(f.ctx, keys[1], "broken", 0).Err())
	f.ok(c.Save(f.ctx, step(2)))
	if !c.Untraced || f.db.HGet(f.ctx, l.key("t", "parts"), "n").Val() != "2" {
		t.Fatal("a broken trace stopped the change")
	}
}

// A decision that is taken again must not be recorded twice.
func TestARefusedChangeIsNotTraced(t *testing.T) {
	f := setup(t)
	l := f.worker("w", "")
	f.start(l, "t")
	c := f.claimed(l)
	f.signal(l, Signal{Turn: "t", ID: "s", Kind: Steer, Subject: "s", Body: []byte("s")}, Accepted, "")
	end := Change{Current: true, Trace: &Trace{About: []byte("a"), Items: []TraceItem{item(0, true, "x")}, End: []byte("end")}}
	if err := c.Seal(f.ctx, end); !errors.Is(err, ErrAhead) {
		t.Fatalf("%v", err)
	}
	// It is on the list of open ones for a minute, before it may have a record.
	if got := f.traced("t"); len(got.record) != 0 || len(got.items) != 0 || len(got.due) != 1 || got.due["open"] == 0 {
		t.Fatalf("recorded %+v", got)
	}
}

func TestManyStepsAreUploadedAtOnce(t *testing.T) {
	f := setup(t)
	l := f.worker("w", "")
	f.start(l, "t")
	c := f.claimed(l)
	began := time.Now()
	for i := range 64 {
		f.ok(c.Save(f.ctx, Change{Trace: &Trace{About: []byte("a"), Items: []TraceItem{item(i, true, "s")}}}))
		due := f.traced("t").due["upload"]
		if time.Since(began) > 9*time.Second {
			t.Skip("this machine is too busy: the first step is due by itself after ten seconds")
		}
		if (due <= 0) != (i == 63) {
			t.Fatalf("after %d steps in %v", i+1, due)
		}
	}
	if n := f.db.HGet(f.ctx, TraceKeys(f.dep, "t")[0], "bytes").Val(); n != "64" {
		t.Fatalf("%s bytes wait", n)
	}
}
