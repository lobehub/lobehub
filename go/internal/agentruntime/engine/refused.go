package engine

import (
	"context"
	"errors"

	"github.com/lobehub/lobehub/go/internal/agentruntime/state"
	"github.com/lobehub/lobehub/go/internal/agentruntime/store"
	"github.com/lobehub/lobehub/go/pkg/agentruntime"
	"github.com/lobehub/lobehub/go/pkg/js"
)

// blockedError says that the first of the writes was not made.
type blockedError struct{ error }

func (e *blockedError) Unwrap() error { return e.error }

// stopping reports that the user stopped the turn, heard or not.
func (t *turn) stopping(ctx context.Context) bool {
	return t.Stop != nil || t.claim.Stopping || t.claim.Stopped(ctx)
}

// hopeless reports whether the turn has to do without what the database refused.
// Every worker would be refused the same data. Anything else, such as a missing
// right, somebody can repair, so the turn has its usual tries first, unless the
// user does not want to wait for them.
func (t *turn) hopeless(ctx context.Context, r *store.Refusal) bool {
	return r.ForData() || t.claim.Crashes >= state.MaxCrashes || t.stopping(ctx)
}

// givesUp reports whether the turn ends for this error. One that has no plan could
// not even be claimed, and its end would be refused as well.
func (t *turn) givesUp(ctx context.Context, err error, r *store.Refusal) bool {
	var blocked *blockedError
	if t.plan == nil || t.failing() && !errors.As(err, &blocked) {
		return false // There is nothing left to give up.
	}
	return t.hopeless(ctx, r)
}

// failing reports that the turn ends, and not because it is done.
func (t *turn) failing() bool { return t.End != nil && t.End.Status != "done" }

// refused gives up what the database refused, and ends the turn.
func (t *turn) refused(ctx context.Context, err error, r *store.Refusal) error {
	t.log.Error("the database refused a change of the turn", "error", r)
	if blocked := (*blockedError)(nil); errors.As(err, &blocked) {
		t.dropWrite(refusalOf(err, r))
	}
	if t.failing() {
		return nil
	}
	if !r.ForData() && t.stopping(ctx) {
		if err := t.hear(ctx); err != nil {
			return err
		}
		if t.Stop == nil {
			t.Stop = &stopped{} // Another worker heard it, and could not save what it said.
		}
		return t.halt(ctx)
	}
	t.fail(refusalOf(err, r))
	return nil
}

// dropWrite gives up the first write. What was to hang on its rows hangs on what
// they were to follow, and nothing of it is left half done.
func (t *turn) dropWrite(failure object) {
	w := t.writes[0]
	t.writes = t.writes[1:]
	switch {
	case w.Open != nil:
		t.rehang(w.Open.ID, w.Open.ParentID)
		if t.Answer == w.Open.ID {
			t.Answer = ""
		}
	case w.Answer != nil:
		if t.Round != nil && t.Round.Answer == w.Answer.ID && !t.Round.Planned {
			t.Round = nil // The answer does not name its calls, so they get no rows.
		}
	case w.Users != nil:
		for _, message := range w.Users {
			t.rehang(message.ID, message.ParentID)
		}
	case w.Tools != nil:
		for _, row := range w.Tools {
			t.rehang(row.ID, w.Parent)
		}
	case w.Result != nil && !w.Result.GivenUp:
		// Without a result the call would look as if it still ran.
		const text = "The result of this tool call could not be saved."
		shown := agentruntime.MessageError(failure)
		t.settleRow(w.Result.ID, js.Obj("content", text, "pluginError", shown, "updatedAt", t.nowText()))
		progress := t.Progress
		t.write(write{Result: &store.ToolOutcome{ID: w.Result.ID, Content: text, Error: rawOf(shown), GivenUp: true}, Progress: &progress})
	case w.Decision != nil:
		// The card would go on asking.
		t.closeRow(w.Decision.MessageID, obj(t.rowOf(w.Decision.MessageID).Get("plugin")), false)
	case w.Summarized != nil && t.Summary == nil:
		// A worker from before this one already went on with the summary.
		t.write(write{Ungroup: w.Summarized.ID})
	}
}

// rehang moves what follows a row that is not there.
func (t *turn) rehang(from, to string) {
	if t.Parent == from {
		t.Parent = to
	}
	for i := range t.writes {
		w := &t.writes[i]
		if w.Open != nil && w.Open.ParentID == from {
			w.Open.ParentID = to
		}
		if w.Parent == from {
			w.Parent = to
		}
		for j := range w.Users {
			if w.Users[j].ParentID == from {
				w.Users[j].ParentID = to
			}
		}
	}
}

// refusalOf is the error of a turn whose data was refused, with the fields that
// formatErrorForState of LobeHub gives it.
func refusalOf(err error, r *store.Refusal) object {
	message := r.Error()
	if long := (*store.CallIDError)(nil); errors.As(err, &long) {
		message = long.Error()
		if long.Thought {
			return js.Obj("errorType", "ToolCallIdEmbedsThoughtSignature", "message", message)
		}
	}
	pg := js.Obj("code", r.Code, "severity", r.Severity)
	for key, value := range map[string]string{"column": r.Column, "constraint": r.Constraint, "table": r.Table} {
		if value != "" {
			pg.Set(key, value)
		}
	}
	return js.Obj("attribution", "harness", "body", js.Obj("message", message, "pg", pg), "category", "stream", "countAsFailure", true,
		"httpStatus", 500.0, "message", message, "retryable", false, "severity", "error", "type", r.Kind())
}

// withoutSummary reports an error after which the turn goes on without the
// summary: a message or the group was deleted, or the database refuses it. No
// failure of a summary ends a turn.
func withoutSummary(err error) bool {
	var blocked *blockedError
	return errors.As(err, &blocked) && (errors.Is(err, store.ErrGone) || store.Refused(err) != nil)
}
