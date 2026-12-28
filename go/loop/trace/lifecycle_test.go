package trace

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"maps"
	"os"
	"os/exec"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/redis/go-redis/v9"

	"github.com/lobehub/lobehub/go/agent/durable"
	"github.com/lobehub/lobehub/go/agent/testredis"
	"github.com/lobehub/lobehub/go/loop/trace/s3test"
)

const event = `[{"type":"agent_signal.result","data":{"text":"<ok>"},"timestamp":5}]`

// ended is a turn with three steps that is over.
func (f *fixture) ended(s *Service, id string) *played {
	f.t.Helper()
	p := f.play(s, id)
	p.ask("one")
	p.use("found")
	p.finish()
	return p
}

func kinds(events []map[string]any) string {
	var out []string
	for _, one := range events {
		out = append(out, one["type"].(string))
	}
	return strings.Join(out, " ")
}

func TestAResultArrivesBeforeTheFirstWrite(t *testing.T) {
	f := setup(t)
	s := f.service()
	p := f.play(s, "op_1798459200000_agt_a_tpc_1_go_0123456789abcdef")
	p.ask("one")
	f.ok(s.Attach(f.ctx, p.id, "early", event))
	f.upload(s, p.id)
	p.finish()
	f.upload(s, p.id)
	f.store(s, p.id)
	got := f.snapshot(p.id)
	if kinds(got.Steps[1].Events) != "done agent_signal.result" || kinds(got.Steps[0].Events) != "llm_result" {
		t.Fatalf("%v", got.Steps[1].Events)
	}
	if ids, _ := json.Marshal(got.Loop["attachedEvents"]); string(ids) != `["early"]` {
		t.Fatalf("%s", ids)
	}
}

func TestALateResultIsAddedToTheSnapshot(t *testing.T) {
	for _, emptied := range []bool{false, true} {
		t.Run(map[bool]string{false: "recording there", true: "recording gone"}[emptied], func(t *testing.T) {
			f := setup(t)
			s := f.service()
			p := f.ended(s, "op_1798459200000_agt_a_tpc_1_go_0123456789abcdef")
			f.store(s, p.id)
			before := f.snapshot(p.id)
			revision := f.latest(p.id).Revision
			if emptied {
				f.s3.Remove(f.s3.Keys("")...)
			}
			f.ok(s.Attach(f.ctx, p.id, "first", event))
			f.ok(s.Attach(f.ctx, p.id, "first", event))
			if err := s.Attach(f.ctx, p.id, "first", `[]`); err == nil {
				t.Fatal("the same event with another result")
			}
			f.store(s, p.id)
			got := f.snapshot(p.id)
			if len(got.Steps) != 3 || kinds(got.Steps[2].Events) != "done agent_signal.result" || got.Loop["state"] != "ready" || got.Cost != before.Cost {
				t.Fatalf("%v %v", got.Steps, got.Loop)
			}
			if got.messages(t, 0) != before.messages(t, 0) {
				t.Fatal("the messages changed")
			}
			f.ok(s.Attach(f.ctx, p.id, "second", event))
			f.store(s, p.id)
			if got = f.snapshot(p.id); kinds(got.Steps[2].Events) != "done agent_signal.result agent_signal.result" {
				t.Fatalf("%v", got.Steps[2].Events)
			}
			if emptied {
				// Nothing is built up again, readers go to the snapshot.
				if keys := f.s3.Keys("agent-traces/v1/" + fingerprint([]byte("tenant"))); len(keys) != 0 {
					t.Fatalf("%q", keys)
				}
				return
			}
			l := f.latest(p.id)
			if l.Revision != revision+2 || l.Snapshot == nil || l.Snapshot.Revision != l.Revision || l.State != "ready" {
				t.Fatalf("%+v", l)
			}
			if got.Loop["version"] != float64(l.Revision) {
				t.Fatalf("the snapshot says it is version %v, latest.json %d", got.Loop["version"], l.Revision)
			}
			var doc manifest
			lib := newLibrary(f.ctx, s.recordings, rootOf(p.id))
			f.ok(lib.read(strings.TrimSuffix(strings.TrimPrefix(l.ManifestKey, rootOf(p.id)+"directory-"), ".json.zst"), &doc))
			if doc.Completion == nil || doc.Completion.Seq != 3 || len(doc.Completion.Events) != 2 {
				t.Fatalf("%+v", doc.Completion)
			}
		})
	}
}

