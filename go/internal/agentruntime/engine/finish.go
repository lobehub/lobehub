package engine

import (
	"context"
	"errors"
	"slices"
	"strings"
	"time"

	"google.golang.org/protobuf/proto"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentruntime/state"
	"github.com/lobehub/lobehub/go/internal/agentruntime/store"
	"github.com/lobehub/lobehub/go/pkg/agentruntime"
	"github.com/lobehub/lobehub/go/pkg/js"
)

// end is how a turn ends. It is decided once and then committed.
type end struct {
	// Status and Reason are stored on the operation.
	Status string `json:"status"`
	Reason string `json:"reason"`
	// FinishReason and Detail say more for whoever looks into it.
	FinishReason string `json:"finishReason,omitempty"`
	Detail       string `json:"detail,omitempty"`
	Error        object `json:"error,omitempty"`
	// Kind names the error in a log when its own type does not.
	Kind         string `json:"kind,omitempty"`
	Interruption object `json:"interruption,omitempty"`
	At           int64  `json:"at"`
	Commit       string `json:"commit"`
	// Steers are the messages the turn did not take in.
	Steers [][]byte `json:"steers,omitempty"`
	// Reported is set once the hooks of the run heard of the last step.
	Reported bool `json:"reported,omitempty"`
	// Waited is set for a turn that was stopped while it waited.
	Waited bool `json:"waited,omitempty"`
}

func (t *turn) end(e end) {
	e.At, e.Commit = t.millis(), t.NewID()
	if e.Status == "done" {
		if t.Guard.Get("stoppedByRepeatLimit") == true {
			e.Reason = agentruntime.StoppedReason
		}
		if t.Answer != "" {
			// Nothing will be written to it.
			t.write(write{Drop: t.Answer})
			t.Answer = ""
		}
	}
	t.End, t.Next, t.Call, t.Reply = &e, ending, nil, nil
}

// fail ends the turn with an error, which its last answer shows.
func (t *turn) fail(value any) {
	if t.claim.Phase == state.Sealed {
		return
	}
	stored := agentruntime.StoredError(value, t.model().Provider)
	t.withdraw()
	t.mark(agentruntime.MessageError(stored), nil)
	t.show("error", js.Obj("error", agentruntime.ErrorText(stored), "errorType", js.String(stored.Get("type"))))
	raised, _ := value.(agentruntime.Exception)
	t.end(end{Status: "error", Reason: "error", Error: stored, Kind: raised.Kind})
}

// mark adds an error or metadata to the newest answer of the turn, written or
// not.
func (t *turn) mark(failure, metadata object) {
	id := orElse(t.Answer, t.lastAnswer())
	if id == "" {
		return
	}
	row := t.rowOf(id)
	if row == nil {
		row = js.Obj("id", id, "role", "assistant", "content", "", "parentId", t.Parent, "createdAt", t.nowText(), "metadata", js.Obj("operationId", t.id),
			"model", t.model().ID, "provider", t.model().Provider)
	}
	row = row.With("updatedAt", t.nowText(), "metadata", obj(row.Get("metadata")).Clone().Assign(metadata))
	if failure != nil {
		row.Set("error", failure)
	}
	t.put(row)
	t.write(write{Answer: &store.Answer{ID: id, Error: rawOf(objectOrNil(obj(row.Get("error")))), Metadata: rawOf(objectOrNil(metadata))}})
	if t.Answer != "" {
		t.Parent, t.Answer = t.Answer, ""
	}
}

// interrupt ends a turn that the user stopped, maybe while it waited.
func (t *turn) interrupt(waited bool) {
	var interruption object
	if t.Waiting != nil {
		interruption = obj(t.interruption())
	}
	t.withdraw()
	t.countProgress()
	t.mark(nil, js.Obj("interruptedMidStream", true))
	t.show("interrupted", js.Obj("reason", t.Stop.Reason))
	t.end(end{Status: "interrupted", Reason: "interrupted", Interruption: interruption, Waited: waited})
}

