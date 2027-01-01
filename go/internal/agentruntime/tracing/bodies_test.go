package tracing

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"math/rand/v2"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/lobehub/lobehub/go/internal/agentruntime/fleet"
	"github.com/lobehub/lobehub/go/internal/agentruntime/state"
	"github.com/lobehub/lobehub/go/internal/agentruntime/tracing/s3test"
	"github.com/lobehub/lobehub/go/internal/redisdb"
)

func dense(size int) string {
	raw := make([]byte, size/2)
	random := rand.NewChaCha8([32]byte{3})
	_, _ = random.Read(raw)
	return hex.EncodeToString(raw)
}

// alone are the parts that went to the bucket by themselves.
func (f *fixture) alone() []string {
	return slices.DeleteFunc(f.s3.Keys(""), func(key string) bool { return len(f.s3.Body(key)) < 1<<20 })
}

func TestALargePartGoesToTheBucketByItself(t *testing.T) {
	f := setup(t)
	s := f.service()
	defer s.Drain(f.ctx)
	arrived, release := f.hold(f.s3, "Put", 0)
	large := dense(4 << 20)
	p := f.play(s, "op_1798459200000_agt_a_tpc_1_go_0123456789abcdef")
	p.ask("one")
	began := time.Now()
	p.use(large)
	<-arrived
	if took := time.Since(began); took > time.Second {
		t.Fatal("the turn waited for the bucket", took)
	}
	queue := strings.Join(f.db.LRange(f.ctx, f.keys(p.id)[1], 0, -1).Val(), "")
	if len(queue) > 1<<20 || !strings.Contains(queue, "@") {
		t.Fatal(len(queue), "bytes in Redis")
	}
	// What came before goes alone. Whoever wants to use the part waits for it.
	f.now(p.id, "upload")
	f.ok(s.ship(f.ctx, p.id))
	s.worked = func(work string, _ time.Duration, err error) { t.Errorf("a wait counts as work: %s, %v", work, err) }
	f.now(p.id, "upload")
	if err := s.ship(f.ctx, p.id); !errors.Is(err, errNotYet) {
		t.Fatal(err)
	}
	s.worked = func(string, time.Duration, error) {}
	if strings.Contains(f.log.String(), "upload") {
		t.Fatal(f.log)
	}
	close(release)
	p.ask("two")
	p.finish()
	// The next request has the text as well.
	eventually(t, "the parts in the bucket", func() bool { return len(f.alone()) == 2 })
	f.store(s, p.id)
	got := f.snapshot(p.id)
	if got.Turn["state"] != "ready" || len(got.Steps) != 4 || got.Steps[1].Events[0]["result"] != large {
		t.Fatalf("%d steps, %v", len(got.Steps), got.Turn)
	}
	// It goes with the recording.
	f.ok(s.ship(f.ctx, p.id))
	if left := f.s3.Keys(""); len(left) != 0 {
		t.Fatalf("left: %q", left)
	}
}

// The process that had the part died, or the bucket stays away.
func TestALargePartThatNeverArrivesIsAGap(t *testing.T) {
	f := setup(t)
	s := f.service()
	large := dense(4 << 20)
	f.s3.Break(func(r s3test.Request) *s3test.Fault {
		if r.Op == "Put" {
			return &s3test.Fault{Status: 503, Code: "SlowDown"}
		}
		return nil
	})
	p := f.play(s, "op_1798459200000_agt_a_tpc_1_go_0123456789abcdef")
	p.ask("one")
	p.use(large)
	p.ask("two")
	p.finish()
	short, cancel := testContext(f, 100*time.Millisecond)
	s.Drain(short)
	cancel()
	f.s3.Break(nil)

	other := f.service()
	f.now(p.id, "upload")
	f.ok(other.ship(f.ctx, p.id))
	f.now(p.id, "upload")
	if err := other.ship(f.ctx, p.id); !errors.Is(err, errNotYet) {
		t.Fatal(err)
	}
	other.now = func() time.Time { return time.Now().Add(bodyTime + time.Second) }
	f.store(other, p.id)
	got := f.snapshot(p.id)
	if got.Turn["state"] != "incomplete" || got.Steps[0].Events[0]["type"] != "llm_result" {
		t.Fatalf("%d steps, %v", len(got.Steps), got.Turn)
	}
	// The next request has the text of the result as well.
	if missing, _ := json.Marshal(got.Turn["missingSteps"]); string(missing) != "[[1,2]]" {
		t.Fatalf("missing: %s", missing)
	}
}