func TestAResultArrivesDuringTheFirstWrite(t *testing.T) {
	f := setup(t)
	s := f.service()
	p := f.ended(s, "op_1798459200000_agt_a_tpc_1_go_0123456789abcdef")
	f.upload(s, p.id)
	arrived, release := f.hold(f.r2, "Put", 0)
	f.now(p.id, finalSet)
	done := make(chan error)
	go func() { done <- s.writeBack(f.ctx, p.id) }()
	<-arrived
	f.ok(s.Attach(f.ctx, p.id, "first", event))
	close(release)
	f.ok(<-done)
	if got := f.snapshot(p.id); kinds(got.Steps[2].Events) != "done" {
		t.Fatalf("%v", got.Steps[2].Events)
	}
	// It is still to be done, without anybody asking for it. R2 takes one write
	// a second for a key, so this one comes too early and is made again.
	f.r2.Spacing = time.Second
	if err := s.writeBack(f.ctx, p.id); !errors.Is(err, errUnavailable) {
		t.Fatalf("too early: %v", err)
	}
	time.Sleep(time.Second)
	f.now(p.id, finalSet)
	f.ok(s.writeBack(f.ctx, p.id))
	if got := f.snapshot(p.id); kinds(got.Steps[2].Events) != "done agent_signal.result" {
		t.Fatalf("%v", got.Steps[2].Events)
	}
}

func TestALateResultWaitsWhenTheSnapshotCannotBeRead(t *testing.T) {
	f := setup(t)
	s := f.service()
	p := f.ended(s, "op_1798459200000_agt_a_tpc_1_go_0123456789abcdef")
	f.store(s, p.id)
	before := f.r2.Body(pathOf(p.id))
	f.ok(s.Attach(f.ctx, p.id, "late", event))
	f.r2.Break(func(r s3test.Request) *s3test.Fault {
		if r.Op == "Get" {
			return &s3test.Fault{Status: 503, Code: "SlowDown"}
		}
		return nil
	})
	if err := s.writeBack(f.ctx, p.id); err == nil || string(f.r2.Body(pathOf(p.id))) != string(before) {
		t.Fatalf("%v", err)
	}
	// Another writer comes in between reading and writing.
	raced := false
	f.r2.Break(func(r s3test.Request) *s3test.Fault {
		if r.Op == "Put" && !raced {
			raced = true
			f.r2.Store(pathOf(p.id), before)
			return &s3test.Fault{Status: 412, Code: "PreconditionFailed"}
		}
		return nil
	})
	f.now(p.id, finalSet)
	if err := s.writeBack(f.ctx, p.id); err != errReplaced {
		t.Fatalf("%v", err)
	}
	f.now(p.id, finalSet)
	f.ok(s.writeBack(f.ctx, p.id))
	if got := f.snapshot(p.id); kinds(got.Steps[2].Events) != "done agent_signal.result" {
		t.Fatalf("%v", got.Steps[2].Events)
	}
	// Someone deleted the file: it is written once more.
	f.r2.Break(nil)
	f.r2.Remove(pathOf(p.id))
	f.ok(s.Attach(f.ctx, p.id, "later", event))
	f.store(s, p.id)
	if got := f.snapshot(p.id); kinds(got.Steps[2].Events) != "done agent_signal.result agent_signal.result" {
		t.Fatalf("%v", got.Steps[2].Events)
	}
}

func TestWhatIsNoResultIsRefused(t *testing.T) {
	f := setup(t)
	s := f.service()
	p := f.ended(s, "op_1798459200000_agt_a_tpc_1_go_0123456789abcdef")
	for _, bad := range []string{``, `{}`, `[1]`, `[{"data":{"apiKey":"k"}}]`} {
		if s.Attach(f.ctx, p.id, "e", bad) == nil {
			t.Errorf("%s: taken", bad)
		}
	}
	f.ok(s.Attach(f.ctx, "op_1798459200000_agt_a_tpc_unknown_go_0123456789abcdef", "e", event))
}

