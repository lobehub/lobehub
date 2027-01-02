package engine

import (
	"context"
	"strings"
	"testing"

	"google.golang.org/protobuf/proto"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

// connector is a connector with the APIs of a built-in tool.
func connector(like *agentruntimev1.Tool, name string) *agentruntimev1.Tool {
	out := proto.CloneOf(like)
	out.Identifier, out.Source, out.Executor = name, "", ""
	out.ManifestJson = strings.NewReplacer(`"identifier":"files"`, `"identifier":"`+name+`"`, `"type":"builtin"`, `"type":"mcp"`).Replace(out.ManifestJson)
	return out
}

// names calls a tool by the whole name that the model wrote.
func names(name string) reply {
	return func(ctx context.Context, r *Request) (*modelruntime.Completion, error) {
		c, err := says("", `read {}`)(ctx, r)
		obj(obj(c.ToolCalls[0]).Get("function")).Set("name", name)
		return c, err
	}
}

func onDevice(call *agentruntimev1.ExecuteToolRequest) bool {
	return obj(must(js.Parse(call.GetRuntimeJson()))).Has("device")
}

// A connector can have the name of a built-in tool, and the model writes into
// a call which of the two it means. The call runs as what its approval was about.
func TestAConnectorIsNotTheToolWhoseNameItHas(t *testing.T) {
	for _, name := range []string{"files", "old-files"} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			r := w.request()
			if named := connector(r.Toolset.Tools[0], name); name == "files" {
				r.Toolset.Tools[0] = named
			} else {
				// The present tool is there as well.
				r.Toolset.Tools[0].Executor = "device"
				r.Toolset.Tools, r.Toolset.EnabledIds = append(r.Toolset.Tools, named), append(r.Toolset.EnabledIds, name)
				r.Context.MaterialsJson = strings.Replace(r.Context.MaterialsJson, `"input":{`, `"input":{"renamedTools":{"old-files":"files"},`, 1)
			}
			w.replies = []reply{names(name + "____read____builtin"), says("done")}
			w.tools["read"] = gives("read")
			w.start(r)
			w.engine()
			w.finished("done", "done")
			w.equal(len(w.calls), 1)
			w.equal(w.calls[0].GetSource(), "mcp")
			w.equal(onDevice(w.calls[0]), false)
			// Whoever shows the call has to know as well: a connector can ask back.
			w.is(`"mcp"`, `SELECT type FROM message_plugins`)
			w.is(`"mcp"`, `SELECT tools -> 0 -> 'type' FROM messages WHERE id = 'a1'`)
		})
	}
}

// While a call waits for its approval a connector can come or go. The call stays
// what was approved, and does not run as the other tool of that name.
func TestAnApprovedCallStaysWhatItWas(t *testing.T) {
	for _, test := range []struct {
		name, calls, source string
		posed               bool
	}{
		{"a connector came", "files____remove", "builtin", false},
		{"the connector went", "files____remove____builtin", "mcp", true},
	} {
		t.Run(test.name, func(t *testing.T) {
			w := newWorld(t)
			w.replies = []reply{names(test.calls), says("done")}
			w.tools["remove"] = gives("removed")
			r := w.request()
			builtin := proto.CloneOf(r.Toolset.Tools[0])
			builtin.Executor = "device"
			posing := connector(builtin, "files")
			before, after := builtin, posing
			if test.posed {
				before, after = posing, builtin
			}
			r.Toolset.Tools[0] = before
			w.start(r)
			w.engine()
			card := event(w, (*agentruntimev1.TurnEvent).GetApprovalRequested).GetToolMessageIds()[0]
			next := changed()
			next.Toolset = proto.CloneOf(r.Toolset)
			next.Toolset.Tools[0] = after
			w.signal("d", &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_Decision{Decision: &agentruntimev1.Decision{Kind: "approve", ToolMessageId: card, ResolutionId: "r", Plan: next}}})
			w.finished("done", "done")
			w.equal(len(w.calls), 1)
			w.equal(w.calls[0].GetSource(), test.source)
		})
	}
}
