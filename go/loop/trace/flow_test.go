package trace

import (
	"context"
	"encoding/json"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/lobehub/lobehub/go/agent/ledger"
	"github.com/lobehub/lobehub/go/loop/trace/s3test"
)

func TestATurnIsRecordedWhileItRunsAndWrittenWhenItEnds(t *testing.T) {
	f := setup(t)
	s := f.service()
	// The recording can be looked at after the end.
	f.s3.Break(func(r s3test.Request) *s3test.Fault {
		if r.Op == "Delete" {
			return &s3test.Fault{Status: 503, Code: "SlowDown"}
		}
		return nil
	})
	ctx, cancel := context.WithCancel(f.ctx)
	done := make(chan struct{})
	go func() { s.Run(ctx); close(done) }()
	defer func() { cancel(); <-done }()

	p := f.play(s, "op_1798459200000_agt_a_tpc_1_go_0123456789abcdef")
	p.ask("one")
	p.use("found")
	// Nothing hurries while it runs.
	time.Sleep(600 * time.Millisecond)
	if keys := f.s3.Keys(""); len(keys) > 0 {
		t.Fatalf("uploaded at once: %q", keys)
	}
	f.now(p.id, dueSet)
	eventually(t, "a first revision", func() bool { return f.latest(p.id) != nil })
	l := f.latest(p.id)
	if l.Format != 1 || l.Revision != 1 || l.State != "recording" || l.Covered != 2 || l.Received != 2 || l.Expected != nil || l.Cause != nil || l.Stage != nil || l.Snapshot != nil {
		t.Fatalf("latest.json: %+v", l)
	}
	if f.s3.Body(l.ManifestKey) == nil || len(f.r2.Keys("")) > 0 {
		t.Fatal("no manifest, or a snapshot of a turn that goes on")
	}
	p.ask("two")
	p.finish()
	eventually(t, "the snapshot", func() bool { return f.latest(p.id).Snapshot != nil })
	got := f.snapshot(p.id)
	if len(got.Steps) != 4 || got.Total != 4 || got.Agent != "agt" || got.Operation != p.id || got.Reason != "done" || got.Completed != p.at || got.Cost != 1.5 {
		t.Fatalf("snapshot: %+v", got)
	}
	for i, step := range got.Steps {
		if step.Index != i || len(step.Events) != 1 {
			t.Fatalf("step %d: %+v", i, step)
		}
	}
	if got := got.messages(t, 2); got != "system:<Be> kind & brief|user:one|assistant:answer one|tool:found|user:two|" {
		t.Fatalf("messages: %s", got)
	}
	if got.Loop["state"] != "ready" || got.Loop["engine"] != "go-v1" || got.Loop["missingSteps"] != nil || got.Loop["unresolvedSteps"] != nil {
		t.Fatalf("loop: %v", got.Loop)
	}
	// The last step asked for nothing. Readers must not look for its request.
	if got.Steps[3].Loop["schema"] != nil || got.Steps[2].Loop["schema"] != loopSchema {
		t.Fatalf("schemas: %v %v", got.Steps[3].Loop, got.Steps[2].Loop)
	}
	l = f.latest(p.id)
	if l.State != "ready" || *l.Expected != 4 || l.Covered != 4 || *l.Cause != "done" || l.Snapshot.Key != pathOf(p.id) || l.Snapshot.Revision != l.Revision || l.Snapshot.WrittenAt == "" {
		t.Fatalf("latest.json at the end: %+v %+v", l, l.Snapshot)
	}
	eventually(t, "an end of the work", func() bool { return f.db.ZCard(f.ctx, f.keys(p.id)[7]).Val() == 0 })
	if n := f.db.LLen(f.ctx, f.keys(p.id)[1]).Val(); n != 0 || f.db.HGet(f.ctx, f.keys(p.id)[2], "bytes").Val() != "0" {
		t.Fatalf("%d parts stay in Redis, %s bytes are counted", n, f.db.HGet(f.ctx, f.keys(p.id)[2], "bytes").Val())
	}
	if f.s3.Count("List", "") > 0 {
		t.Fatal("the bucket was searched")
	}
}