func TestAnOutageOfOneBucketHoldsUpNothingElse(t *testing.T) {
	f := setup(t)
	s := f.service()
	f.r2.Break(func(s3test.Request) *s3test.Fault { return &s3test.Fault{Status: 503, Code: "SlowDown"} })
	p := f.ended(s, "op_1798459200000_agt_a_tpc_1_go_0123456789abcdef")
	f.upload(s, p.id)
	f.now(p.id, finalSet)
	short, cancel := context.WithTimeout(f.ctx, 300*time.Millisecond)
	defer cancel()
	if s.writeBack(short, p.id) == nil {
		t.Fatal("written")
	}
	other := f.play(s, "op_1798459200000_agt_a_tpc_2_go_0123456789abcdef")
	other.ask("one")
	f.upload(s, other.id)
	if f.latest(other.id) == nil || f.latest(p.id).State != "ready" || f.latest(p.id).Snapshot != nil {
		t.Fatal("the recordings wait as well")
	}
	if f.db.ZScore(f.ctx, f.keys(p.id)[4], p.id).Err() != redis.Nil {
		t.Fatal("expires without a snapshot")
	}
	f.r2.Break(nil)
	f.store(s, p.id)
	if f.latest(p.id).Snapshot == nil {
		t.Fatal("not made up for")
	}
}

// clean deletes the recording, or looks at its place once more.
func (f *fixture) clean(s *Service, turn string) {
	f.t.Helper()
	f.now(turn, expirySet)
	f.ok(s.ship(f.ctx, turn))
}

// gone checks that Redis has nothing of the turn any more.
func (f *fixture) gone(turn string) {
	f.t.Helper()
	keys := f.keys(turn)
	if n := f.db.Exists(f.ctx, keys[0], keys[1], keys[0]+":stage").Val(); n != 0 {
		f.t.Fatalf("the record stays: %v", f.db.HGetAll(f.ctx, keys[0]).Val())
	}
	for _, set := range keys[3:8] {
		if f.db.ZScore(f.ctx, set, turn).Err() != redis.Nil {
			f.t.Fatalf("%s still names the turn", set)
		}
	}
	if used := f.db.HGet(f.ctx, keys[2], "bytes").Val(); used != "0" {
		f.t.Fatalf("%s bytes are counted", used)
	}
}

func TestTheRecordingGoesOnceTheSnapshotIsThere(t *testing.T) {
	f := setup(t)
	s := f.service()
	p := f.ended(s, "op_1798459200000_agt_a_tpc_1_go_0123456789abcdef")
	f.upload(s, p.id)
	if len(f.s3.Keys("")) == 0 || f.db.ZScore(f.ctx, f.keys(p.id)[4], p.id).Err() != redis.Nil {
		t.Fatal("deleted before the snapshot was written")
	}
	f.ok(s.Attach(f.ctx, p.id, "early", event))
	f.store(s, p.id)
	// It is due at once.
	f.ok(s.ship(f.ctx, p.id))
	if left := f.s3.Keys(""); len(left) != 0 {
		t.Fatalf("left: %q", left)
	}
	if f.r2.Body(pathOf(p.id)) == nil {
		t.Fatal("the snapshot is gone")
	}
	// Until the second look, Redis only knows the place.
	record := f.db.HGetAll(f.ctx, f.keys(p.id)[0]).Val()
	at, _ := strconv.ParseInt(record["recheckAt"], 10, 64)
	if left := time.Until(time.UnixMilli(at)); left < 59*time.Minute || left > time.Hour {
		t.Fatalf("looks again in %v", left)
	}
	delete(record, "recheckAt")
	if want := map[string]string{"about": `{"root":"` + rootOf(p.id) + `","path":"` + pathOf(p.id) + `"}`, "purging": "1", "attached": "1", "written": "1"}; !maps.Equal(record, want) {
		t.Fatalf("%v stays", record)
	}
	f.ok(s.ship(f.ctx, p.id))
	if f.field(p.id, "about") == "" {
		t.Fatal("looked again too early")
	}
	// What arrived meanwhile goes with the second look.
	f.s3.Store(rootOf(p.id)+fingerprint([]byte("late"))+".zst", nil)
	f.clean(s, p.id)
	if len(f.s3.Keys("")) != 0 {
		t.Fatal("not swept")
	}
	f.gone(p.id)
}

// A recording that stays longer than it has to is no trace that is missing, and
// the numbers and the log tell them apart.
func TestAFailedCleanupIsToldApart(t *testing.T) {
	f := setup(t)
	s := f.service()
	told := map[string]int{}
	s.worked = func(work string, _ time.Duration, err error) { told[fmt.Sprint(work, " ", err == nil)]++ }
	p := f.ended(s, "op_go_1")
	f.upload(s, p.id)
	f.store(s, p.id)
	f.s3.Break(func(s3test.Request) *s3test.Fault { return &s3test.Fault{Status: 500, Code: "InternalError"} })
	short, cancel := context.WithTimeout(f.ctx, 300*time.Millisecond)
	defer cancel()
	if s.ship(short, p.id) == nil {
		t.Fatal("deleted")
	}
	f.s3.Break(nil)
	f.clean(s, p.id)
	if want := map[string]int{"upload true": 1, "final true": 1, "clean false": 1, "clean true": 1}; !maps.Equal(told, want) {
		t.Errorf("told %v", told)
	}
	if log := f.log.String(); strings.Contains(log, "stored later") || !strings.Contains(log, `msg="the recording of a trace is deleted later" operationId=op_go_1 work=clean failures=1`) {
		t.Errorf("logged %s", log)
	}
}

