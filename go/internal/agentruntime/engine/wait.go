package engine

import (
	"context"
	"errors"
	"slices"
	"time"

	"google.golang.org/protobuf/proto"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentruntime/state"
	"github.com/lobehub/lobehub/go/internal/agentruntime/store"
	"github.com/lobehub/lobehub/go/pkg/agentruntime"
	"github.com/lobehub/lobehub/go/pkg/js"
)

// What a turn waits for, as the status of its operation says it.
const (
	forPeople = "waiting_for_human"
	forTools  = "waiting_for_async_tool"
)

type waiting struct {
	ID     string `json:"id"`
	Status string `json:"status"`
	Since  int64  `json:"since"`
	// Again is set once a worker looked after the turn during this wait. When it
	// gives the turn up then, that is no other wait.
	Again bool `json:"again,omitempty"`
	// Client is set for a model call without a client to run it.
	Client *clientWait `json:"client,omitempty"`
}

// errSettled ends the work on a turn that waits or is finished.
var errSettled = errors.New("the turn needs no worker")

// announce delivers an event to the host once the state is saved. The name
// makes the event the same when it is announced again.
func (t *turn) announce(name string, event *agentruntimev1.TurnEvent) {
	t.change.Events = append(t.change.Events, t.event(name, event))
}

func (t *turn) event(name string, event *agentruntimev1.TurnEvent) []byte {
	event.EventId, event.TurnId, event.Scope = t.id+"/"+name, t.id, t.plan.start.GetScope()
	event.Epoch, event.OccurredAtMs = t.claim.Epoch, t.millis()
	body, err := proto.Marshal(event)
	if err != nil {
		panic(err) // Only text that is not UTF-8 fails, and all of ours was parsed.
	}
	return body
}

// wait gives the turn up until something arrives for it.
func (t *turn) wait(ctx context.Context, status string) error {
	t.Round.Resumed = status == forTools && t.awaitsNews()
	if t.Waiting != nil && t.Waiting.Status != status {
		t.resumed()
	}
	if t.Waiting == nil {
		t.Waiting = &waiting{ID: t.NewID(), Status: status, Since: t.millis()}
		t.reportEnd(status)
	}
	if t.Answer != "" {
		// The next reply follows what the turn waits for.
		t.write(write{Drop: t.Answer})
		t.Answer = ""
	}
	return t.enter(ctx)
}

// enter saves that the turn waits, unless something arrived for it.
func (t *turn) enter(ctx context.Context) error {
	t.countProgress()
	before := t.Trace
	if err := t.prepare(t.pausing()...); err != nil {
		return err
	}
	if err := t.claim.Enter(ctx, t.Waiting.ID, t.nextCheck(), t.change); err != nil {
		t.Trace = before
		if errors.Is(err, state.ErrAhead) {
			return nil
		}
		return err
	}
	t.saved()
	if err := t.flush(ctx); err != nil {
		return err
	}
	return t.park(ctx)
}

// awaitsNews reports a call that ended and left its result to come later.
func (t *turn) awaitsNews() bool {
	for _, s := range t.Round.Steps {
		if slices.ContainsFunc(s.Runs, func(r *run) bool { return r.Status == waits && !r.Held }) {
			return true
		}
	}
	return false
}

// steps are those of the last reply.
func (t *turn) steps() []step {
	if t.Round == nil {
		return nil
	}
	return t.Round.Steps
}

// nextCheck is when a waiting call has to be looked after, or zero.
func (t *turn) nextCheck() time.Time {
	next := int64(0)
	if client := t.Waiting.Client; client != nil {
		next = client.Until
	}
	for _, s := range t.steps() {
		for _, r := range s.Runs {
			if r.Status == waits && r.NextCheck > 0 && (next == 0 || r.NextCheck < next) {
				next = r.NextCheck
			}
		}
	}
	if last := t.plan.start.GetLimits().GetStopMs(); last > 0 && (next == 0 || last < next) {
		next = last
	}
	if next == 0 {
		return time.Time{}
	}
	return time.UnixMilli(next)
}

// park completes a wait that was entered.
func (t *turn) park(ctx context.Context) error {
	w := t.Waiting
	if err := t.insist(ctx, func(ctx context.Context) error {
		return t.Store.Park(ctx, t.row, w.Status, time.UnixMilli(w.Since), t.totals(t.interruption()))
	}); err != nil {
		return err
	}
	events := [][]byte{t.event("parked:"+w.ID, &agentruntimev1.TurnEvent{Kind: &agentruntimev1.TurnEvent_Parked{Parked: &agentruntimev1.Parked{ParkId: w.ID, Status: w.Status}}})}
	if cards := t.openCards(); w.Status == forPeople && len(cards) > 0 {
		asked := &agentruntimev1.ApprovalRequested{AssistantMessageId: t.Round.Answer, Approval: t.plan.approval}
		calls, rows := []any{}, js.Obj()
		for _, c := range cards {
			asked.ToolMessageIds = append(asked.ToolMessageIds, c.Row)
			call := obj(t.rowOf(c.Row).Get("plugin"))
			asked.UnknownApi = asked.UnknownApi || apiOf(t.manifest(call), call) == nil
			calls = append(calls, call)
			rows.Set(js.String(call.Get("id")), c.Row)
		}
		t.told = append(t.told,
			t.update("step_start", t.Round.Answer, js.Obj("pendingToolsCalling", calls, "phase", "human_approval", "requiresApproval", true)),
			t.update("stream_chunk", t.Round.Answer, js.Obj("chunkType", "tools_calling", "toolMessageIds", rows, "toolsCalling", calls)))
		events = append(events, t.event("approval:"+w.ID, &agentruntimev1.TurnEvent{Kind: &agentruntimev1.TurnEvent_ApprovalRequested{ApprovalRequested: asked}}))
	}
	if err := t.claim.Wait(ctx, events...); err != nil {
		return err
	}
	t.showTold()
	t.show("parked", js.Obj("status", w.Status))
	if !w.Again {
		t.stopped(w.Status, w.Status, w.Since)
	}
	return errSettled
}

func (t *turn) interruption() any {
	if t.Waiting.Status != forTools {
		return nil
	}
	return js.Obj("canResume", true, "interruptedAt", isoTime(time.UnixMilli(t.Waiting.Since)), "reason", "async_tool")
}

func (t *turn) totals(interruption any) store.Totals {
	return store.Totals{Progress: t.Progress, UsageDetail: rawOf(t.Usage), CostDetail: rawOf(t.Cost), Interruption: rawOf(interruption)}
}

// resumed ends a wait: the turn has what it needs to go on.
func (t *turn) resumed() {
	w := t.Waiting
	if w == nil {
		return
	}
	if w.Status == forPeople {
		t.Waited += max(0, t.millis()-w.Since)
	}
	t.Waiting = nil
	t.announce("resumed:"+w.ID, &agentruntimev1.TurnEvent{Kind: &agentruntimev1.TurnEvent_Resumed{Resumed: &agentruntimev1.Resumed{ParkId: w.ID}}})
	t.show("resumed", js.Obj())
}

func (t *turn) openCards() []*card {
	var out []*card
	for _, s := range t.steps() {
		if s.Kind == agentruntime.StepAsk && !s.Done {
			out = append(out, s.Cards...)
		}
	}
	return out
}
