package ledger

import (
	"context"
	"errors"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/redis/go-redis/v9"

	"github.com/lobehub/lobehub/go/agent/durable"
	"github.com/lobehub/lobehub/go/agent/fleet"
	"github.com/lobehub/lobehub/go/agent/testredis"
)

type fixture struct {
	t   *testing.T
	ctx context.Context
	db  *redis.Client
	dep string
}

func setup(t *testing.T) *fixture {
	t.Helper()
	dep := "ledger-" + random()
	db, err := durable.Open(testredis.URL(t), dep, 8)
	if err != nil {
		t.Fatal(err)
	}
	f := &fixture{t: t, ctx: context.Background(), db: db, dep: dep}
	t.Cleanup(func() {
		for i := range durable.Partitions {
			if keys, _ := db.Keys(f.ctx, durable.Prefix(dep, i)+"*").Result(); len(keys) > 0 {
				db.Del(f.ctx, keys...)
			}
		}
		db.Close()
	})
	return f
}

func (f *fixture) worker(name, release string) *Ledger {
	return New(f.db, Config{Deployment: f.dep, Worker: name, Release: release})
}

func (f *fixture) ok(err error) {
	f.t.Helper()
	if err != nil {
		f.t.Fatal(err)
	}
}

func (f *fixture) start(l *Ledger, turn string) {
	f.t.Helper()
	_, err := l.Start(f.ctx, turn, "topic", "group", "", []byte("request"))
	f.ok(err)
}

func (f *fixture) next(l *Ledger) *Claim {
	f.t.Helper()
	c, _, err := l.Next(f.ctx, nil, false)
	f.ok(err)
	return c
}

func (f *fixture) claimed(l *Ledger) *Claim {
	f.t.Helper()
	c := f.next(l)
	if c == nil {
		f.t.Fatal("no turn to claim")
	}
	return c
}

// lose ends the lease as if its owner had stopped answering.
func (f *fixture) lose(l *Ledger, turn string) {
	f.t.Helper()
	f.ok(f.db.HSet(f.ctx, l.key(turn, "head"), "leaseUntil", 1).Err())
	f.ok(f.db.ZAdd(f.ctx, l.index(durable.Partition(turn), "due"), redis.Z{Score: 1, Member: turn}).Err())
}

func (f *fixture) signal(l *Ledger, s Signal, want Status, detail string) Receipt {
	f.t.Helper()
	r, err := l.Signal(f.ctx, s)
	f.ok(err)
	if r.Status != want || detail != "" && r.Detail != detail {
		f.t.Fatalf("signal %s %s: got %+v, want %s %s", s.Kind, s.ID, r, want, detail)
	}
	return r
}

func texts(received []Received) string {
	var out []string
	for _, r := range received {
		out = append(out, string(r.Body))
	}
	return strings.Join(out, " ")
}

func TestStartKeepsTheFirstRequest(t *testing.T) {
	f := setup(t)
	l := f.worker("w1", "")
	f.start(l, "t1")
	dup, err := l.Start(f.ctx, "t1", "topic", "group", "", []byte("collected again"))
	f.ok(err)
	if !dup {
		t.Fatal("repeated start not recognized")
	}
	if _, err = l.Start(f.ctx, "t1", "other topic", "group", "", nil); !errors.Is(err, ErrOwner) {
		t.Fatalf("foreign turn: %v", err)
	}
	if c := f.claimed(l); string(c.Parts["start"]) != "request" || c.Epoch != 1 || c.Phase != Running {
		t.Fatalf("claim %+v", c)
	}
	small := New(f.db, Config{Deployment: f.dep, Limit: 1})
	twin := "t2"
	for i := 0; durable.Partition(twin) != durable.Partition("t1"); i++ {
		twin = "t" + strconv.Itoa(i+2)
	}
	if _, err = small.Start(f.ctx, twin, "topic", "group", "", nil); !errors.Is(err, ErrFull) {
		t.Fatalf("full partition: %v", err)
	}
}

func TestOneOwnerAtATime(t *testing.T) {
	f := setup(t)
	a, b := f.worker("a", ""), f.worker("b", "")
	f.start(a, "t")
	old := f.claimed(a)
	if f.next(b) != nil {
		t.Fatal("claimed under a live lease")
	}
	f.ok(old.Save(f.ctx, Change{Set: map[string][]byte{"state": []byte("1"), "gone": []byte("x")}}))
	f.ok(old.Save(f.ctx, Change{Delete: []string{"gone"}}))
	f.lose(a, "t")
	c := f.claimed(b)
	if c.Epoch != 2 || string(c.Parts["state"]) != "1" || len(c.Parts) != 2 {
		t.Fatalf("takeover %+v", c)
	}
	_, err := old.Renew(f.ctx, false)
	for name, err := range map[string]error{
		"renew": err, "save": old.Save(f.ctx, Change{}), "seal": old.Seal(f.ctx, Change{}),
		"finish": old.Finish(f.ctx, []byte("e")), "release": old.Release(f.ctx, 0, false),
	} {
		if !errors.Is(err, ErrLost) {
			t.Errorf("the old owner could still %s: %v", name, err)
		}
	}
	_, err = c.Renew(f.ctx, false)
	f.ok(err)
}

// Two workers read the same page of due turns, and the page can be outdated.
func TestAnOutdatedPageClaimsNothing(t *testing.T) {
	f := setup(t)
	l := f.worker("w", "")
	try := func(turn string) *Claim {
		t.Helper()
		c, err := l.claim(f.ctx, turn, false)
		f.ok(err)
		return c
	}
	due := l.index(durable.Partition("t"), "due")
	f.start(l, "t")
	c := try("t")
	if c == nil || try("t") != nil {
		t.Fatal("not exactly one owner")
	}
	f.ok(c.Seal(f.ctx, Change{}))
	f.ok(c.Finish(f.ctx, []byte("bye")))
	f.ok(f.db.ZAdd(f.ctx, due, redis.Z{Score: 1, Member: "t"}).Err())
	if try("t") != nil {
		t.Fatal("claimed a finished turn")
	}
	f.ok(l.Drop(f.ctx, "t"))
	f.ok(f.db.ZAdd(f.ctx, due, redis.Z{Score: 1, Member: "t"}).Err())
	f.ok(f.db.HSet(f.ctx, l.index(durable.Partition("t"), "turns"), "t", "group").Err())
	if try("t") != nil {
		t.Fatal("claimed a turn without state")
	}
	if n := f.db.Exists(f.ctx, due, l.index(durable.Partition("t"), "turns")).Val(); n != 0 {
		t.Fatal("an entry without a turn stays in the queue")
	}
}