func TestOnlyWhatTheHostAsksForIsRecorded(t *testing.T) {
	f := setup(t)
	s := f.service()
	start := startOf("op_1798459200000_agt_a_tpc_1_go_0123456789abcdef")
	start.Trace.Record = false
	if s.Open(start) != nil {
		t.Fatal("recorded against the policy")
	}
	start.Trace = nil
	if s.Open(start) != nil {
		t.Fatal("recorded without a policy")
	}
	for name, change := range map[string]func(){
		"another turn":     func() { start.Trace.Prefix = rootOf("op_1798459200000_agt_a_tpc_2_go_0123456789abcdef") },
		"no prefix":        func() { start.Trace.Prefix = "" },
		"a legacy path":    func() { start.Trace.Prefix = "agent-traces/agt/tpc/" },
		"a strange agent":  func() { start.Scope.AgentId = "../files" },
		"its own partials": func() { start.Scope.AgentId = "_partial" },
	} {
		start = startOf("op_1798459200000_agt_a_tpc_1_go_0123456789abcdef")
		change()
		if s.Open(start) != nil {
			t.Errorf("%s: recorded", name)
		}
	}
	if s.Open(startOf("op_1798459200000_agt_a_tpc_1_go_0123456789abcdef")).Path() != "agent-traces/agt/tpc/op_1798459200000_agt_a_tpc_1_go_0123456789abcdef.json.zst" {
		t.Fatal("another path than the previous engine")
	}
}

func TestABatchHoldsWholeSteps(t *testing.T) {
	f := setup(t)
	s := f.service()
	p := f.play(s, "op_1798459200000_agt_a_tpc_1_go_0123456789abcdef")
	for i := range 70 {
		p.use(strings.Repeat("x", i))
	}
	f.now(p.id, dueSet)
	f.ok(s.ship(f.ctx, p.id))
	if l := f.latest(p.id); l.Covered != 64 {
		t.Fatalf("%d steps in a batch", l.Covered)
	}
	// An open step stays until it is closed.
	p.record.Add(partOf(p.step, "half"))
	eventually(t, "the half step in Redis", func() bool {
		p.save()
		last := f.db.LIndex(f.ctx, f.keys(p.id)[1], -1).Val()
		return strings.HasPrefix(last, "p70:")
	})
	f.upload(s, p.id)
	if l := f.latest(p.id); l.Covered != 70 || f.db.LLen(f.ctx, f.keys(p.id)[1]).Val() != 1 {
		t.Fatalf("covered %d, %d parts left", l.Covered, f.db.LLen(f.ctx, f.keys(p.id)[1]).Val())
	}
	p.use("half")
	p.finish()
	f.store(s, p.id)
	got := f.snapshot(p.id)
	if len(got.Steps) != 72 || len(got.Steps[70].Events) != 2 || got.Loop["state"] != "ready" {
		t.Fatalf("%d steps, %+v", len(got.Steps), got.Loop)
	}
}

func TestALongTurnIsLinked(t *testing.T) {
	f := setup(t)
	s := f.service()
	p := f.play(s, "op_1798459200000_agt_a_tpc_1_go_0123456789abcdef")
	for i := range 140 {
		if i%7 == 6 {
			p.use("found")
		} else {
			p.ask(strings.Repeat("y", i))
		}
	}
	p.finish()
	f.store(s, p.id)
	var newest publication
	f.ok(json.Unmarshal([]byte(f.field(p.id, "published")), &newest))
	l := newLibrary(f.ctx, s.recordings, newest.Root)
	f.ok(l.open(&newest, f.dep))
	if len(l.doc.Links) != 2 || len(l.doc.Pages) != 5 || l.doc.LLMCallCount != 120 || len(l.doc.Versions) != 1 {
		t.Fatalf("manifest: %d links, %d pages, %d calls", len(l.doc.Links), len(l.doc.Pages), l.doc.LLMCallCount)
	}
	// The older revisions can still be read.
	older := pages{}
	f.ok(l.read(l.doc.Versions[1], &older))
	if len(older) != int(newest.Revision)-1 {
		t.Fatalf("%d older revisions of %d", len(older), newest.Revision)
	}
	calls := map[uint64]timing{}
	f.ok(l.read(l.doc.LLMCallPages[1], &calls))
	if calls[1].LLMCall != "call-0" || calls[1].Status != "completed" || len(calls) != 120 {
		t.Fatalf("calls: %+v", calls[1])
	}
	got := f.snapshot(p.id)
	if text := got.messages(t, 138); strings.Count(text, "|") != 1+119*2+19 && !strings.HasPrefix(text, "system:") {
		t.Fatalf("messages: %d", strings.Count(text, "|"))
	}
}