// Traces give way before Redis is full, and the turns go on.
func TestTracesPauseWhenTheyTakeTooMuchRoom(t *testing.T) {
	f := setup(t)
	s := f.service()
	p := f.play(s, "op_1798459200000_agt_a_tpc_1_go_0123456789abcdef")
	p.ask("one")
	report := func() Report {
		t.Helper()
		r, err := Check(f.ctx, f.db, f.dep)
		f.ok(err)
		f.ok(p.ledger.Report(f.ctx, fleet.Ready, true))
		return r
	}
	if r := report(); r.Paused || r.Bytes == 0 {
		t.Fatalf("%+v", r)
	}
	used := f.field(p.id, "bytes")
	f.ok(f.db.HSet(f.ctx, f.keys(p.id)[0], "bytes", mostBytes+1).Err())
	if r := report(); !r.Paused {
		t.Fatalf("%+v", r)
	}
	f.ok(f.db.HSet(f.ctx, f.keys(p.id)[0], "bytes", used).Err())
	p.ask("two")
	if f.field(p.id, "bytes") != used || f.field(p.id, "gap") == "" {
		t.Fatal("recorded all the same")
	}
	if ttl := f.db.PTTL(f.ctx, state.PausedKey(f.dep)).Val(); ttl <= time.Minute || ttl > pauseTime {
		t.Fatal(ttl)
	}
	f.ok(f.db.Del(f.ctx, state.PausedKey(f.dep)).Err())
	f.ok(p.ledger.Report(f.ctx, fleet.Ready, true))
	p.ask("three")
	p.finish()
	f.store(s, p.id)
	if got := f.snapshot(p.id); got.Turn["state"] != "incomplete" || len(got.Steps) != 3 {
		t.Fatalf("%d steps, %v", len(got.Steps), got.Turn)
	}
}

// The state of a turn is stored next to its recording, and only that is deleted.
func TestContentsAreKeptApart(t *testing.T) {
	f := setup(t)
	objects := Contents(bucket(f.s3))
	body := []byte("content")
	place, name := "agent-content/v1/d/op%3A1/", bodyName(body)
	for range 2 {
		f.ok(objects.Put(f.ctx, place+name, body))
	}
	if n := f.s3.Count("Put", ""); n != 1 {
		t.Fatal(n, "writes")
	}
	f.ok(objects.Put(f.ctx, "agent-content/v1/d/op%3A12/"+name, body))
	got, err := objects.Get(f.ctx, place+name)
	f.ok(err)
	if string(got) != "content" {
		t.Fatal(string(got))
	}
	if _, err = objects.Get(f.ctx, place+strings.Repeat("0", 64)+".zst"); !errors.Is(err, state.ErrGone) {
		t.Fatal(err)
	}
	f.s3.Break(func(r s3test.Request) *s3test.Fault { return &s3test.Fault{Status: 503, Code: "SlowDown"} })
	short, cancel := testContext(f, redisdb.Timeout)
	defer cancel()
	if _, err = objects.Get(short, place+name); err == nil || errors.Is(err, state.ErrGone) {
		t.Fatal("an outage is not a loss", err)
	}
	f.s3.Break(nil)
	f.ok(objects.Delete(f.ctx, place))
	if left := f.s3.Keys(""); len(left) != 1 {
		t.Fatal(left)
	}
}

func testContext(f *fixture, limit time.Duration) (context.Context, context.CancelFunc) {
	return context.WithTimeout(f.ctx, limit)
}
