package engine

import (
	"errors"
	"fmt"
	"strings"
	"testing"

	"connectrpc.com/connect"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/pkg/js"
)

// steps are the reports about the steps so far, with the fields that a test
// cares about.
func (w *world) steps(fields ...string) (out []string) {
	w.t.Helper()
	w.mu.Lock()
	defer w.mu.Unlock()
	seen := map[string]bool{}
	for _, e := range w.events {
		step := e.GetStepCompleted()
		if step == nil || seen[e.GetEventId()] {
			continue
		}
		seen[e.GetEventId()] = true
		value, err := js.Parse(step.GetPresentationJson())
		w.ok(err)
		line := fmt.Sprintf("%d %s %v", step.GetStepIndex(), step.GetStatus(), step.GetShouldContinue())
		for _, field := range fields {
			line += " " + string(js.Stringify(obj(value).Get(field)))
		}
		out = append(out, line)
	}
	return out
}

func TestStepsAreReportedWhenAsked(t *testing.T) {
	long := strings.Repeat("é", 1801)
	w := newWorld(t)
	w.replies = []reply{says(long, `read {"path":"a"}`, `read {"path":"b"}`), says("done")}
	w.tools["read"] = gives("text")
	r := w.request()
	r.StepEvents = true
	w.start(r)
	w.engine()
	w.finished("done", "done")
	w.equal(strings.Join(w.steps("stepType", "thinking", "totalSteps", "toolCalls", "totalToolCalls", "totalCost", "stepCost", "totalTokens", "model"), "\n"), strings.Join([]string{
		`0 running true "call_llm" true 1 0 2 0.25 0.25 15 "m"`,
		`1 running true "call_tool" false 1 2 2 0.25  15 "m"`,
		`2 running true "call_llm" true 2 2 2 0.5 0.25 30 "m"`,
		`3 done false "call_llm" true 2 2 2 0.5  30 "m"`,
	}, "\n"))
	calls := `[{"apiName":"read","arguments":"{\"path\":\"a\"}","id":"call_read_0","identifier":"files"},{"apiName":"read","arguments":"{\"path\":\"b\"}","id":"call_read_1","identifier":"files"}]`
	kept := `"` + long[:len(long)-len("é")] + `..."`
	w.equal(strings.Join(w.steps("content", "toolsCalling", "lastLLMContent", "lastToolsCalling"), "\n"), strings.Join([]string{
		`0 running true "` + long + `" ` + calls + `  `,
		`1 running true   ` + kept + ` ` + calls,
		`2 running true "done"  ` + kept + ` ` + calls,
		`3 done false   "done" ` + calls,
	}, "\n"))
	results := w.steps("toolsResult")[1]
	w.equal(strings.Count(results, `"apiName":"read"`), 2)
	w.equal(strings.Count(results, `\"content\":\"text\"`), 2)
	w.equal(strings.Count(results, `"isSuccess":true`), 2)
}

func TestStepsAreNotReportedOtherwise(t *testing.T) {
	w := newWorld(t)
	w.replies = []reply{says("done")}
	w.start(w.request())
	w.engine()
	w.finished("done", "done")
	w.equal(len(w.steps()), 0)
}

// The report about a step that waits says so, and an answer begins a new run.
func TestStepsAroundAnApproval(t *testing.T) {
	for kind, want := range map[string][]string{
		"approve":         {`0 running true "call_tool" 0`, `1 running true "call_llm" 0`, `2 done false "call_llm" 0`},
		"reject_continue": {`0 running true "call_llm" 0`, `1 done false "call_llm" 0`},
		"reject":          nil,
	} {
		t.Run(kind, func(t *testing.T) {
			w := newWorld(t)
			w.replies = []reply{says("may I?", `remove {}`), says("done")}
			w.tools["remove"] = gives("removed")
			r := w.request()
			r.StepEvents = true
			w.start(r)
			w.engine()
			asked := event(w, (*agentruntimev1.TurnEvent).GetApprovalRequested)
			w.signal("s1", &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_Decision{Decision: &agentruntimev1.Decision{Kind: kind, ToolMessageId: asked.GetToolMessageIds()[0], ResolutionId: "r1"}}})
			event(w, (*agentruntimev1.TurnEvent).GetFinished)
			before := []string{`0 running true "call_llm" 1`, `2 waiting_for_human false "call_llm" 1`}
			w.equal(strings.Join(w.steps("stepType", "totalToolCalls"), "\n"), strings.Join(append(before, want...), "\n"))
		})
	}
}

// A run does not wait until its hooks heard about a step.
func TestAStepNobodyHearsAbout(t *testing.T) {
	w := newWorld(t)
	w.replies = []reply{says("done")}
	w.refuses = func(e *agentruntimev1.TurnEvent) error {
		if e.GetStepCompleted() != nil {
			return connect.NewError(connect.CodeUnavailable, errors.New("away"))
		}
		return nil
	}
	r := w.request()
	r.StepEvents = true
	w.start(r)
	w.engine()
	w.finished("done", "done")
}