func TestAnotherWorkerGoesOn(t *testing.T) {
	f := setup(t)
	s := f.service()
	p := f.play(s, "op_1798459200000_agt_a_tpc_1_go_0123456789abcdef")
	p.ask("one")
	// The worker dies with a half step that was not saved.
	p.record.Add(partOf(p.step, "lost"))
	f.ok(p.claim.Release(f.ctx, 0, false))
	p.take(f.service(), startOf(p.id))
	p.use("found")
	p.ask("two")
	p.finish()
	f.store(s, p.id)
	got := f.snapshot(p.id)
	if len(got.Steps) != 4 || len(got.Steps[1].Events) != 1 || got.Loop["state"] != "ready" {
		t.Fatalf("%+v", got.Loop)
	}
	if got.messages(t, 2) == "" || got.Steps[2].Loop["epoch"] == got.Steps[0].Loop["epoch"] {
		t.Fatal("the second worker is not to be seen")
	}
}

func TestNoRoomLeavesAGap(t *testing.T) {
	f := setup(t)
	s := f.service()
	p := f.play(s, "op_1798459200000_agt_a_tpc_1_go_0123456789abcdef")
	p.ask("one")
	stats := f.keys(p.id)[2]
	used := f.db.HGet(f.ctx, stats, "bytes").Val()
	f.ok(f.db.HSet(f.ctx, stats, "bytes", 64<<20).Err())
	p.ask("two")
	f.ok(f.db.HSet(f.ctx, stats, "bytes", used).Err())
	p.ask("three")
	p.finish()
	f.store(s, p.id)
	got := f.snapshot(p.id)
	if len(got.Steps) != 3 || got.Steps[1].Index != 2 || got.Loop["state"] != "incomplete" {
		t.Fatalf("%d steps, %v", len(got.Steps), got.Loop)
	}
	if missing, _ := json.Marshal(got.Loop["missingSteps"]); string(missing) != "[[1,1]]" {
		t.Fatalf("missing: %s", missing)
	}
	// What follows a gap does not refer to it.
	if got.messages(t, 1) != "system:<Be> kind & brief|user:one|assistant:answer one|user:two|assistant:answer two|user:three|" || got.Steps[1].Loop["inputSource"] != nil {
		t.Fatal(got.messages(t, 1))
	}
	if l := f.latest(p.id); l.State != "incomplete" || *l.MissingReason != lostRecord || l.Covered != 1 || l.Received != 4 {
		t.Fatalf("latest.json: %+v", l)
	}
}

func TestADamagedStepCostsOnlyItself(t *testing.T) {
	f := setup(t)
	s := f.service()
	p := f.play(s, "op_1798459200000_agt_a_tpc_1_go_0123456789abcdef")
	p.use("one")
	p.use("two")
	p.use("three")
	f.ok(f.db.LSet(f.ctx, f.keys(p.id)[1], 3, "e1:nonsense").Err())
	p.finish()
	f.store(s, p.id)
	got := f.snapshot(p.id)
	if missing, _ := json.Marshal(got.Loop["missingSteps"]); len(got.Steps) != 3 || string(missing) != "[[1,1]]" {
		t.Fatalf("%d steps, missing %s", len(got.Steps), missing)
	}
	if !strings.Contains(f.log.String(), "cannot be read") {
		t.Fatal("nobody hears of it")
	}
}