func TestAResultAfterTheCleanup(t *testing.T) {
	for _, swept := range []bool{false, true} {
		t.Run(map[bool]string{false: "before the second look", true: "after it"}[swept], func(t *testing.T) {
			f := setup(t)
			s := f.service()
			p := f.ended(s, "op_1798459200000_agt_a_tpc_1_go_0123456789abcdef")
			f.ok(s.Attach(f.ctx, p.id, "first", event))
			f.store(s, p.id)
			f.clean(s, p.id)
			if swept {
				f.clean(s, p.id)
				f.gone(p.id)
			}
			write := func(want string) {
				t.Helper()
				f.now(p.id, finalSet)
				f.ok(s.writeBack(f.ctx, p.id))
				if got := f.snapshot(p.id); len(got.Steps) != 3 || kinds(got.Steps[2].Events) != want {
					t.Fatalf("%v", got.Steps[2].Events)
				}
			}
			// The snapshot has this one, whatever Redis forgot.
			f.ok(s.Attach(f.ctx, p.id, "first", event))
			write("done agent_signal.result")
			// These two come at the same time as a write of somebody else.
			f.ok(s.Attach(f.ctx, p.id, "second", event))
			f.ok(s.Attach(f.ctx, p.id, "second", event))
			f.ok(s.Attach(f.ctx, p.id, "third", event))
			others := f.r2.Body(pathOf(p.id))
			raced := false
			f.r2.Break(func(r s3test.Request) *s3test.Fault {
				if r.Op == "Put" && !raced {
					raced = true
					var out strings.Builder
					changed, err := amend(strings.NewReader(string(others)), []result{{"other", []json.RawMessage{json.RawMessage(`{"type":"other"}`)}}}, 0, &out)
					if err != nil || !changed {
						t.Error(changed, err)
					}
					f.r2.Store(pathOf(p.id), []byte(out.String()))
				}
				return nil
			})
			f.now(p.id, finalSet)
			if err := s.writeBack(f.ctx, p.id); err != errReplaced {
				t.Fatal(err)
			}
			// Nothing goes before it is written.
			if swept == (f.db.ZScore(f.ctx, f.keys(p.id)[4], p.id).Err() == nil) {
				t.Fatal("a second look at the wrong time")
			}
			if !swept {
				f.clean(s, p.id)
			}
			write("done agent_signal.result other agent_signal.result agent_signal.result")
			if ids, _ := json.Marshal(f.snapshot(p.id).Loop["attachedEvents"]); string(ids) != `["first","other","second","third"]` {
				t.Fatalf("%s", ids)
			}
			if len(f.s3.Keys("")) != 0 {
				t.Fatalf("built up again: %q", f.s3.Keys(""))
			}
			f.gone(p.id)
		})
	}
}

// A result that comes while the recording is being deleted is written, and the
// deletion is finished all the same.
func TestAResultDuringTheCleanup(t *testing.T) {
	f := setup(t)
	s := f.service()
	p := f.ended(s, "op_1798459200000_agt_a_tpc_1_go_0123456789abcdef")
	f.store(s, p.id)
	arrived, release := f.hold(f.s3, "Delete", 0)
	done := make(chan error)
	go func() { done <- s.ship(f.ctx, p.id) }()
	<-arrived
	f.ok(s.Attach(f.ctx, p.id, "first", event))
	f.ok(s.writeBack(f.ctx, p.id))
	f.ok(s.Attach(f.ctx, p.id, "second", event))
	close(release)
	f.ok(<-done)
	if len(f.s3.Keys("")) != 0 || f.field(p.id, "result:1") != "" || f.field(p.id, "result:2") == "" {
		t.Fatalf("%q %v", f.s3.Keys(""), f.db.HGetAll(f.ctx, f.keys(p.id)[0]).Val())
	}
	f.now(p.id, finalSet)
	f.ok(s.writeBack(f.ctx, p.id))
	if got := f.snapshot(p.id); kinds(got.Steps[2].Events) != "done agent_signal.result agent_signal.result" {
		t.Fatalf("%v", got.Steps[2].Events)
	}
	f.clean(s, p.id)
	f.gone(p.id)
}

