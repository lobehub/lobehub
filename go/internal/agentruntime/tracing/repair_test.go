package tracing

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/redis/go-redis/v9"

	"github.com/lobehub/lobehub/go/internal/agenda"
	"github.com/lobehub/lobehub/go/internal/agentruntime/engine"
	"github.com/lobehub/lobehub/go/internal/agentruntime/state"
	"github.com/lobehub/lobehub/go/pkg/js"
)

const one = "op_1798459200000_agt_a_tpc_1_go_0123456789abcdef"

// listless is a Redis that takes no change of a list while it is on.
type listless struct{ on atomic.Bool }

func (*listless) DialHook(next redis.DialHook) redis.DialHook          { return next }
func (*listless) ProcessHook(next redis.ProcessHook) redis.ProcessHook { return next }

func (l *listless) ProcessPipelineHook(next redis.ProcessPipelineHook) redis.ProcessPipelineHook {
	return func(ctx context.Context, cmds []redis.Cmder) error {
		if !l.on.Load() {
			return next(ctx, cmds)
		}
		err := errors.New("the lists do not answer")
		for _, cmd := range cmds {
			cmd.SetErr(err)
		}
		return err
	}
}

// The result is recorded, and then Redis does not take the change of the lists.
// The host sends the result again.
func TestARepeatedResultGetsBackOnTheLists(t *testing.T) {
	f := setup(t)
	s := f.service()
	p := f.ended(s, one)
	f.store(s, p.id)
	f.clean(s, p.id)
	f.clean(s, p.id)
	f.gone(p.id)
	away := &listless{}
	f.db.AddHook(away)
	away.on.Store(true)
	if err := s.Attach(f.ctx, p.id, "first", event); !errors.Is(err, agenda.ErrBehind) {
		t.Fatalf("the host would not send it again: %v", err)
	}
	away.on.Store(false)
	if f.field(p.id, "result:1") == "" || f.db.ZScore(f.ctx, f.list("final"), p.id).Err() == nil {
		t.Fatal("this is about a result that is recorded and on no list")
	}
	f.ok(s.Attach(f.ctx, p.id, "first", event))
	due, err := state.Lists(f.db, f.dep).Due(f.ctx, "final", 10)
	f.ok(err)
	if len(due) != 1 || due[0].Member != p.id {
		t.Fatalf("nobody is going to write it: %v", due)
	}
	if f.db.ZScore(f.ctx, f.list("ended"), p.id).Err() != nil {
		t.Fatal("the watchdog does not see it")
	}
	f.ok(s.writeBack(f.ctx, p.id))
	if got := f.snapshot(p.id); kinds(got.Steps[2].Events) != "done agent_signal.result" {
		t.Fatalf("%v", got.Steps[2].Events)
	}
}

// A part exists long before the answer that it is saved with. The others wait for
// it from the moment when its upload can begin.
func TestTheTimeToStoreAPartBeginsWithItsUpload(t *testing.T) {
	f := setup(t)
	s := f.service()
	defer s.Drain(f.ctx)
	p := f.play(s, one)
	long := time.Now().Add(-2 * bodyTime)
	s.now = func() time.Time { return long }
	p.record.Add(engine.Part{Step: 0, Fields: js.Obj("events", []any{js.Obj("type", "tool_result", "result", dense(4<<20))})})
	r := p.record.(*record)
	r.mu.Lock()
	for r.busy {
		r.idle.Wait()
	}
	s.now = time.Now
	r.mu.Unlock()
	p.save()
	item := f.db.LIndex(f.ctx, f.keys(p.id)[1], 0).Val()
	at, _ := strconv.ParseInt(item[strings.LastIndex(item, ":")+1:], 10, 64)
	if since := time.Since(time.UnixMilli(at)); since > time.Minute {
		t.Fatalf("others wait since %s for %q", since, item)
	}
}