func TestWorkersAreSharedBetweenGroups(t *testing.T) {
	f := setup(t)
	l := f.worker("w", "")
	for _, turn := range []string{"busy1", "busy2", "busy3"} {
		_, err := l.Start(f.ctx, turn, "o", "busy", "", []byte("r"))
		f.ok(err)
	}
	time.Sleep(2 * time.Millisecond)
	_, err := l.Start(f.ctx, "quiet", "o", "quiet", "", []byte("r"))
	f.ok(err)
	c, group, err := l.Next(f.ctx, map[string]int{"busy": 1}, false)
	f.ok(err)
	if c.Turn != "quiet" || group != "quiet" {
		t.Fatalf("got %s of %s", c.Turn, group)
	}
}

func TestLostWorkersCountUntilAStepCompletes(t *testing.T) {
	f := setup(t)
	l := f.worker("w", "")
	f.start(l, "t")
	crash := func(want int) *Claim {
		t.Helper()
		f.lose(l, "t")
		c := f.claimed(l)
		if c.Crashes != want {
			t.Fatalf("%d crashes, want %d", c.Crashes, want)
		}
		return c
	}
	f.claimed(l)
	c := crash(1)
	f.ok(c.Save(f.ctx, Change{Set: map[string][]byte{"state": []byte("again")}}))
	c = crash(2)
	f.lose(l, "t")
	if got, _, err := l.Next(f.ctx, nil, true); err != nil || got != nil {
		t.Fatalf("a strained worker took another such turn: %v", err)
	}
	c = f.claimed(l)
	if c.Crashes != MaxCrashes {
		t.Fatalf("%d crashes", c.Crashes)
	}
	f.ok(c.Save(f.ctx, Change{Progress: true}))
	c = crash(1)
	_, err := c.Renew(f.ctx, true)
	f.ok(err)
	c = crash(1) // killed while draining
	f.ok(c.Release(f.ctx, 0, false))
	if c = f.claimed(l); c.Crashes != 1 {
		t.Fatalf("handing over counted: %d", c.Crashes)
	}
	f.ok(c.Seal(f.ctx, Change{}))
	if c = crash(1); c.Phase != Sealed {
		t.Fatalf("phase %s", c.Phase)
	}
}

func TestATurnLeavesTheReleaseThatIsReplaced(t *testing.T) {
	f := setup(t)
	old, peer, next := f.worker("old", "r1"), f.worker("peer", "r1"), f.worker("next", "r2")
	report := func(id, release string, state fleet.State) {
		f.ok(fleet.Report(f.ctx, f.db, f.dep, fleet.Worker{ID: id, Release: release, State: state, Free: 1}))
	}
	report("old", "r1", fleet.Draining)
	report("peer", "r1", fleet.Ready)
	f.start(old, "t")
	f.ok(f.claimed(old).Release(f.ctx, 0, true))
	c := f.claimed(peer) // nobody else runs, for example while scaling down
	f.ok(c.Release(f.ctx, 0, true))
	report("next", "r2", fleet.Ready)
	if f.next(peer) != nil {
		t.Fatal("went back to the old release")
	}
	c = f.claimed(next)
	f.ok(c.Release(f.ctx, 0, false))
	c = f.claimed(peer) // the preference is gone once another release had it
	f.ok(c.Release(f.ctx, 0, true))
	f.ok(f.db.HSet(f.ctx, old.key("t", "head"), "avoidUntil", 1).Err())
	c = f.claimed(peer) // and never blocks the turn for long
	// The peer dies while its release is being replaced.
	f.lose(old, "t")
	if f.next(peer) != nil {
		t.Fatal("a crash returned to the old release")
	}
	f.claimed(next)
}

func TestSignalsAreOrderedAndOnce(t *testing.T) {
	f := setup(t)
	l := f.worker("w", "")
	f.signal(l, Signal{Turn: "t", ID: "s", Kind: Stop}, Missing, "")
	f.start(l, "t")
	c := f.claimed(l)
	one := Signal{Turn: "t", ID: "1", Kind: Switch, Body: []byte("one")}
	if r := f.signal(l, one, Accepted, ""); r.Seq != 1 {
		t.Fatalf("seq %d", r.Seq)
	}
	f.signal(l, Signal{Turn: "t", ID: "2", Kind: Switch, Body: []byte("two")}, Accepted, "")
	if r := f.signal(l, one, Duplicate, ""); r.Seq != 1 {
		t.Fatalf("seq %d", r.Seq)
	}
	one.Body = []byte("different")
	// What came first under this ID may be older than what was taken since.
	if r := f.signal(l, one, Conflict, "signal"); r.Seq != 1 {
		t.Fatalf("seq %d", r.Seq)
	}
	if err := c.Save(f.ctx, Change{Current: true}); !errors.Is(err, ErrAhead) {
		t.Fatalf("decided without the signals: %v", err)
	}
	f.ok(c.Save(f.ctx, Change{}))
	got, err := c.Signals(f.ctx)
	f.ok(err)
	if texts(got) != "one two" {
		t.Fatalf("got %q", texts(got))
	}
	// Reading is not handling: the next owner reads them again.
	f.lose(l, "t")
	c = f.claimed(l)
	got, err = c.Signals(f.ctx)
	f.ok(err)
	if texts(got) != "one two" {
		t.Fatalf("after a takeover %q", texts(got))
	}
	f.ok(c.Save(f.ctx, Change{Current: true}))
	if n := f.db.HExists(f.ctx, l.key("t", "inbox"), "n:1").Val(); n {
		t.Fatal("a handled signal keeps its text")
	}
	f.signal(l, one, Conflict, "signal")
	if got, err = c.Signals(f.ctx); err != nil || len(got) != 0 {
		t.Fatalf("%v %v", got, err)
	}
}