func TestAResultWithoutASnapshot(t *testing.T) {
	f := setup(t)
	s := f.service()
	f.row = func(string) (string, error) { return "", errors.New("the database is away") }
	if s.Attach(f.ctx, "op_1798459200000_agt_a_tpc_1_go_0123456789abcdef", "e", event) == nil {
		t.Fatal("the result is lost")
	}
	// The operation was deleted, had no trace, or names one that is not its own.
	for _, path := range []string{"", pathOf("op_1798459200000_agt_a_tpc_2_go_0123456789abcdef"), rootOf("op_1798459200000_agt_a_tpc_1_go_0123456789abcdef") + "op_1798459200000_agt_a_tpc_1_go_0123456789abcdef.json.zst", "files/op_1798459200000_agt_a_tpc_1_go_0123456789abcdef.json.zst"} {
		f.row = func(string) (string, error) { return path, nil }
		f.ok(s.Attach(f.ctx, "op_1798459200000_agt_a_tpc_1_go_0123456789abcdef", "e", event))
		if f.db.Exists(f.ctx, f.keys("op_1798459200000_agt_a_tpc_1_go_0123456789abcdef")[0]).Val() != 0 {
			t.Fatalf("%q was taken", path)
		}
	}
	// Someone deleted the file. Nothing can bring it back.
	f.row = func(turn string) (string, error) { return pathOf(turn), nil }
	f.ok(s.Attach(f.ctx, "op_1798459200000_agt_a_tpc_1_go_0123456789abcdef", "e", event))
	f.now("op_1798459200000_agt_a_tpc_1_go_0123456789abcdef", finalSet)
	f.ok(s.writeBack(f.ctx, "op_1798459200000_agt_a_tpc_1_go_0123456789abcdef"))
	if f.db.Exists(f.ctx, f.keys("op_1798459200000_agt_a_tpc_1_go_0123456789abcdef")[0]).Val() != 0 || len(f.r2.Keys("")) != 0 {
		t.Fatal(f.r2.Keys(""))
	}
}

func TestNothingGoesWhileTheSnapshotCannotBeWritten(t *testing.T) {
	f := setup(t)
	s := f.service()
	p := f.ended(s, "op_1798459200000_agt_a_tpc_1_go_0123456789abcdef")
	f.store(s, p.id)
	f.clean(s, p.id)
	f.clean(s, p.id)
	f.r2.Break(func(s3test.Request) *s3test.Fault { return &s3test.Fault{Status: 503, Code: "SlowDown"} })
	f.ok(s.Attach(f.ctx, p.id, "late", event))
	if s.writeBack(f.ctx, p.id) == nil || f.field(p.id, "result:1") == "" {
		t.Fatal("given up")
	}
	f.ok(f.db.ZAdd(f.ctx, f.keys(p.id)[6], redis.Z{Member: p.id, Score: float64(time.Now().Add(-10 * time.Minute).UnixMilli())}).Err())
	if report, err := Check(f.ctx, f.db, f.dep); err != nil || report.Overdue != 1 {
		t.Fatalf("nobody hears of it: %+v %v", report, err)
	}
	f.r2.Break(nil)
	f.now(p.id, finalSet)
	f.ok(s.writeBack(f.ctx, p.id))
	f.gone(p.id)
}