// withdraw closes every call that has no result, and gives up a summary that
// is not written.
func (t *turn) withdraw() {
	if t.Summary != nil {
		// Readers would find the empty group instead of its messages.
		t.write(write{Ungroup: t.Summary.ID})
		t.Summary, t.Compress = nil, nil
	}
	if t.Round != nil && !t.Round.Planned && len(t.Round.Calls) > 0 {
		// The reply is stored and nothing was decided about its calls.
		t.Round.Planned = true
		t.Round.Steps = []step{{Kind: agentruntime.StepRun, Calls: t.Round.Calls}}
	}
	if t.Round == nil {
		return
	}
	for i := range t.Round.Steps {
		s := &t.Round.Steps[i]
		if s.Done || s.Kind == agentruntime.StepFinish {
			continue
		}
		switch {
		case s.Kind == agentruntime.StepReject:
			t.refuse(s)
		case s.Runs != nil:
			t.cancelled(s)
			for j, r := range s.Runs {
				if r.Status != settled {
					// LobeHub had no row yet for a call that just runs.
					t.closeRow(r.Row, obj(s.Calls[j]), r.Status != waits && obj(t.rowOf(r.Row).Get("pluginIntervention")) == nil)
				}
				for id, done := range r.Anchors {
					if !done {
						t.closeRow(id, obj(t.rowOf(id).Get("plugin")), false)
					}
				}
			}
		case s.Cards != nil:
			for j, c := range s.Cards {
				t.closeRow(c.Row, obj(s.Calls[j]), false)
			}
		default:
			var rows []store.NewTool
			for _, call := range s.Calls {
				rows = append(rows, t.openRow(t.newPlace(obj(call)), obj(call), agentruntime.AbortedRow(obj(call)).Without("role", "plugin", "tool_call_id")))
			}
			t.write(write{Tools: rows, Parent: t.Round.Answer})
		}
		s.Done = true
	}
}

// closeRow stores that a call was given up. Fresh is set when nothing was shown
// of the call before.
func (t *turn) closeRow(id string, call object, fresh bool) {
	row := agentruntime.AbortedRow(call)
	if fresh {
		row.Set("pluginIntervention", serverCard(obj(row.Get("pluginIntervention"))))
	}
	t.settleRow(id, js.Obj("content", row.Get("content"), "pluginIntervention", row.Get("pluginIntervention"), "updatedAt", t.nowText()))
	progress := t.Progress
	t.write(write{Result: &store.ToolOutcome{ID: id, Content: str(row.Get("content")), Intervention: rawOf(row.Get("pluginIntervention")), GivenUp: true}, Progress: &progress})
}

// finish commits the end. Once sealed the turn takes no more signals, and
// every worker that finds it commits the same.
func (t *turn) finish(ctx context.Context) error {
	if t.claim.Phase != state.Sealed {
		if t.isChild() && t.End.Status == "done" && t.End.FinishReason == "completed" {
			// Nobody can send this conversation another message afterwards. A
			// stop leaves it at the end that was decided.
			joined, err := t.join(ctx, func() { t.End, t.Round, t.Next, t.Begun = nil, nil, asking, false })
			if joined || err != nil && !errors.Is(err, ErrStopped) {
				return err
			}
		}
		if !t.End.Reported && t.End.Status != "abandoned" && t.End.Interruption.Get("reason") != "human_rejected" {
			t.End.Reported = true
			t.reportEnd(t.End.Status)
		}
		if err := t.save(ctx, false); err != nil {
			return err
		}
		left, err := t.steers(ctx)
		if err != nil {
			return err
		}
		t.End.Steers = nil
		for _, one := range left {
			t.End.Steers = append(t.End.Steers, one.Body)
		}
		before := t.Trace
		if err = t.prepare(t.ended()...); err != nil {
			return err
		}
		if err = t.claim.Seal(ctx, t.change); err != nil {
			t.Trace = before
			if errors.Is(err, state.ErrAhead) {
				return nil
			}
			return err
		}
		t.saved()
	}
	return t.commitEnd(ctx)
}

func (t *turn) isChild() bool { return t.plan.start.GetScope().GetParentTurnId() != "" }