func TestTheRecordingBucketIsEmptiedWhileTheTurnRuns(t *testing.T) {
	f := setup(t)
	s := f.service()
	p := f.play(s, "op_1798459200000_agt_a_tpc_1_go_0123456789abcdef")
	p.ask("one")
	p.use("found")
	f.upload(s, p.id)
	f.s3.Remove(f.s3.Keys("")...)
	p.ask("two")
	p.use("more")
	p.finish()
	f.store(s, p.id)
	l := f.latest(p.id)
	if l.State != "incomplete" || *l.MissingReason != lostObjects || l.Covered != 5 || l.Snapshot == nil {
		t.Fatalf("latest.json: %+v", l)
	}
	got := f.snapshot(p.id)
	missing, _ := json.Marshal([]any{got.Loop["missingSteps"], got.Loop["unresolvedSteps"]})
	if len(got.Steps) != 3 || string(missing) != "[[[0,1]],[[2,2]]]" || got.Steps[0].Loop["inputSource"] != "missing" {
		t.Fatalf("%d steps, %s", len(got.Steps), missing)
	}
}

func TestTheEndWaitsForTheCommit(t *testing.T) {
	f := setup(t)
	s := f.service()
	p := f.play(s, "op_1798459200000_agt_a_tpc_1_go_0123456789abcdef")
	p.ask("one")
	p.seal()
	f.upload(s, p.id)
	f.now(p.id, finalSet)
	f.ok(s.writeBack(f.ctx, p.id))
	if l := f.latest(p.id); l.State != "recording" || len(f.r2.Keys("")) > 0 {
		t.Fatalf("written before the outcome is in the database: %+v", l)
	}
	f.ok(p.claim.Finish(f.ctx, nil))
	f.store(s, p.id)
	if got := f.snapshot(p.id); got.Loop["state"] != "ready" {
		t.Fatalf("%v", got.Loop)
	}
}

func TestSignalsSurroundEachStep(t *testing.T) {
	f := setup(t)
	s := f.service()
	p := f.play(s, "op_1798459200000_agt_a_tpc_1_go_0123456789abcdef")
	start := startOf(p.id)
	start.Trace.CaptureSignals = true
	p.record = s.Open(start)
	p.use("found")
	p.finish()
	f.store(s, p.id)
	events := f.snapshot(p.id).Steps[0].Events
	if len(events) != 3 || events[0]["type"] != "agent_signal.source" || events[2]["type"] != "agent_signal.source" {
		t.Fatalf("%v", events)
	}
	if data := events[0]["data"].(map[string]any); data["sourceId"] != p.id+":before:0" || data["scopeKey"] != "topic:tpc" || data["chainId"] != "chain:"+p.id+":before:0" || data["sourceType"] != "runtime.before_step" {
		t.Fatalf("%v", data)
	}
}

func TestDrainEndsAfterTheWorkUnderWay(t *testing.T) {
	f := setup(t)
	s := f.service()
	p := f.play(s, "op_1798459200000_agt_a_tpc_1_go_0123456789abcdef")
	p.ask("one")
	p.finish()
	arrived, release := f.hold(f.s3, "Put", 0)
	done := make(chan struct{})
	go func() { s.Run(f.ctx); close(done) }()
	<-arrived
	drained := make(chan struct{})
	go func() { s.Drain(f.ctx); close(drained) }()
	select {
	case <-drained:
		t.Fatal("did not wait")
	case <-time.After(200 * time.Millisecond):
	}
	close(release)
	<-drained
	<-done
	if f.latest(p.id) == nil {
		t.Fatal("the upload was given up")
	}
	s.Prepare(p.id)

	// The next process does the rest.
	next := f.service()
	ctx, cancel := context.WithCancel(f.ctx)
	defer cancel()
	go next.Run(ctx)
	eventually(t, "the snapshot", func() bool { return len(f.r2.Keys("")) == 1 })

	// Work that hangs is given up in time.
	p = f.play(next, "op_1798459200000_agt_a_tpc_2_go_0123456789abcdef")
	p.ask("one")
	p.finish()
	arrived, release = f.hold(f.r2, "Put", 0)
	defer close(release)
	<-arrived
	limit, stop := context.WithTimeout(f.ctx, 300*time.Millisecond)
	defer stop()
	next.Drain(limit)
	if f.field(p.id, "writer") != "" || f.field(p.id, "writeFailures") != "1" {
		t.Fatal("the lease was not given back")
	}
}

func TestTheKeysOfALedgerAreShared(t *testing.T) {
	keys := ledger.TraceKeys("d", "t")
	if len(keys) != 9 || slices.Contains(keys, "") {
		t.Fatalf("%q", keys)
	}
}