func TestSteersWaitUntilAdopted(t *testing.T) {
	f := setup(t)
	l := f.worker("w", "")
	f.start(l, "t")
	c := f.claimed(l)
	steer := func(id string, queued int) Signal {
		return Signal{Turn: "t", ID: id, Kind: Steer, Subject: id, Body: []byte(id), Queued: queued}
	}
	withdraw := func(id string) Signal {
		return Signal{Turn: "t", ID: "w" + id, Kind: Withdraw, Subject: id, Body: []byte("withdraw " + id)}
	}
	waiting := func(want string) {
		t.Helper()
		got, err := c.Steers(f.ctx)
		f.ok(err)
		if texts(got) != want {
			t.Fatalf("waiting %q, want %q", texts(got), want)
		}
	}
	for _, id := range []string{"a", "b", "c"} {
		f.signal(l, steer(id, 0), Accepted, "")
	}
	f.signal(l, steer("d", SteerLimit-3), Full, "")
	got, err := c.Signals(f.ctx)
	f.ok(err)
	if texts(got) != "a b c" {
		t.Fatalf("got %q", texts(got))
	}
	f.signal(l, withdraw("b"), Accepted, "")
	if err = c.Save(f.ctx, Change{Adopt: []string{"a", "b"}, Current: true}); !errors.Is(err, ErrAhead) {
		t.Fatalf("adopted a withdrawn steer: %v", err)
	}
	waiting("a c")
	_, err = c.Signals(f.ctx)
	f.ok(err)
	// A withdrawal counts whether or not the caller asks for signals, and
	// nothing of the change happens.
	for _, id := range []string{"b", "never sent"} {
		if err = c.Save(f.ctx, Change{Set: map[string][]byte{"state": []byte("no")}, Adopt: []string{"a", id}}); !errors.Is(err, ErrWithdrawn) {
			t.Fatalf("adopted %q: %v", id, err)
		}
	}
	waiting("a c")
	if f.db.HExists(f.ctx, l.key("t", "parts"), "state").Val() {
		t.Fatal("part of a refused change was saved")
	}
	f.ok(c.Save(f.ctx, Change{Adopt: []string{"a"}, Current: true}))
	f.signal(l, withdraw("a"), Conflict, "adopted")
	// c was read before the state was saved and is still there for the next owner.
	f.lose(l, "t")
	c = f.claimed(l)
	waiting("c")
	view, err := l.Inspect(f.ctx, "t")
	f.ok(err)
	if texts(view.Steers) != "c" || view.Phase != "running" {
		t.Fatalf("view %+v", view)
	}
	f.signal(l, steer("d", SteerLimit-2), Accepted, "")
	f.signal(l, withdraw("late"), Accepted, "")
	f.signal(l, steer("late", 0), Conflict, "withdrawn")
	f.signal(l, Signal{Turn: "t", ID: "e", Kind: Early, Subject: "entry", Body: []byte("early")}, Accepted, "")
	f.signal(l, withdraw("entry"), Accepted, "")
	early := Signal{Turn: "t", ID: "e2", Kind: Early, Subject: "entry", Body: []byte("early again")}
	f.signal(l, early, Conflict, "withdrawn")
	waiting("c d")
	// A steer that left before anybody read it is not read, and frees its place.
	_, err = c.Signals(f.ctx)
	f.ok(err)
	f.signal(l, steer("x", 0), Accepted, "")
	f.signal(l, withdraw("x"), Accepted, "")
	got, err = c.Signals(f.ctx)
	f.ok(err)
	if texts(got) != "withdraw x" {
		t.Fatalf("got %q", texts(got))
	}
	f.signal(l, steer("y", SteerLimit-3), Accepted, "")
	f.signal(l, steer("z", SteerLimit-3), Full, "")
}

func TestABusyTurnIsDueWhenItsLeaseEnds(t *testing.T) {
	f := setup(t)
	l := f.worker("w", "")
	f.start(l, "t")
	c := f.claimed(l)
	asleep := func() {
		t.Helper()
		score := f.db.ZScore(f.ctx, l.index(durable.Partition("t"), "due"), "t").Val()
		if left := time.Until(time.UnixMilli(int64(score))); left < Lease/2 {
			t.Fatalf("other workers look at it in %v", left)
		}
	}
	asleep()
	f.signal(l, Signal{Turn: "t", ID: "s", Kind: Stop}, Accepted, "")
	asleep()
	_, err := c.Renew(f.ctx, false)
	f.ok(err)
	asleep()
}

