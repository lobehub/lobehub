package engine

import (
	"context"
	"strings"
	"testing"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

// A tool that was activated is a tool the run has, whether an earlier turn or
// this one did it: nobody is asked again, and a device is told of it.
func TestAnActivatedToolNeedsNoSecondApproval(t *testing.T) {
	for _, earlier := range []bool{true, false} {
		t.Run(map[bool]string{true: "by an earlier turn", false: "by this turn"}[earlier], func(t *testing.T) {
			w := newWorld(t)
			r := w.request()
			r.Toolset.Device = &agentruntimev1.Device{Id: "laptop", WorkingDirectory: "/work"}
			r.Toolset.Tools[0].Executor = "device"
			for id, api := range map[string]string{
				"lobe-activator": `{"name":"activateTools","description":"Activates","humanIntervention":{"dynamic":{"default":"never","policy":"required","type":"activateToolsAudit"}},"parameters":{"type":"object","properties":{}}}`,
				"more":           `{"name":"look","description":"Looks","parameters":{"type":"object","properties":{}}}`,
			} {
				r.Toolset.Tools = append(r.Toolset.Tools, &agentruntimev1.Tool{
					Identifier: id, Source: "builtin", Executor: "server", ManifestJson: `{"identifier":"` + id + `","meta":{},"type":"builtin","api":[` + api + `]}`,
				})
			}
			r.Toolset.EnabledIds = append(r.Toolset.EnabledIds, "lobe-activator")
			if earlier {
				r.Context.MaterialsJson = strings.Replace(r.Context.MaterialsJson, `{"input"`, `{"activatedStepTools":[{"activatedAtStep":0,"id":"more","source":"discovery"}],"input"`, 1)
			}
			activate := func(id string) reply {
				return func(context.Context, *Request) (*modelruntime.Completion, error) {
					return &modelruntime.Completion{FinishReason: "tool_calls", ToolCalls: []object{js.Obj(
						"function", js.Obj("arguments", `{"identifiers":["more"]}`, "name", "lobe-activator____activateTools____builtin"), "id", id, "type", "function",
					)}}, nil
				}
			}
			w.tools["activateTools"] = func(_ context.Context, _ *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
				return receive(&agentruntimev1.ExecuteToolEvent{Kind: &agentruntimev1.ExecuteToolEvent_Result{Result: &agentruntimev1.ToolResult{
					Content: "activated", Success: true, StateJson: `{"activatedTools":[{"identifier":"more"}]}`,
				}}})
			}
			w.tools["read"] = gives("x")
			w.replies = []reply{activate("again"), says("", `read {}`), says("done")}
			if !earlier {
				w.replies = append([]reply{activate("first")}, w.replies...)
			}
			w.start(r)
			w.engine()
			if !earlier {
				asked := event(w, (*agentruntimev1.TurnEvent).GetApprovalRequested)
				w.signal("s1", &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_Decision{Decision: &agentruntimev1.Decision{
					Kind: "approve", ToolMessageId: asked.GetToolMessageIds()[0], ResolutionId: "r1",
				}}})
			}
			w.finished("done", "done")
			last := w.calls[len(w.calls)-1]
			w.equal(last.GetApiName(), "read")
			device := obj(must(js.Parse(last.GetRuntimeJson())).(object).Get("device"))
			w.equal(string(js.Stringify(device.Get("enabledToolIds"))), `["files","lobe-activator","more"]`)
		})
	}
}