func TestADeletedSource(t *testing.T) {
	t.Run("before the write", func(t *testing.T) {
		f := setup(t)
		s := f.service()
		p := f.play(s, "op_1798459200000_agt_a_tpc_1_go_0123456789abcdef")
		p.ask("one")
		f.ok(s.Purge(f.ctx, p.id))
		if f.field(p.id, "end") != "" {
			t.Fatal("closed while the turn exists")
		}
		// The turn goes, and nobody closes its trace.
		f.ok(p.ledger.Drop(f.ctx, p.id))
		report, err := Check(f.ctx, f.db, f.dep)
		f.ok(err)
		if report.Closed != 0 {
			t.Fatal("too early")
		}
		f.ok(f.db.ZAdd(f.ctx, f.keys(p.id)[5], redis.Z{Member: p.id, Score: 1}).Err())
		report, err = Check(f.ctx, f.db, f.dep)
		f.ok(err)
		if report.Closed != 1 || report.Waiting != 1 {
			t.Fatalf("%+v", report)
		}
		// Nothing goes before the snapshot is there.
		f.upload(s, p.id)
		f.r2.Break(func(s3test.Request) *s3test.Fault { return &s3test.Fault{Status: 503, Code: "SlowDown"} })
		f.now(p.id, finalSet)
		if err = s.writeBack(f.ctx, p.id); err == nil {
			t.Fatal("written")
		}
		f.r2.Break(nil)
		f.upload(s, p.id)
		if len(f.s3.Keys(rootOf(p.id))) == 0 {
			t.Fatal("the only copy is gone")
		}
		f.store(s, p.id)
		got := f.snapshot(p.id)
		if got.Reason != "interrupted" || got.Loop["state"] != "incomplete" || len(got.Steps) != 1 || got.Cost != 0.5 {
			t.Fatalf("%+v", got)
		}
		f.ok(s.ship(f.ctx, p.id))
		if keys := f.s3.Keys(""); len(keys) != 0 {
			t.Fatalf("left: %q", keys)
		}
	})
	t.Run("after it", func(t *testing.T) {
		f := setup(t)
		s := f.service()
		p := f.ended(s, "op_1798459200000_agt_a_tpc_1_go_0123456789abcdef")
		f.store(s, p.id)
		f.ok(p.ledger.Drop(f.ctx, p.id))
		f.ok(s.Purge(f.ctx, p.id))
		f.ok(s.Purge(f.ctx, p.id))
		f.ok(s.ship(f.ctx, p.id))
		if len(f.s3.Keys("")) != 0 || f.r2.Body(pathOf(p.id)) == nil {
			t.Fatalf("%q %q", f.s3.Keys(""), f.r2.Keys(""))
		}
	})
	t.Run("at once when the turn is gone", func(t *testing.T) {
		f := setup(t)
		s := f.service()
		p := f.play(s, "op_1798459200000_agt_a_tpc_1_go_0123456789abcdef")
		p.ask("one")
		f.ok(p.ledger.Drop(f.ctx, p.id))
		f.ok(s.Purge(f.ctx, p.id))
		f.store(s, p.id)
		if f.snapshot(p.id).Reason != "interrupted" {
			t.Fatal("not written")
		}
	})
}

func TestTheCheckFindsWhatNobodyDoes(t *testing.T) {
	f := setup(t)
	s := f.service()
	running := f.play(s, "op_1798459200000_agt_a_tpc_running_go_0123456789abcdef")
	running.ask("one")
	p := f.ended(s, "op_1798459200000_agt_a_tpc_1_go_0123456789abcdef")
	keys := f.keys(p.id)
	f.ok(f.db.ZRem(f.ctx, keys[7], p.id).Err())
	f.ok(f.db.ZRem(f.ctx, keys[3], p.id).Err())
	f.ok(f.db.ZAdd(f.ctx, keys[6], redis.Z{Member: p.id, Score: float64(time.Now().Add(-10 * time.Minute).UnixMilli())}).Err())
	f.ok(f.db.ZAdd(f.ctx, f.keys(running.id)[5], redis.Z{Member: running.id, Score: 1}).Err())
	// Two of them at the same time register it once.
	var both sync.WaitGroup
	var mu sync.Mutex
	requeued := 0
	for range 2 {
		both.Go(func() {
			report, err := Check(f.ctx, f.db, f.dep)
			mu.Lock()
			defer mu.Unlock()
			if err != nil || report.Overdue != 1 || report.Waiting != 1 || report.Closed != 0 || report.Oldest < 9*time.Minute {
				t.Errorf("%+v %v", report, err)
			}
			requeued += report.Requeued
		})
	}
	both.Wait()
	if requeued != 1 {
		t.Fatalf("registered %d times", requeued)
	}
	f.ok(s.writeBack(f.ctx, p.id))
	f.store(s, p.id)
	f.snapshot(p.id)
	if f.r2.Count("Put", "") != 1 {
		t.Fatal("written twice")
	}
	if report, err := Check(f.ctx, f.db, f.dep); err != nil || report != (Report{}) {
		t.Fatalf("%+v %v", report, err)
	}
	if f.field(running.id, "end") != "" {
		t.Fatal("closed a turn that goes on")
	}
}

