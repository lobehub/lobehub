package engine

import (
	"cmp"
	"fmt"
	"slices"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/pkg/agentruntime"
	"github.com/lobehub/lobehub/go/pkg/js"
)

// tracking is what the reports about steps repeat from the steps before.
type tracking struct {
	// Reported numbers the reports.
	Reported int      `json:"reported"`
	Content  string   `json:"content,omitempty"`
	Calls    js.Array `json:"calls,omitempty"`
	Total    int      `json:"total,omitempty"`
}

// mostTracked is how many UTF-16 units of a reply later reports repeat.
const mostTracked = 1800

// reportStep tells the hooks of the run about a step, as the previous engine
// did after each of its steps. Shown is what the step produced. Nobody gets it
// unless the start asked.
func (t *turn) reportStep(kind, status string, goesOn bool, index int, shown object) {
	t.observeStep(kind, status, index)
	if !t.plan.start.GetStepEvents() {
		return
	}
	now := t.millis()
	calls := list(shown.Get("toolsCalling"))
	p := js.Obj(
		"stepType", kind, "thinking", kind == modelStep, "executionTimeMs", float64(max(0, now-cmp.Or(t.StepAt, now))),
		"lastLLMContent", ifText(t.Track.Content), "totalToolCalls", float64(t.Track.Total+len(calls)), "model", t.model().ID,
		"totalCost", t.Progress.Cost, "totalInputTokens", float64(t.Progress.InputTokens), "totalOutputTokens", float64(t.Progress.OutputTokens),
		"totalTokens", float64(t.Progress.TotalTokens), "totalSteps", float64(t.Progress.LLMCalls), "toolCalls", float64(t.Progress.ToolCalls),
	).Assign(shown)
	if t.Track.Calls != nil {
		p.Set("lastToolsCalling", []any(t.Track.Calls))
	}
	if !t.row.StartedAt.IsZero() {
		p.Set("elapsedMs", float64(max(0, now-t.row.StartedAt.UnixMilli())))
	}
	t.announce(fmt.Sprintf("step:%d", t.Track.Reported), &agentruntimev1.TurnEvent{Kind: &agentruntimev1.TurnEvent_StepCompleted{StepCompleted: &agentruntimev1.StepCompleted{
		StepIndex: uint32(max(index, 0)), ShouldContinue: goesOn, Status: status, PresentationJson: string(js.Stringify(p)),
	}}})
	t.Track.Reported++
	if text, ok := shown.Get("content").(string); ok {
		t.Track.Content = shortened(text)
	}
	if calls != nil {
		t.Track.Calls, t.Track.Total = calls, t.Track.Total+len(calls)
	}
}

const (
	modelStep = "call_llm"
	toolStep  = "call_tool"
)

func ifText(text string) any {
	if text == "" {
		return js.Undefined
	}
	return text
}

func shortened(text string) string {
	if js.Units(text) <= mostTracked {
		return text
	}
	return js.Head(text, mostTracked) + "..."
}

// reportReply reports a step that asked the model.
func (t *turn) reportReply(out *agentruntime.Output) {
	shown := js.Obj("content", ifText(out.Content), "reasoning", ifText(out.Thinking))
	if usage := out.Usage; usage != nil {
		shown.Assign(js.Obj("stepCost", usage.Get("cost"), "stepInputTokens", usage.Get("totalInputTokens"),
			"stepOutputTokens", usage.Get("totalOutputTokens"), "stepTotalTokens", usage.Get("totalTokens")))
	}
	if len(out.Calls) > 0 {
		calls := js.Array{}
		for _, one := range out.Calls {
			call := obj(one)
			calls = append(calls, js.Obj("apiName", call.Get("apiName"), "arguments", call.Get("arguments")).
				Assign(ifSet("id", call.Get("id"))).Assign(js.Obj("identifier", call.Get("identifier"))))
		}
		shown.Set("toolsCalling", []any(calls))
	}
	t.reportStep(modelStep, "running", true, t.Step-1, shown)
}

// reportCalls reports the calls the round ended with. Those that somebody
// outside finished later were never a step.
func (t *turn) reportCalls() {
	r := t.Round
	for _, s := range slices.Backward(r.Steps) {
		switch {
		case s.Kind == agentruntime.StepAsk, r.Resumed:
			return
		case s.Kind == agentruntime.StepReject:
			// The previous engine did not say which calls these were.
			results := []any{}
			for _, call := range s.Calls {
				result, _ := agentruntime.RefusedResult(agentruntime.Step{Reason: s.Reason, Text: s.Text, TextByCall: s.TextByCall}, obj(call))
				results = append(results, js.Obj("apiName", "unknown", "identifier", "unknown", "isSuccess", true, "output", string(js.Stringify(result))))
			}
			t.reportStep(toolStep, "running", true, t.Step-1, js.Obj("toolsResult", results))
			return
		case s.Runs != nil:
			results := make([]any, len(s.Runs))
			for i, one := range s.Runs {
				call, row := obj(s.Calls[i]), t.rowOf(one.Row)
				output := js.Obj("content", row.Get("content"), "error", row.Get("pluginError"), "executionTime", one.Millis, "state", row.Get("pluginState"), "success", one.Success)
				results[one.Order] = js.Obj("apiName", call.Get("apiName"), "executionTimeMs", one.Millis, "identifier", call.Get("identifier"),
					"isSuccess", one.Success, "output", string(js.Stringify(output)))
			}
			t.reportStep(toolStep, "running", true, t.Step-1, js.Obj("toolsResult", results))
			return
		}
	}
}

// reportEnd reports the step that ended the run or made it wait.
func (t *turn) reportEnd(status string) {
	t.reportStep(modelStep, status, false, t.Step, js.Obj())
}