func (t *turn) commitEnd(ctx context.Context) error {
	e := t.End
	totals := t.totals(objectOrNil(e.Interruption))
	totals.TraceS3Key = t.tracePath()
	last := store.End{
		Totals: totals, CommitID: e.Commit, Status: e.Status, CompletionReason: e.Reason, FinishReason: e.FinishReason, Error: rawOf(e.Error),
		Model: t.model().ID, Provider: t.model().Provider, ForceFinish: t.Forced != "", Approvals: t.Approvals, WaitingMs: t.Waited, At: time.UnixMilli(e.At),
		TailID: t.Parent, ThreadError: rawOf(objectOrNil(agentruntime.ThreadError(e.Error))),
	}
	var rev int64
	var err error
	if t.over == nil {
		err = t.insist(ctx, func(ctx context.Context) (err error) {
			rev, err = t.Store.Finish(ctx, t.row, last)
			return err
		})
		if refused := store.Refused(err); refused != nil && t.hopeless(ctx, refused) {
			t.log.Error("the database refused the end of the turn, which is stored without its details", "error", refused)
			err = t.insist(ctx, func(ctx context.Context) (err error) {
				rev, err = t.Store.Finish(ctx, t.row, last.Bare())
				return err
			})
		}
	} else if rev = t.over.HistoryRev; t.over.CommitID != e.Commit {
		err = t.over
	}
	var ended *store.EndedError
	status, reason := e.Status, e.Reason
	switch {
	case err == nil:
	case errors.As(err, &ended):
		// Somebody else ended the operation, for example by deleting its topic.
		status, reason = ended.Status, ended.Status
	case errors.Is(err, store.ErrGone):
	default:
		return err
	}
	if status == "interrupted" && t.Stop != nil && t.Stop.Reason == outOfTime {
		reason = outOfTime
	}
	event, err := t.finished(status, reason, uint64(rev))
	if err != nil {
		return err
	}
	t.showTold()
	t.show("step_complete", js.Obj("phase", "execution_complete", "reason", e.FinishReason, "reasonDetail", e.Detail))
	done := &agentruntimev1.TurnEvent{}
	if err = proto.Unmarshal(event, done); err != nil {
		return err
	}
	t.show("ended", done)
	if err = t.claim.Finish(ctx, event); err != nil {
		return err
	}
	if ended != nil {
		reason = ended.Status
	} else {
		reason = e.Reason
	}
	t.stopped(status, reason, e.At)
	return errSettled
}

// finished reports the end. Rev is the history revision that was stored with
// it. A turn that did not hold the conversation has only the one it began with.
func (t *turn) finished(status, reason string, rev uint64) ([]byte, error) {
	e := t.End
	done := &agentruntimev1.Finished{Status: status, Reason: reason, FinalMessageId: t.lastAnswer(), HistoryRev: orElse(rev, t.plan.start.GetScope().GetHistoryRev()), Waited: e.Waited}
	if e.Error != nil {
		done.ErrorJson = string(js.Stringify(e.Error))
	}
	if !t.row.StartedAt.IsZero() {
		done.ElapsedMs = max(0, e.At-t.row.StartedAt.UnixMilli())
	}
	for _, body := range e.Steers {
		signal, err := readSignal(body)
		if err != nil {
			return nil, err
		}
		done.Steers = append(done.Steers, signal.GetSteer())
	}
	if t.Early != nil {
		done.FinishEarlyEntryId = t.Early.Entry
	}
	for _, row := range agentruntime.PendingRows(t.talk.Messages()) {
		done.PendingToolMessageIds = append(done.PendingToolMessageIds, str(obj(row).Get("id")))
	}
	return t.event("finished", &agentruntimev1.TurnEvent{Kind: &agentruntimev1.TurnEvent_Finished{Finished: done}}), nil
}

// lastAnswer is the row of the newest reply of this turn.
func (t *turn) lastAnswer() string {
	for _, row := range slices.Backward(t.talk.Rows) {
		if obj(row).Get("role") == "assistant" {
			return str(obj(row).Get("id"))
		}
	}
	return ""
}

func readSignal(body []byte) (*agentruntimev1.SignalRequest, error) {
	signal := &agentruntimev1.SignalRequest{}
	return signal, proto.Unmarshal(body, signal)
}

func marshalSignal(signal *agentruntimev1.SignalRequest) ([]byte, error) {
	return proto.Marshal(signal)
}

func sortedKeys(set map[any]bool) []any {
	out := make([]any, 0, len(set))
	for key := range set {
		out = append(out, key)
	}
	slices.SortFunc(out, func(a, b any) int { return strings.Compare(str(a), str(b)) })
	return out
}