func TestADownloadOfATurnThatGoesOn(t *testing.T) {
	f := setup(t)
	s := f.service()
	defer s.Drain(f.ctx)
	p := f.play(s, "op_1798459200000_agt_a_tpc_1_go_0123456789abcdef")
	s.Prepare(p.id)
	p.ask("one")
	f.upload(s, p.id)
	s.Prepare(p.id)
	s.Prepare(p.id)
	eventually(t, "a stage", func() bool { return f.latest(p.id).Stage != nil })
	stage := f.latest(p.id).Stage
	got := unpack(t, f.s3.Body(stage.Key))
	if stage.Key != rootOf(p.id)+"snapshot-1.json.zst" || stage.Revision != 1 || len(got.Steps) != 1 || got.Reason != "" || got.Completed != 0 || got.Loop["state"] != "recording" {
		t.Fatalf("%+v %+v", stage, got)
	}
	// It stays when the turn goes on, and none is made after the end.
	p.use("found")
	f.upload(s, p.id)
	if l := f.latest(p.id); l.Revision != 2 || l.Stage == nil || l.Stage.Revision != 1 {
		t.Fatalf("%+v", l)
	}
	p.finish()
	f.ok(s.stage(f.ctx, p.id))
	if n := len(slices.DeleteFunc(f.s3.Keys(""), func(key string) bool { return !strings.Contains(key, "/snapshot-") })); n != 1 {
		t.Fatalf("%d stages", n)
	}
	f.store(s, p.id)
	if len(f.r2.Keys("")) != 1 {
		t.Fatal("no snapshot")
	}
}

func TestAWorkerWithoutItsLeaseWritesNothing(t *testing.T) {
	f := setup(t)
	slow, fast := f.service(), f.service()
	slow.uploadLease, slow.writeLease = time.Second, 800*time.Millisecond
	p := f.play(slow, "op_1798459200000_agt_a_tpc_1_go_0123456789abcdef")
	p.ask("one")
	f.now(p.id, dueSet)
	arrived, release := f.hold(f.s3, "Put", 0)
	failed := make(chan error)
	refused := func(script *redis.Script, args ...any) {
		t.Helper()
		record := func() map[string]string {
			all := f.db.HGetAll(f.ctx, f.keys(p.id)[0]).Val()
			delete(all, "writeUntil") // The one that works renews it.
			return all
		}
		before := record()
		if got, err := slow.run(f.ctx, script, p.id, args...).Int(); err != nil || got != 0 {
			t.Fatalf("%v %v", got, err)
		}
		if after := record(); !maps.Equal(before, after) {
			t.Fatalf("%v, then %v", before, after)
		}
	}
	go func() { failed <- slow.ship(f.ctx, p.id) }()
	<-arrived
	f.ok(fast.ship(f.ctx, p.id))
	if f.latest(p.id) != nil {
		t.Fatal("two at the same time")
	}
	refused(publishScript, "another", "{}", 1, "", "", 1, 1, 1, 0)
	time.Sleep(1100 * time.Millisecond)
	f.upload(fast, p.id)
	first := string(f.s3.Body(rootOf(p.id) + latestName))
	close(release)
	if err := <-failed; err == nil {
		t.Fatal("the slow one succeeded")
	}
	if string(f.s3.Body(rootOf(p.id)+latestName)) != first || f.latest(p.id).Revision != 1 {
		t.Fatal("the slow one published")
	}
	p.finish()
	f.upload(fast, p.id)

	// The same with the final write.
	arrived, release = f.hold(f.r2, "Put", 0)
	f.now(p.id, finalSet)
	go func() { failed <- slow.writeBack(f.ctx, p.id) }()
	<-arrived
	time.Sleep(time.Second)
	if f.field(p.id, "writer") == "" || f.r2.Body(pathOf(p.id)) != nil {
		t.Fatal("the lease is not renewed")
	}
	refused(finishScript, "another", 0)
	f.ok(f.db.HSet(f.ctx, f.keys(p.id)[0], "writer", "", "writeUntil", 0).Err())
	f.now(p.id, finalSet)
	f.ok(fast.writeBack(f.ctx, p.id))
	stored := string(f.r2.Body(pathOf(p.id)))
	close(release)
	if err := <-failed; err == nil {
		t.Fatal("the slow one succeeded")
	}
	time.Sleep(50 * time.Millisecond)
	if stored == "" || string(f.r2.Body(pathOf(p.id))) != stored {
		t.Fatal("overwritten by the slow one")
	}
}