func TestActionsAndDispatchesAreAnsweredOnce(t *testing.T) {
	f := setup(t)
	l := f.worker("w", "")
	f.start(l, "t")
	c := f.claimed(l)
	decide := func(id, body string) Signal {
		return Signal{Turn: "t", ID: id, Kind: Decision, Subject: "action", Body: []byte(body)}
	}
	first := f.signal(l, decide("d1", "approve"), Accepted, "")
	if r := f.signal(l, decide("d2", "approve"), Duplicate, ""); r.Seq != first.Seq {
		t.Fatalf("seq %d", r.Seq)
	}
	f.signal(l, decide("d3", "reject"), Conflict, "decision:action")

	take := func(id, client string) Signal {
		return Signal{Turn: "t", ID: id, Kind: Claiming, Subject: "call", Client: client}
	}
	f.signal(l, take("c0", "tab1"), Conflict, "closed")
	f.ok(c.Save(f.ctx, Change{Open: []Dispatch{{"call", "client"}, {"remote", "device"}}}))
	grant := f.signal(l, take("c1", "tab1"), Accepted, "").Detail
	if grant == "" || f.signal(l, take("c2", "tab1"), Duplicate, "").Detail != grant {
		t.Fatal("the holder did not get its grant again")
	}
	f.signal(l, take("c3", "tab2"), Conflict, "claimed")
	result := func(id, body, grant string) Signal {
		return Signal{Turn: "t", ID: id, Kind: Result, Subject: "call", Body: []byte(body), Grant: grant}
	}
	f.signal(l, result("r1", "forged", "guess"), Conflict, "grant")
	f.signal(l, Signal{Turn: "t", ID: "u", Kind: Switch, Subject: "call"}, Accepted, "")
	f.signal(l, result("r2", "done", grant), Accepted, "")
	f.signal(l, result("r3", "done", grant), Duplicate, "")
	f.signal(l, result("r4", "other", grant), Conflict, "result:call")
	if got := f.db.HGet(f.ctx, l.key("t", "inbox"), "disputed:call").Val(); got != "other" {
		t.Fatalf("disputed result %q", got)
	}
}

func TestParkedTurnsWakeOnlyForAnAnswer(t *testing.T) {
	f := setup(t)
	l := f.worker("w", "")
	f.start(l, "t")
	c := f.claimed(l)
	park := func(deadline time.Time) {
		t.Helper()
		_, err := c.Signals(f.ctx)
		f.ok(err)
		f.ok(c.Enter(f.ctx, "p", deadline, Change{Set: map[string][]byte{"state": []byte("waiting")}}))
	}
	if err := c.Wait(f.ctx); !errors.Is(err, ErrLost) {
		t.Fatalf("waited without entering: %v", err)
	}
	park(time.Time{})
	f.ok(c.Wait(f.ctx, []byte("parked")))
	if f.next(l) != nil {
		t.Fatal("claimed a parked turn")
	}
	f.signal(l, Signal{Turn: "t", ID: "s", Kind: Steer, Subject: "s", Body: []byte("s")}, Accepted, "")
	if f.next(l) != nil {
		t.Fatal("a steer woke the turn")
	}
	f.signal(l, Signal{Turn: "t", ID: "d", Kind: Decision, Subject: "a", Body: []byte("d")}, Accepted, "")
	c = f.claimed(l)
	if !c.Woken || c.Phase != Running || c.Epoch != 2 {
		t.Fatalf("%+v", c)
	}
	// A result that arrives while the wait is being stored is not slept over.
	park(time.Time{})
	f.signal(l, Signal{Turn: "t", ID: "r", Kind: Result, Subject: "x", Body: []byte("r")}, Accepted, "")
	f.ok(c.Wait(f.ctx))
	c = f.claimed(l)
	park(time.Now().Add(30 * time.Millisecond))
	// The next owner completes a wait that was only half stored.
	f.lose(l, "t")
	c = f.claimed(l)
	if c.Phase != Parking || c.Park != "p" || c.Woken {
		t.Fatalf("%+v", c)
	}
	f.ok(c.Wait(f.ctx))
	time.Sleep(35 * time.Millisecond)
	f.claimed(l)
	if events := f.db.LRange(f.ctx, l.key("t", "events"), 0, -1).Val(); !slices.Equal(events, []string{"parked"}) {
		t.Fatalf("events %v", events)
	}
}

func TestSealedTurnsTakeNoSignals(t *testing.T) {
	f := setup(t)
	l := f.worker("w", "")
	f.start(l, "t")
	c := f.claimed(l)
	f.signal(l, Signal{Turn: "t", ID: "1", Kind: Switch}, Accepted, "")
	if err := c.Seal(f.ctx, Change{}); !errors.Is(err, ErrAhead) {
		t.Fatalf("sealed over a signal: %v", err)
	}
	_, err := c.Signals(f.ctx)
	f.ok(err)
	if err = c.Finish(f.ctx, nil); !errors.Is(err, ErrLost) {
		t.Fatalf("finished without a seal: %v", err)
	}
	f.ok(c.Seal(f.ctx, Change{Set: map[string][]byte{"outcome": []byte("done")}}))
	stop := Signal{Turn: "t", ID: "2", Kind: Stop}
	claim := Signal{Turn: "t", ID: "3", Kind: Claiming, Subject: "call", Client: "tab"}
	f.signal(l, stop, Closing, "")
	f.signal(l, claim, Closing, "")
	f.ok(c.Finish(f.ctx, []byte("finished")))
	f.signal(l, stop, Ended, "")
	f.signal(l, claim, Ended, "")
	if f.next(l) != nil {
		t.Fatal("a finished turn runs again")
	}
	e, err := l.NextEvent(f.ctx, time.Minute)
	f.ok(err)
	f.ok(e.Confirm(f.ctx))
	f.signal(l, stop, Missing, "")
	if keys := f.db.Keys(f.ctx, durable.Prefix(f.dep, durable.Partition("t"))+"*").Val(); len(keys) != 0 {
		t.Fatalf("left behind %v", keys)
	}
}

