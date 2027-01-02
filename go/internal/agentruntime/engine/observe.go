package engine

import (
	"cmp"
	"errors"
	"math"
	"time"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentruntime/metrics"
	"github.com/lobehub/lobehub/go/internal/observe"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

// claimed notes that this worker has the turn now.
func (t *turn) claimed() {
	reason := "handover"
	switch {
	case t.claim.Epoch == 1:
		reason = "start"
	case t.claim.Orphan:
		reason = "takeover"
	case t.claim.Woken:
		reason = "wake"
	}
	waited := time.Duration(0)
	if !t.claim.Queued.IsZero() {
		waited = time.Since(t.claim.Queued)
	}
	t.Metrics.Claimed(reason, waited)
	t.log.Info("a worker has the turn", "reason", reason, "waitMs", max(0, waited.Milliseconds()), "crashes", t.claim.Crashes)
}

// stopped counts a turn that ended or waits, after both stores know it. It
// logs the line agent.run of the previous engine.
func (t *turn) stopped(status, reason string, at int64) {
	stop := metrics.Stop{Status: status, Reason: reason, Trigger: t.plan.start.GetScope().GetTrigger(), Wall: -1, Steps: t.Steps, Cost: t.Progress.Cost}
	if t.End != nil {
		stop.Attribution, _ = t.End.Error.Get("attribution").(string)
	}
	wall := any(nil)
	if !t.row.StartedAt.IsZero() {
		stop.Wall = time.Duration(max(0, at-t.row.StartedAt.UnixMilli())) * time.Millisecond
		wall = stop.Wall.Milliseconds()
	}
	t.Metrics.Stopped(stop)
	if !observe.Sampled(t.id) {
		return
	}
	line := []any{
		"event", "agent.run", "status", status, "reason", reason, "trigger", stop.Trigger, "steps", t.Steps, "humanWaitMs", t.Waited,
		"cost", t.Progress.Cost, "model", t.model().ID, "provider", t.model().Provider,
		"llm", map[string]any{"calls": t.Progress.LLMCalls, "inputTokens": t.Progress.InputTokens, "outputTokens": t.Progress.OutputTokens},
		"tools", map[string]any{"calls": t.Progress.ToolCalls},
	}
	if wall != nil {
		line = append(line, "wallMs", wall)
	}
	line = append(line, engineNote(t.plan.start.GetScope())...)
	if t.End != nil && t.End.Error != nil {
		// Its message can quote what somebody wrote.
		kind, _ := t.End.Error.Get("type").(string)
		line = append(line, "errorType", cmp.Or(kind, t.End.Kind), "attribution", stop.Attribution)
	}
	t.log.Info("agent.run", append(line, observe.Rate()...)...)
}

// engineNote is why this engine has the turn, in the fields the previous engine
// logs it with.
func engineNote(scope *agentruntimev1.TurnScope) []any {
	note := scope.GetEngineNote()
	if note.GetBy() == "" {
		return nil
	}
	line := []any{"engineBy", note.GetBy()}
	if note.Share != nil {
		line = append(line, "engineShare", note.GetShare())
	}
	if note.Percent != nil {
		line = append(line, "enginePercent", note.GetPercent())
	}
	return line
}

// replyLine is a request for a reply in the line of its step.
type replyLine struct {
	Model    string `json:"model"`
	Provider string `json:"provider"`
	Attempts int    `json:"attempts"`
	First    int64  `json:"ttftMs,omitempty"`
	Took     int64  `json:"totalMs"`
	Finish   string `json:"finishReason,omitempty"`
}

// checksLine is how long a step waited to know what it may still read, in its
// line. Host is the part that the host took.
type checksLine struct {
	Count int   `json:"count"`
	Took  int64 `json:"ms"`
	Host  int64 `json:"hostMs"`
	// took and host are exact: most checks take a few milliseconds.
	took, host time.Duration
}

// observeStep counts a step where the previous engine did, and logs its line
// agent.step.
func (t *turn) observeStep(kind, status string, index int) {
	t.Metrics.Step()
	replies := t.replies
	checks := t.checks
	t.replies, t.checks = nil, checksLine{}
	if !observe.Sampled(t.id) {
		return
	}
	line := []any{"event", "agent.step", "exit", "executed", "stepIndex", max(index, 0), "stepType", kind, "status", status}
	if t.StepAt > 0 && status == "running" {
		line = append(line, "totalMs", max(0, t.millis()-t.StepAt))
	}
	if len(replies) > 0 {
		line = append(line, "llm", replies)
	}
	if checks.Count > 0 {
		checks.Took, checks.Host = checks.took.Milliseconds(), checks.host.Milliseconds()
		line = append(line, "sourceChecks", checks)
	}
	t.log.Info("agent.step", append(line, observe.Rate()...)...)
}

// inquiry follows a request for a reply over all its attempts, as the previous
// engine measured it. It does not depend on whether the turn is recorded.
type inquiry struct {
	*turn
	began  time.Time
	tries  int
	first  time.Duration
	finish string
}

func (t *turn) inquire() *inquiry { return &inquiry{turn: t, began: t.Now()} }

// tried follows an attempt. A call is none when the host left it, or when no
// client took it: it goes out again as it was.
func (a *inquiry) tried(c *modelruntime.Completion) {
	a.tries++
	if at := a.clock.first.Load(); at > 0 && a.first == 0 {
		// Never zero, which means that nothing came.
		a.first = max(time.UnixMilli(at).Sub(a.began), time.Millisecond)
	}
	if c != nil {
		a.finish = c.FinishReason
	}
}

// over reports the attempts so far, if there were any.
func (a *inquiry) over(err error) {
	if a.tries == 0 {
		return
	}
	defer func() { a.tries = 0 }()
	if errors.Is(err, errHandedOver) {
		// The next worker asks again. What came of this is not known yet.
		return
	}
	took := a.Now().Sub(a.began)
	model := a.model()
	a.Metrics.Replied(metrics.Reply{Provider: model.Provider, First: a.first, Took: took, Attempts: a.tries, Complete: err == nil})
	a.replies = append(a.replies, replyLine{
		Model: model.ID, Provider: model.Provider, Attempts: a.tries, First: int64(math.Round(float64(a.first) / float64(time.Millisecond))),
		Took: took.Milliseconds(), Finish: a.finish,
	})
}

func kindOf(event *agentruntimev1.TurnEvent) string {
	switch event.GetKind().(type) {
	case *agentruntimev1.TurnEvent_Finished:
		return "finished"
	case *agentruntimev1.TurnEvent_Parked:
		return "parked"
	case *agentruntimev1.TurnEvent_Resumed:
		return "resumed"
	case *agentruntimev1.TurnEvent_ApprovalRequested:
		return "approval_requested"
	case *agentruntimev1.TurnEvent_ToolCancelled:
		return "tool_cancelled"
	case *agentruntimev1.TurnEvent_StepCompleted:
		return "step_completed"
	}
	return "other"
}