// TestWorkerProcess is not a test: the next one starts it and kills it.
func TestWorkerProcess(t *testing.T) {
	dep := os.Getenv("TRACE_TEST_DEPLOYMENT")
	if dep == "" {
		t.Skip("only a part of another test")
	}
	db, err := durable.Open(testredis.URL(t), dep, 8)
	if err != nil {
		t.Fatal(err)
	}
	recordings, snapshots, err := FromEnv(os.Getenv)
	if err != nil {
		t.Fatal(err)
	}
	s, err := New(Config{Redis: db, Deployment: dep, Recordings: *recordings, Snapshots: *snapshots, Finished: func(_ context.Context, turn string) (string, error) { return pathOf(turn), nil }, Log: slog.New(slog.DiscardHandler)})
	if err != nil {
		t.Fatal(err)
	}
	s.uploadLease, s.writeLease = 2*time.Second, 2*time.Second
	ctx, cancel := context.WithCancel(t.Context())
	go func() {
		// The input ends with the process that started this one.
		_, _ = io.Copy(io.Discard, os.Stdin)
		cancel()
	}()
	_, _ = os.Stdout.WriteString("ready\n")
	s.Run(ctx)
}

func (f *fixture) process() *exec.Cmd {
	f.t.Helper()
	cmd := exec.Command(os.Args[0], "-test.run=^TestWorkerProcess$")
	cmd.Env = append(os.Environ(), "TRACE_TEST_DEPLOYMENT="+f.dep, "GO_TEST_REDIS_URL="+testredis.URL(f.t))
	for prefix, server := range map[string]*s3test.Server{"AGENT_RUNTIME_S3_": f.s3, "S3_": f.r2} {
		cmd.Env = append(cmd.Env, prefix+"ENDPOINT="+server.URL, prefix+"REGION=auto", prefix+"BUCKET="+server.Bucket, prefix+"ACCESS_KEY_ID=id",
			prefix+"SECRET_ACCESS_KEY=secret", prefix+"ENABLE_PATH_STYLE=1")
	}
	out, err := cmd.StdoutPipe()
	f.ok(err)
	_, err = cmd.StdinPipe()
	f.ok(err)
	f.ok(cmd.Start())
	f.t.Cleanup(func() { _ = cmd.Process.Kill(); _ = cmd.Wait() })
	if line, err := bufio.NewReader(out).ReadString('\n'); err != nil || line != "ready\n" {
		f.t.Fatalf("%q %v", line, err)
	}
	return cmd
}

func TestAnotherProcessFinishesWhatAKilledOneBegan(t *testing.T) {
	for _, test := range []struct {
		name string
		op   string
		r2   bool
		// n is which request of this kind is under way, landed whether it takes
		// effect.
		n      int
		landed bool
	}{
		{"during an upload", "Put", false, 0, false},
		{"before latest.json", "Put", false, 3, false},
		{"after latest.json", "Put", false, 3, true},
		{"before the snapshot", "Put", true, 0, false},
		{"after the snapshot", "Put", true, 0, true},
	} {
		t.Run(test.name, func(t *testing.T) {
			t.Parallel()
			f := setup(t)
			p := f.ended(f.service(), "op_1798459200000_agt_a_tpc_1_go_0123456789abcdef")
			server := f.s3
			if test.r2 {
				server = f.r2
			}
			arrived := make(chan struct{})
			var mu sync.Mutex
			n := test.n
			dead := make(chan struct{})
			server.Break(func(r s3test.Request) *s3test.Fault {
				mu.Lock()
				defer mu.Unlock()
				if r.Op != test.op {
					return nil
				}
				if n--; n != -1 {
					return nil
				}
				close(arrived)
				if test.landed {
					return &s3test.Fault{Wait: dead, Lose: true}
				}
				return &s3test.Fault{Wait: dead, Status: 500}
			})
			first := f.process()
			<-arrived
			f.ok(first.Process.Kill())
			_ = first.Wait()
			close(dead)
			f.process()
			eventually(t, "the end of the work", func() bool { return f.field(p.id, "recheckAt") != "" })
			got := f.snapshot(p.id)
			if len(got.Steps) != 3 || got.Loop["state"] != "ready" || got.Loop["version"] != 1.0 {
				t.Fatalf("%d steps, %v", len(got.Steps), got.Loop)
			}
			if left := f.s3.Keys(""); len(left) != 0 || f.db.ZCard(f.ctx, f.keys(p.id)[7]).Val() != 0 {
				t.Fatalf("left: %q", left)
			}
			if f.r2.Uploads() != 0 {
				t.Fatal("parts stay behind")
			}
		})
	}
}
