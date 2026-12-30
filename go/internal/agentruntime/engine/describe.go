package engine

import (
	"context"
	"math"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentruntime/state"
	"github.com/lobehub/lobehub/go/pkg/agentruntime"
	"github.com/lobehub/lobehub/go/pkg/js"
)

// StatePart is the saved part that Describe reads.
const StatePart = statePart

// Describe tells from the saved state what a turn does that runs nowhere, as
// far as a browser needs it, and which calls are open.
func Describe(saved string) (view *js.Object, open []*agentruntimev1.OpenDispatch, err error) {
	s := &turnState{}
	if saved != "" {
		if err = unmarshal([]byte(saved), s); err != nil {
			return nil, nil, err
		}
	}
	status, answer := "running", s.Answer
	if s.Waiting != nil {
		status = "waiting"
	}
	if s.Round != nil && answer == "" {
		answer = s.Round.Answer
	}
	open, shown := s.openCalls()
	calls := make([]any, len(shown))
	for i, call := range shown {
		calls[i] = call
	}
	return js.Obj("status", status, "messageId", answer, "stepIndex", float64(max(s.Steps-1, 0)), "openCalls", calls), open, nil
}

// openCalls are the calls without a result, and as a browser is shown them
// those that it may run or answer.
func (s *turnState) openCalls() (all []*agentruntimev1.OpenDispatch, shown []*js.Object) {
	if s.Round == nil {
		return nil, nil
	}
	for _, step := range s.Round.Steps {
		for i, r := range step.Runs {
			if r.Status != sent && r.Status != waits {
				continue
			}
			one := &agentruntimev1.OpenDispatch{DispatchId: r.Action, Executor: "server", State: "running", ToolMessageId: r.Row}
			if r.Reason != "" {
				one.Executor = r.Reason
			}
			all = append(all, one)
			call := js.Obj("dispatchId", r.Action, "toolMessageId", r.Row)
			switch r.Reason {
			case "client":
				call.Set("call", step.Calls[i]).Set("deadline", float64(r.Deadline)).Set("kind", "tool_execute")
			case "input":
				call.Set("toolCallId", obj(step.Calls[i]).Get("id")).Set("kind", "tool_input_required")
			default:
				continue
			}
			shown = append(shown, call)
		}
	}
	return all, shown
}

// trial takes the size of a request that is not going to be sent.
type trial struct {
	accounting object
	// output is how much the reply may hold, if that is set.
	output   any
	compress bool
	// system and tools split those sections by where they come from.
	system, tools, history []agentruntime.Part
}

// Estimate builds the next request of a conversation and measures it. It
// changes nothing.
func (e *Engine) Estimate(ctx context.Context, start *agentruntimev1.StartRequest) (*agentruntimev1.ContextEstimate, error) {
	quiet := *e
	quiet.Viewer = nil
	t := &turn{Engine: &quiet, id: "estimate", claim: &state.Claim{}, log: e.Log, trial: &trial{}}
	t.freshChange()
	t.plan = &plan{start: start}
	if err := t.replan(ctx); err != nil {
		return nil, err
	}
	t.activate()
	t.Step = 1
	if _, _, err := t.build(ctx, list(t.plan.input().Get("messages")), false); err != nil {
		return nil, err
	}
	card, err := parseObject(t.plan.route.GetCardJson(), "model card")
	if err != nil {
		return nil, err
	}
	tokens := func(value any) uint64 { n, _ := value.(float64); return uint64(max(0, math.Ceil(n))) }
	scope, model, size := start.GetScope(), t.model(), t.trial.accounting
	out := &agentruntimev1.ContextEstimate{
		HistoryRev: scope.GetHistoryRev(), Generation: scope.GetGeneration(), Model: model.ID, Provider: model.Provider,
		Window: tokens(card.Get("contextWindowTokens")), Input: tokens(size.Get("total")), Estimator: str(size.Get("estimator")), Compression: "none",
	}
	out.Reserved = tokens(t.trial.output)
	out.Budget = out.Window - min(out.Reserved, out.Window)
	if t.trial.compress {
		out.Compression = "may_compress"
	}
	section := func(id, label string, value any, parts ...agentruntime.Part) {
		s := &agentruntimev1.ContextSection{Id: id, Label: label, Tokens: tokens(value), Estimated: true}
		s.Children = contextParts(parts, tokens)
		out.Sections = append(out.Sections, s)
	}
	by := obj(size.Get("bySource"))
	section("system", "Instructions", size.Get("system"), t.trial.system...)
	section("tools", "Tool definitions", by.Get("toolDefinition"), t.trial.tools...)
	section("history", "Messages", by.Get("content"), t.trial.history...)
	section("files", "Attached text", by.Get("fileContext"))
	section("calls", "Tool requests", by.Get("toolCalls"))
	section("references", "Tool call references", by.Get("toolCallId"))
	section("reasoning", "Reasoning", by.Get("reasoning"))
	section("signatures", "Provider metadata", by.Get("thoughtSignature"))
	for _, count := range obj(size.Get("media")).All() {
		out.Media += tokens(count)
	}
	if out.Media > 0 {
		out.Unknown = append(out.Unknown, "media_tokens")
	}
	if out.Window == 0 {
		out.Unknown = append(out.Unknown, "window")
	}
	return out, nil
}

// contextParts are the parts of a section as the estimate reports them.
func contextParts(parts []agentruntime.Part, tokens func(any) uint64) []*agentruntimev1.ContextSection {
	var out []*agentruntimev1.ContextSection
	for _, part := range parts {
		if n := tokens(part.Tokens); n > 0 {
			out = append(out, &agentruntimev1.ContextSection{Id: part.ID, Label: part.ID, Tokens: n, Estimated: true,
				Children: contextParts(part.Children, tokens)})
		}
	}
	return out
}