// LobeHub Server puts messages that nobody took in back into its queue when it
// handles the end. Until then the user has to see them here.
func TestMessagesLeftByATurnStayUntilItsEndIsHandled(t *testing.T) {
	f := setup(t)
	l := f.worker("w", "")
	f.start(l, "t")
	c := f.claimed(l)
	for _, id := range []string{"adopted", "withdrawn", "left", "later"} {
		f.signal(l, Signal{Turn: "t", ID: id, Kind: Steer, Subject: id, Body: []byte(id)}, Accepted, "")
	}
	f.signal(l, Signal{Turn: "t", ID: "w", Kind: Withdraw, Subject: "withdrawn"}, Accepted, "")
	_, err := c.Signals(f.ctx)
	f.ok(err)
	f.ok(c.Save(f.ctx, Change{Adopt: []string{"adopted"}, Events: [][]byte{[]byte("one")}}))
	f.ok(c.Seal(f.ctx, Change{}))
	f.ok(c.Finish(f.ctx, []byte("finished")))
	left := func(want ...string) {
		t.Helper()
		v, err := l.Inspect(f.ctx, "t")
		f.ok(err)
		var got []string
		if v != nil {
			for _, one := range v.Steers {
				got = append(got, string(one.Body))
			}
		}
		if !slices.Equal(got, want) {
			t.Fatalf("shows %q, want %q", got, want)
		}
	}
	left("left", "later")
	// They can not be taken back here any more.
	f.signal(l, Signal{Turn: "t", ID: "x", Kind: Withdraw, Subject: "left"}, Ended, "")
	f.signal(l, Signal{Turn: "t", ID: "left", Kind: Steer, Subject: "left", Body: []byte("left")}, Ended, "")
	take := f.events(l)
	f.ok(take("one", 1).Confirm(f.ctx))
	left("left", "later")
	f.ok(take("finished", 1).Confirm(f.ctx))
	left()
	if keys := f.db.Keys(f.ctx, durable.Prefix(f.dep, durable.Partition("t"))+"*").Val(); len(keys) != 0 {
		t.Fatalf("left behind %v", keys)
	}
}

func TestEventsArriveInOrderUntilConfirmed(t *testing.T) {
	f := setup(t)
	l := f.worker("w", "")
	f.start(l, "t")
	c := f.claimed(l)
	f.ok(c.Save(f.ctx, Change{Events: [][]byte{[]byte("one"), []byte("two")}}))
	take := func(want string, tries int) *Event {
		t.Helper()
		e, err := l.NextEvent(f.ctx, time.Minute)
		f.ok(err)
		if e == nil || string(e.Body) != want || e.Tries != tries {
			t.Fatalf("got %+v, want %s after %d", e, want, tries)
		}
		return e
	}
	none := func() {
		t.Helper()
		if e, err := l.NextEvent(f.ctx, time.Minute); err != nil || e != nil {
			t.Fatalf("got %+v, %v", e, err)
		}
	}
	e := take("one", 1)
	none()
	f.ok(e.Delay(f.ctx, time.Minute))
	none()
	f.ok(c.Save(f.ctx, Change{Events: [][]byte{[]byte("three")}}))
	none() // a new event does not overtake the backoff
	f.ok(e.Delay(f.ctx, 0))
	e = take("one", 2)
	f.ok(e.Confirm(f.ctx))
	two := take("two", 1)
	f.ok(e.Confirm(f.ctx)) // the slow first delivery answers again
	f.ok(two.Confirm(f.ctx))
	f.ok(take("three", 1).Confirm(f.ctx))
	none()
	if f.next(l) != nil {
		t.Fatal("events released the lease")
	}
	f.ok(c.Save(f.ctx, Change{Events: [][]byte{[]byte("four")}})) // the turn goes on
	outbox := l.index(durable.Partition("t"), "outbox")
	taken := func() string {
		t.Helper()
		status, _, err := l.run(f.ctx, eventScript, "t", "take", time.Minute.Milliseconds())
		f.ok(err)
		return status
	}
	if taken() != "ok" || taken() != "busy" {
		t.Fatal("one event, two deliveries at a time")
	}
	f.ok(f.db.Del(f.ctx, l.key("t", "events")).Err())
	f.ok(f.db.ZAdd(f.ctx, outbox, redis.Z{Score: 1, Member: "t"}).Err())
	if taken() != "busy" || f.db.Exists(f.ctx, outbox).Val() != 0 {
		t.Fatal("an entry without an event stays in the queue")
	}
}

func TestTheLeaseLastsWhileItIsRenewed(t *testing.T) {
	f := setup(t)
	l := f.worker("w", "")
	f.start(l, "t")
	c := f.claimed(l)
	soon := time.Now().Add(time.Second).UnixMilli()
	due := l.index(durable.Partition("t"), "due")
	f.ok(f.db.HSet(f.ctx, l.key("t", "head"), "leaseUntil", soon).Err())
	f.ok(f.db.ZAdd(f.ctx, due, redis.Z{Score: float64(soon), Member: "t"}).Err())
	_, err := c.Renew(f.ctx, false)
	f.ok(err)
	until, _ := f.db.HGet(f.ctx, l.key("t", "head"), "leaseUntil").Int64()
	if want := time.Now().Add(Lease - 5*time.Second).UnixMilli(); until < want || int64(f.db.ZScore(f.ctx, due, "t").Val()) != until {
		t.Fatal("renewing did not extend the lease")
	}
	if f.db.HGet(f.ctx, l.key("t", "head"), "draining").Val() != "" {
		t.Fatal("a renewal says that the worker leaves")
	}
}

func TestNothingOfADroppedTurnRemains(t *testing.T) {
	f := setup(t)
	l := f.worker("w", "")
	f.start(l, "t")
	c := f.claimed(l)
	f.signal(l, Signal{Turn: "t", ID: "s", Kind: Steer, Subject: "s", Body: []byte("s")}, Accepted, "")
	f.ok(c.Save(f.ctx, Change{Set: map[string][]byte{"state": []byte("1")}, Events: [][]byte{[]byte("e")}}))
	f.ok(l.Drop(f.ctx, "t"))
	if keys := f.db.Keys(f.ctx, durable.Prefix(f.dep, durable.Partition("t"))+"*").Val(); len(keys) != 0 {
		t.Fatalf("left behind %v", keys)
	}
}

// The saved state must follow the one it was made from.
func TestAChangeOfAnOlderStateIsRefused(t *testing.T) {
	f := setup(t)
	l := f.worker("w", "")
	f.start(l, "t")
	c := f.claimed(l)
	f.ok(c.Save(f.ctx, Change{}))
	c.rev = 0
	if err := c.Save(f.ctx, Change{}); !errors.Is(err, ErrLost) {
		t.Fatalf("saved over a newer state: %v", err)
	}
}