// Looking at a turn moves it to the end of its list, or takes it off.
func TestTheCheckSeesEveryTrace(t *testing.T) {
	for _, over := range []bool{false, true} {
		t.Run(map[bool]string{false: "turns that go on", true: "turns that are gone"}[over], func(t *testing.T) {
			f := setup(t)
			const many = 2*checkPage + 90
			_, err := f.db.Pipelined(f.ctx, func(p redis.Pipeliner) error {
				for i := range many {
					turn := fmt.Sprintf("op_1798459200000_agt_a_tpc_%d_go_0123456789abcdef", i)
					keys := f.keys(turn)
					// Most of them came in the same moment.
					at := strconv.FormatInt(time.Now().Add(-time.Hour).UnixMilli()+int64(i/400), 10)
					p.HSet(f.ctx, keys[0], "about", "{}", "bytes", 1, "at:open", at)
					score, _ := strconv.ParseFloat(at, 64)
					p.ZAdd(f.ctx, f.list("open"), redis.Z{Score: score, Member: turn})
					if !over {
						p.HSet(f.ctx, state.HeadKey(f.dep, turn), "phase", "running")
					}
				}
				return nil
			})
			f.ok(err)
			report, err := Check(f.ctx, f.db, f.dep)
			f.ok(err)
			closed := 0
			if over {
				closed = many
			}
			if report.Bytes != many || report.Closed != closed || report.Waiting != closed {
				t.Fatalf("%d traces: %+v", many, report)
			}
		})
	}
}

// Somebody else has the work already.
func TestWhoComesSecondLeaves(t *testing.T) {
	f := setup(t)
	s, other := f.service(), f.service()
	p := f.ended(s, one)
	f.now(p.id, "upload")
	arrived, release := f.hold(f.s3, "Put", 0)
	done := make(chan error)
	go func() { done <- s.ship(f.ctx, p.id) }()
	<-arrived
	f.now(p.id, "upload")
	if err := other.ship(f.ctx, p.id); err != nil {
		t.Error("upload:", err)
	}
	close(release)
	f.ok(<-done)
	f.upload(s, p.id)

	arrived, release = f.hold(f.r2, "Put", 0)
	f.now(p.id, "final")
	go func() { done <- s.writeBack(f.ctx, p.id) }()
	<-arrived
	f.now(p.id, "final")
	if err := other.writeBack(f.ctx, p.id); err != nil {
		t.Error("write:", err)
	}
	close(release)
	if err := <-done; err != nil && !errors.Is(err, errReplaced) {
		t.Fatal(err)
	}
	f.snapshot(p.id)
}

// The end of a step was not saved, its beginning was.
func TestHalfAStepStaysOutOfTheNextOne(t *testing.T) {
	f := setup(t)
	s := f.service()
	p := f.play(s, one)
	p.ask("one")
	p.record.Add(engine.Part{Step: p.step, Fields: js.Obj("events", []any{js.Obj("type", "tool_result", "result", "of step 1")}, "toolsResult", []any{js.Obj("output", "of step 1")})})
	p.save()
	stats := f.keys(p.id)[0]
	used := f.db.HGet(f.ctx, stats, "bytes").Val()
	f.ok(f.db.HSet(f.ctx, stats, "bytes", 64<<20).Err())
	p.use("lost")
	f.ok(f.db.HSet(f.ctx, stats, "bytes", used).Err())
	p.use("of step 2")
	p.finish()
	f.store(s, p.id)
	got := f.snapshot(p.id)
	if len(got.Steps) != 3 || got.Steps[1].Index != 2 || got.Turn["state"] != "incomplete" {
		t.Fatalf("%d steps, %v", len(got.Steps), got.Turn)
	}
	if step := got.Steps[1]; len(step.Events) != 1 || len(step.Results) != 1 || step.Events[0]["result"] != "of step 2" {
		t.Fatalf("step 2 has %v", step.Events)
	}
}