// Text that no longer waits must not pile up in a long turn.
func TestSignalsAreRemovedOnceCovered(t *testing.T) {
	f := setup(t)
	l := f.worker("w", "")
	f.start(l, "t")
	c := f.claimed(l)
	left := func() (n int) {
		for _, k := range f.db.HKeys(f.ctx, l.key("t", "inbox")).Val() {
			if strings.HasPrefix(k, "n:") {
				n++
			}
		}
		return n
	}
	f.signal(l, Signal{Turn: "t", ID: "s", Kind: Steer, Subject: "s", Body: []byte("s")}, Accepted, "")
	f.signal(l, Signal{Turn: "t", ID: "m", Kind: Switch}, Accepted, "")
	_, err := c.Signals(f.ctx)
	f.ok(err)
	f.ok(c.Save(f.ctx, Change{}))
	if left() != 1 {
		t.Fatalf("%d texts, want the waiting steer", left())
	}
	f.ok(c.Save(f.ctx, Change{Adopt: []string{"s"}}))
	f.ok(c.Save(f.ctx, Change{Adopt: []string{"s"}})) // adopted again after a takeover
	if left() != 0 {
		t.Fatalf("%d texts of adopted steers", left())
	}
	if n := f.db.HGet(f.ctx, l.key("t", "head"), "waiting").Val(); n != "0" {
		t.Fatalf("%s steers wait", n)
	}
}

// A reply can be lost after Redis made the change.
func TestRepeatedChangesHappenOnce(t *testing.T) {
	f := setup(t)
	l := f.worker("w", "")
	f.start(l, "t")
	c := f.claimed(l)
	save := []any{c.token, c.Epoch, "nonce", 0, 0, false, "", "", 0, false, 2, "k", "v", 0, 0, 0, 1, "event", 6, "about", false, "", 0, true, "step"}
	for range 2 {
		status, r, err := l.run(f.ctx, saveScript, "t", save...)
		if f.ok(err); status != "ok" || number(r[0]) != 1 {
			t.Fatalf("%s %v", status, r)
		}
	}
	if n := f.db.LLen(f.ctx, l.key("t", "events")).Val(); n != 1 {
		t.Fatalf("%d events", n)
	}
	if got := f.db.LRange(f.ctx, TraceKeys(f.dep, "t")[1], 0, -1).Val(); !slices.Equal(got, []string{"e0:step"}) {
		t.Fatalf("trace %q", got)
	}
	c.rev = 1
	f.ok(c.Seal(f.ctx, Change{}))
	for range 2 {
		status, _, err := l.run(f.ctx, settleScript, "t", c.token, c.Epoch, "end", "finished", 0, "", "bye")
		if f.ok(err); status != "ok" {
			t.Fatal(status)
		}
	}
	if got := f.db.LRange(f.ctx, l.key("t", "events"), 0, -1).Val(); !slices.Equal(got, []string{"event", "bye"}) {
		t.Fatalf("events %v", got)
	}
}

func TestWatchReportsSignals(t *testing.T) {
	f := setup(t)
	l := f.worker("w", "")
	f.start(l, "t")
	ctx, cancel := context.WithCancel(f.ctx)
	got, done := make(chan string, 8), make(chan struct{})
	go func() { l.Watch(ctx, func(turn string) { got <- turn }); close(done) }()
	for i := 0; ; i++ {
		f.signal(l, Signal{Turn: "t", ID: strconv.Itoa(i), Kind: Switch}, Accepted, "")
		select {
		case turn := <-got:
			if turn != "t" {
				t.Fatal(turn)
			}
			cancel()
			<-done
			return
		case <-time.After(20 * time.Millisecond):
			if i > 100 {
				t.Fatal("no notification")
			}
		}
	}
}

func TestCatalogIsStoredOnce(t *testing.T) {
	f := setup(t)
	l := f.worker("w", "")
	if raw, err := l.Catalog(f.ctx, "h"); err != nil || raw != nil {
		t.Fatalf("%q %v", raw, err)
	}
	f.ok(l.SaveCatalog(f.ctx, "h", []byte("tools")))
	defer f.db.Del(f.ctx, l.catalogKey("h"))
	if raw, err := l.Catalog(f.ctx, "h"); err != nil || string(raw) != "tools" {
		t.Fatalf("%q %v", raw, err)
	}
	f.ok(f.db.PExpire(f.ctx, l.catalogKey("h"), time.Minute).Err())
	if gone, err := l.KeepCatalogs(f.ctx, []string{"other", "h"}); err != nil || !slices.Equal(gone, []string{"other"}) {
		t.Fatalf("%q %v", gone, err)
	}
	if ttl := f.db.PTTL(f.ctx, l.catalogKey("h")).Val(); ttl < catalogTTL-time.Minute || ttl > catalogTTL || catalogTTL > 7*24*time.Hour {
		t.Fatal(ttl)
	}
}

func TestDecisionsMadeTogether(t *testing.T) {
	f := setup(t)
	l := f.worker("w1", "")
	f.start(l, "t")
	decide := func(id, card, batch string, size int) Signal {
		return Signal{Turn: "t", ID: id, Kind: Decision, Subject: card, Body: []byte(id), Batch: batch, Size: size}
	}
	f.signal(l, decide("1a", "a", "one", 2), Accepted, "")
	// Somebody else decided the second call before.
	f.signal(l, decide("2b", "b", "", 0), Accepted, "")
	f.signal(l, decide("1b", "b", "one", 2), Conflict, "decision:b")
	// The batch cannot be completed, so the first call is open again.
	f.signal(l, decide("3a", "a", "three", 2), Accepted, "")
	f.signal(l, decide("1c", "c", "one", 2), Conflict, "batch")
	f.signal(l, decide("3c", "c", "three", 2), Accepted, "")
	// This one is complete and stays.
	f.signal(l, decide("4a", "a", "", 0), Conflict, "decision:a")
	f.signal(l, decide("3a", "a", "three", 2), Duplicate, "")
}

// Two people decide the same three calls, and one of them gave up before.
func TestAVoidBatchDoesNotVoidTheOneThatReplacedIt(t *testing.T) {
	f := setup(t)
	l := f.worker("w1", "")
	f.start(l, "t")
	decide := func(id, card, batch string) Signal {
		return Signal{Turn: "t", ID: id, Kind: Decision, Subject: card, Body: []byte(id), Batch: batch, Size: 3}
	}
	f.signal(l, decide("1a", "a", "one"), Accepted, "")
	f.signal(l, decide("2b", "b", "two"), Accepted, "")
	f.signal(l, decide("2a", "a", "two"), Accepted, "")
	f.signal(l, decide("1b", "b", "one"), Conflict, "batch")
	f.signal(l, decide("2c", "c", "two"), Accepted, "")
}

func TestAnEventCanLetOthersGoFirst(t *testing.T) {
	f := setup(t)
	l := f.worker("w1", "")
	f.start(l, "t")
	c := f.claimed(l)
	f.ok(c.Save(f.ctx, Change{Events: [][]byte{[]byte("notice"), []byte("resumed"), []byte("finished")}}))
	take := f.events(l)
	f.ok(take("notice", 1).Later(f.ctx, time.Hour))
	f.ok(take("resumed", 1).Confirm(f.ctx))
	f.ok(take("finished", 1).Confirm(f.ctx))
	f.ok(take("notice", 2).Later(f.ctx, time.Hour))
	if e, err := l.NextEvent(f.ctx, time.Minute); err != nil || e != nil {
		t.Fatal("a lone event does not wait", err)
	}
	f.ok(take("notice", 3).Confirm(f.ctx))
}

// events takes the oldest event of the turn, even if it was to wait.
func (f *fixture) events(l *Ledger) func(want string, tries int) *Event {
	return func(want string, tries int) *Event {
		f.t.Helper()
		f.ok(f.db.ZAdd(f.ctx, l.index(durable.Partition("t"), "outbox"), redis.Z{Score: 1, Member: "t"}).Err())
		e, err := l.NextEvent(f.ctx, time.Minute)
		f.ok(err)
		if e == nil || string(e.Body) != want || e.Tries != tries {
			f.t.Fatalf("got %+v, want %s after %d", e, want, tries)
		}
		return e
	}
}

// Events that take turns still reach the number of tries after which they are
// given up, and somebody hears of them.
func TestEventsThatTakeTurnsKeepTheirTries(t *testing.T) {
	f := setup(t)
	l := f.worker("w1", "")
	f.start(l, "t")
	c := f.claimed(l)
	f.ok(c.Save(f.ctx, Change{Events: [][]byte{[]byte("one"), []byte("two")}}))
	take := f.events(l)
	for tries := 1; tries <= 3; tries++ {
		f.ok(take("one", tries).Later(f.ctx, time.Hour))
		f.ok(take("two", tries).Later(f.ctx, time.Hour))
	}
	if refused, err := l.Refused(f.ctx, 3, 10); err != nil || !slices.Equal(refused, []string{"t"}) {
		t.Fatal(refused, err)
	}
	f.ok(c.Save(f.ctx, Change{Events: [][]byte{[]byte("three")}}))
	one := take("one", 4)
	f.ok(one.Confirm(f.ctx))
	f.ok(one.Confirm(f.ctx)) // a late second answer changes nothing
	f.ok(take("two", 4).Confirm(f.ctx))
	f.ok(take("three", 1).Confirm(f.ctx))
	for field := range f.db.HGetAll(f.ctx, l.key("t", "head")).Val() {
		if strings.HasPrefix(field, "deliveries") {
			t.Fatal("left behind", field)
		}
	}
}

// due is when the turn may be claimed, or 0 when it waits for a signal.
func (f *fixture) due(l *Ledger, turn string) time.Duration {
	f.t.Helper()
	at, err := f.db.ZScore(f.ctx, l.index(durable.Partition(turn), "due"), turn).Result()
	if errors.Is(err, redis.Nil) {
		return 0
	}
	f.ok(err)
	return time.Until(time.UnixMilli(int64(at)))
}

func (f *fixture) check(l *Ledger, turn string) Health {
	f.t.Helper()
	page, _, err := l.Check(f.ctx, durable.Partition(turn), 0, 100)
	f.ok(err)
	if len(page) != 1 || page[0].Turn != turn {
		f.t.Fatalf("checked %+v", page)
	}
	return page[0]
}

func TestCheckRestoresWhatTheQueueForgot(t *testing.T) {
	f := setup(t)
	l := f.worker("w", "")
	forget := func(name string) {
		t.Helper()
		f.ok(f.db.ZRem(f.ctx, l.index(durable.Partition("t"), name), "t").Err())
	}
	f.start(l, "t")
	if h := f.check(l, "t"); h != (Health{Turn: "t", Free: true}) {
		t.Fatalf("%+v", h)
	}
	c := f.claimed(l)
	_, err := c.Signals(f.ctx)
	f.ok(err)
	f.ok(c.Enter(f.ctx, "p", time.Time{}, Change{Set: map[string][]byte{"state": []byte("waiting")}}))
	f.ok(c.Wait(f.ctx, []byte("parked")))
	// It waits for a signal and is in no queue.
	if h := f.check(l, "t"); h.Repaired || f.due(l, "t") != 0 {
		t.Fatalf("%+v due in %v", h, f.due(l, "t"))
	}
	forget("outbox")
	if h := f.check(l, "t"); !h.Repaired {
		t.Fatal("the event stays undelivered")
	}
	if event, err := l.NextEvent(f.ctx, time.Minute); err != nil || event == nil {
		t.Fatal(event, err)
	}
	f.signal(l, Signal{Turn: "t", ID: "d", Kind: Decision, Subject: "a", Body: []byte("d")}, Accepted, "")
	forget("due")
	if h := f.check(l, "t"); !h.Repaired || f.due(l, "t") > 0 {
		t.Fatalf("%+v due in %v", h, f.due(l, "t"))
	}
	c = f.claimed(l)
	_, err = c.Signals(f.ctx)
	f.ok(err)
	f.ok(c.Enter(f.ctx, "q", time.Now().Add(time.Hour), Change{Set: map[string][]byte{"state": []byte("waiting")}}))
	f.ok(c.Wait(f.ctx))
	forget("due")
	if h := f.check(l, "t"); !h.Repaired || f.due(l, "t") < 59*time.Minute {
		t.Fatalf("%+v due in %v", h, f.due(l, "t"))
	}
}

func TestCheckCountsLostWorkers(t *testing.T) {
	f := setup(t)
	l := f.worker("w", "")
	f.start(l, "t")
	c := f.claimed(l)
	if h := f.check(l, "t"); h.Crashes != 0 || h.Free {
		t.Fatalf("%+v", h)
	}
	f.lose(l, "t")
	if h := f.check(l, "t"); h.Crashes != 1 || !h.Free {
		t.Fatalf("%+v", h)
	}
	// A worker that was killed while it drained is no crash of the turn.
	c = f.claimed(l)
	_, err := c.Renew(f.ctx, true)
	f.ok(err)
	f.lose(l, "t")
	if h := f.check(l, "t"); h.Crashes != 1 {
		t.Fatalf("%+v", h)
	}
	// Once sealed only the commit is missing, which is repeated.
	c = f.claimed(l)
	_, err = c.Signals(f.ctx)
	f.ok(err)
	f.ok(c.Seal(f.ctx, Change{Set: map[string][]byte{"state": []byte("end")}}))
	f.lose(l, "t")
	if h := f.check(l, "t"); h.Crashes != 1 {
		t.Fatalf("%+v", h)
	}
}

func TestRestore(t *testing.T) {
	f := setup(t)
	l := f.worker("w", "")
	f.start(l, "t")
	if done, err := l.Restore(f.ctx, "t", "topic", "group", []byte("x"), 5); done || err != nil {
		t.Fatal("overwrote a turn", err)
	}
	if missing, err := l.Missing(f.ctx, []string{"t", "u", "v"}); err != nil || !slices.Equal(missing, []string{"u", "v"}) {
		t.Fatal(missing, err)
	}
	if done, err := l.Restore(f.ctx, "u", "topic", "group", []byte("x"), 5); !done || err != nil {
		t.Fatal(done, err)
	}
	c, err := l.Take(f.ctx, "u")
	f.ok(err)
	if c.Epoch != 6 || c.Crashes != MaxCrashes || c.Parts[LostPart] == nil || string(c.Parts["start"]) != "x" {
		t.Fatalf("%+v", c)
	}
	if dup, err := l.Start(f.ctx, "u", "topic", "group", "", []byte("again")); !dup || err != nil {
		t.Fatal(dup, err)
	}
	if again, err := l.Take(f.ctx, "u"); again != nil || err != nil {
		t.Fatal("took a turn that is held", err)
	}
}

func TestWakeOnlyWhatStillWaits(t *testing.T) {
	f := setup(t)
	l := f.worker("w", "")
	find := func(id string) Unfinished {
		t.Helper()
		for cursor := uint64(0); ; {
			page, next, err := l.Walk(f.ctx, durable.Partition(id), cursor, 10)
			f.ok(err)
			for _, one := range page {
				if one.Turn == id {
					return one
				}
			}
			if cursor = next; cursor == 0 {
				t.Fatal("not found: " + id)
			}
		}
	}
	wake := func(u Unfinished, want bool) {
		t.Helper()
		if woken, err := l.Wake(f.ctx, u); err != nil || woken != want {
			t.Fatalf("%+v: %v %v", u, woken, err)
		}
	}
	f.ok(func() error {
		_, err := l.Start(f.ctx, "t", "topic", "group", "hash", []byte("r"))
		return err
	}())
	if u := find("t"); u.Parked || u.Catalog != "hash" {
		t.Fatalf("%+v", u)
	}
	c := f.claimed(l)
	wake(find("t"), false)
	park := func() Unfinished {
		t.Helper()
		_, err := c.Signals(f.ctx)
		f.ok(err)
		f.ok(c.Enter(f.ctx, "p", time.Time{}, Change{}))
		if find("t").Parked {
			t.Fatal("the wait is not stored yet")
		}
		f.ok(c.Wait(f.ctx))
		u := find("t")
		if !u.Parked {
			t.Fatalf("%+v", u)
		}
		return u
	}
	first := park()
	wake(first, true)
	// It keeps its place.
	wake(first, false)
	c = f.claimed(l)
	if !c.Woken || c.Epoch != 2 {
		t.Fatalf("%+v", c)
	}
	wake(first, false)
	park()
	// It went on since it was read.
	wake(first, false)
	if f.next(l) != nil {
		t.Fatal("woken")
	}
}

func TestLoad(t *testing.T) {
	f := setup(t)
	l := f.worker("w", "")
	see := func(due, unfinished, unconfirmed int64) Load {
		t.Helper()
		got, err := l.Load(f.ctx)
		f.ok(err)
		if got.Due != due || got.Unfinished != unfinished || got.Unconfirmed != unconfirmed {
			t.Fatalf("%+v", got)
		}
		return got
	}
	see(0, 0, 0)
	f.start(l, "a")
	f.start(l, "b")
	time.Sleep(20 * time.Millisecond)
	if got := see(2, 2, 0); got.Oldest <= 0 || got.Oldest > time.Minute {
		t.Fatal(got.Oldest)
	}
	c := f.claimed(l)
	see(1, 2, 0)
	f.ok(c.Save(f.ctx, Change{Events: [][]byte{[]byte("one")}}))
	see(1, 2, 1)
}
