package devicetool

import (
	"bufio"
	"compress/gzip"
	"context"
	"os"
	"slices"
	"testing"
	"time"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentruntime/store"
	"github.com/lobehub/lobehub/go/internal/devicegateway"
	"github.com/lobehub/lobehub/go/pkg/js"
)

// recordedAt is the clock of the recorder.
var recordedAt = float64(time.Date(2026, 3, 4, 5, 6, 7, 89e6, time.UTC).UnixMilli())

// canned is a gateway with one device that always gives the same reply.
type canned struct {
	online bool
	reply  *js.Object
	sent   *devicegateway.Request
	// help answers the call that asks for the names of the commands.
	help  *js.Object
	asked *devicegateway.Request
}

func (g *canned) Lookup(_ context.Context, target devicegateway.Target, _ ...string) (devicegateway.Info, error) {
	return devicegateway.Info{Target: target, Online: g.online, SessionEpoch: 1}, nil
}

func (g *canned) Dispatch(_ context.Context, request devicegateway.Request) (devicegateway.Result, error) {
	if g.sent != nil && string(request.Arguments) == `{"argv":["invoke","--help"]}` {
		g.asked = &request
		if g.help == nil {
			return devicegateway.Result{Status: "offline"}, nil
		}
		return devicegateway.Result{Status: "completed", Result: js.Stringify(g.help)}, nil
	}
	g.sent = &request
	return devicegateway.Result{Status: "completed", Result: js.Stringify(g.reply)}, nil
}

func (g *canned) Probe(context.Context, devicegateway.Request) (devicegateway.Result, error) {
	return devicegateway.Result{}, &devicegateway.Refusal{Kind: "probe", Reason: devicegateway.NeverSent}
}

func (g *canned) Cancel(ctx context.Context, request devicegateway.Request) (devicegateway.Result, error) {
	return g.Probe(ctx, request)
}

// access is what a run may use.
type access struct {
	owner                       Enrollment
	gone, managed, changed, off bool
	// err keeps the tools of a user unknown.
	err error
}

func (a access) Device(context.Context, *agentruntimev1.TurnScope, string) (store.Device, bool, error) {
	return store.Device{Owner: a.owner, Managed: a.managed}, !a.gone, nil
}

func (a access) Changed(context.Context, *agentruntimev1.TurnScope, string, string, *js.Object) (bool, error) {
	return a.changed, nil
}

func (a access) Disabled(context.Context, *agentruntimev1.TurnScope, string, string) (bool, error) {
	return a.off, a.err
}

// free is a call that nobody made before.
type free struct{}

func (free) Get(context.Context, string, string) (string, error) { return "", nil }

func (free) Swap(_ context.Context, _, _, _, to string) (string, error) { return to, nil }

// passed counts the calls that went to the host.
type passed int

func (p *passed) ExecuteTool(context.Context, *agentruntimev1.ExecuteToolRequest, func(*agentruntimev1.ExecuteToolEvent) error) error {
	*p++
	return nil
}

func scopeOf(from *js.Object) *agentruntimev1.TurnScope {
	scope := &agentruntimev1.TurnScope{UserId: "u1", AgentId: js.AsString(from.Get("agentId")), TopicId: js.AsString(from.Get("topicId"))}
	if workspace := js.AsString(from.Get("workspaceId")); workspace != "" {
		scope.WorkspaceId = &workspace
	}
	if visitor := js.AsObject(from.Get("visitor")); visitor != nil {
		// Like the host, which only says that the owner's own computers are open.
		scope.Visitor = &agentruntimev1.Visitor{UserId: "v1", ShareId: "s1", CanUseDevice: visitor.Get("canUseDevice") == true && !visitor.Has("visitorFence")}
	}
	return scope
}

func factsOf(in *js.Object) *facts {
	f := &facts{turn: "op1", scope: scopeOf(js.AsObject(in.Get("scope"))), device: js.AsObject(in.Get("device")), step: js.AsObject(in.Get("step"))}
	f.id, f.directory, f.api = js.AsString(f.device.Get("id")), js.AsString(f.device.Get("workingDirectory")), js.AsString(in.Get("api"))
	return f
}

// atRecorded moves the start of a background command to the recorder's clock.
func atRecorded(t *testing.T, state any) any {
	task := js.AsObject(js.AsObject(state).Get("backgroundTask"))
	if task == nil {
		return state
	}
	if at := js.ToNumber(task.Get("startedAt")); at < millis(time.Now().Add(-time.Minute)) || at > millis(time.Now()) {
		t.Errorf("a command started at %v", at)
	}
	return js.AsObject(state).With("backgroundTask", task.With("startedAt", recordedAt))
}

// runCall makes a recorded call and returns what the recorder wrote about it.
func runCall(t *testing.T, in *js.Object) any {
	scope, reply := scopeOf(js.AsObject(in.Get("scope"))), js.AsObject(in.Get("reply"))
	gateway := &canned{online: !js.Truthy(reply.Get("status")), reply: js.AsObject(reply.Get("body"))}
	if help := js.AsObject(in.Get("help")); !js.Truthy(help.Get("status")) {
		gateway.help = js.AsObject(help.Get("body"))
	}
	owner := Enrollment{UserID: "u1"}
	if js.AsObject(in.Get("device")).Get("scope") != "personal" {
		owner.WorkspaceID = scope.GetWorkspaceId()
	}
	facts, visitor := js.AsObject(in.Get("device")), js.AsObject(js.AsObject(in.Get("scope")).Get("visitor"))
	if fence := js.AsObject(visitor.Get("visitorFence")); fence != nil && visitor.Get("canUseDevice") == true {
		facts = facts.With("visitorFence", fence.With("agentId", visitor.Get("agentId"), "visitorUserId", visitor.Get("visitorUserId")))
	}
	// The recorder has no database for MCP servers, nor when the device is away.
	// Then it finds no device. Behind the fence it only looks in a workspace.
	unfenced := visitor != nil && !visitor.Has("visitorFence")
	lost := in.Get("shared") == false && (owner.WorkspaceID != "" || unfenced) || unfenced && in.Get("identifier") == "tools"
	host := new(passed)
	r := New(Config{
		Gateway: gateway, Access: access{owner: owner, gone: lost, managed: in.Get("managed") == true}, Host: host, Routes: free{}, MCPKey: []byte("key"),
	})
	runtime := js.Obj("device", facts.With("timeoutMs", 60_000.0, "binding", js.Obj(), "sandbox", js.Coalesce(js.AsObject(in.Get("device")).Get("sandbox"), nil), "resultMaxLength", 1e9), "step", in.Get("step"))
	source := "builtin"
	if in.Get("identifier") == "tools" {
		source = "mcp"
	}
	var last *agentruntimev1.ExecuteToolEvent
	err := r.ExecuteTool(t.Context(), &agentruntimev1.ExecuteToolRequest{
		TurnId: "op1", DispatchId: "d-1", Scope: scope, Identifier: js.AsString(in.Get("identifier")), ApiName: js.AsString(in.Get("api")), Source: source,
		ArgumentsJson: js.AsString(in.Get("arguments")), ManifestJson: string(js.Stringify(js.Obj("type", "builtin").Assign(js.AsObject(in.Get("manifest"))))), RuntimeJson: string(js.Stringify(runtime)),
		DeadlineMs: time.Now().Add(time.Minute).UnixMilli(),
	}, func(event *agentruntimev1.ExecuteToolEvent) error { last = event; return nil })
	if err != nil {
		t.Error(err)
	}
	browses := store.CurrentTool(js.AsString(in.Get("identifier"))) == browser && !js.Truthy(js.AsObject(in.Get("device")).Get("id"))
	if known := builtins[js.AsString(in.Get("identifier"))]; *host > 0 && (browses || js.Truthy(reply.Get("status")) || !slices.Contains(known, js.AsString(in.Get("api")))) {
		// The host does it with the code of the recorder.
		return nil
	}
	out := js.Obj()
	if parked := last.GetDeferred(); parked != nil {
		request, _ := js.Parse(parked.GetRequestJson())
		out.Set("parked", atRecorded(t, js.AsObject(request).Get("state")))
	} else {
		result := js.Obj("content", last.GetResult().GetContent())
		for key, text := range map[string]string{"error": last.GetResult().GetErrorJson(), "state": last.GetResult().GetStateJson()} {
			if text != "" {
				value, _ := js.Parse(text)
				result.Set(key, atRecorded(t, value))
			}
		}
		out.Set("result", js.Obj("content", result.Get("content"), "error", result.Get("error"), "state", result.Get("state"), "success", last.GetResult().GetSuccess()))
	}
	if gateway.asked != nil {
		if gateway.asked.DispatchID == gateway.sent.DispatchID {
			t.Error("two calls have one name")
		}
		out.Set("asked", js.Obj("apiName", gateway.asked.ToolName, "identifier", gateway.asked.Identifier))
	}
	if gateway.sent != nil {
		arguments, _ := js.Parse(string(gateway.sent.Arguments))
		out.Set("sent", js.Obj("apiName", gateway.sent.ToolName, "arguments", arguments, "identifier", gateway.sent.Identifier))
	}
	return out
}

// compared puts what Go and TypeScript do differently on purpose side by side.
func compared(t *testing.T, in, want *js.Object) (got, wanted any) {
	out := js.AsObject(runCall(t, in))
	if out == nil {
		return nil, nil
	}
	result, sent := js.AsObject(want.Get("result")), js.AsObject(want.Get("sent"))
	if in.Get("identifier") == "tools" && sent != nil {
		// The device fetches the MCP server and the arguments with a ticket.
		if call := js.AsObject(out.Get("sent")); call.Get("identifier") != deviceMCP || call.Get("apiName") != "execute" || js.AsObject(call.Get("arguments")).Has("x") {
			t.Errorf("an MCP call was sent as %s", js.Stringify(call))
		}
		out.Set("sent", sent)
	}
	if js.Truthy(js.AsObject(in.Get("reply")).Get("status")) {
		// The gateway of the recorder gets the call and refuses it.
		sent = nil
		want = want.Without("sent")
	}
	if card := js.AsObject(out.Get("parked")); card != nil {
		// The recorder stops before the engine decides to wait.
		state := js.AsObject(result.Get("state"))
		if id := watchedShell(state); id == "" || js.AsObject(card.Get("asyncShell")).Get("commandId") != id {
			t.Errorf("parked %s for %s", js.Stringify(card), js.Stringify(state))
		}
		return js.Obj("sent", out.Get("sent"), "task", card.Get("backgroundTask")), js.Obj("sent", sent, "task", state.Get("backgroundTask"))
	}
	if sent != nil && in.Get("api") == "runCommand" && in.Get("identifier") == localSystem && watchedShell(js.AsObject(result.Get("state"))) != "" {
		t.Errorf("did not wait for %s", js.Stringify(result))
	}
	return out, want
}

// TestParity compares with calls that scripts/record-device.mts made with the
// TypeScript engine. AGENT_RUNTIME_DEVICE_CALLS names a bigger file.
func TestParity(t *testing.T) {
	name := os.Getenv("AGENT_RUNTIME_DEVICE_CALLS")
	if name == "" {
		name = "testdata/calls.jsonl.gz"
	}
	file, err := os.Open(name)
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	text, err := gzip.NewReader(file)
	if err != nil {
		t.Fatal(err)
	}
	orNull := func(o *js.Object) any {
		if o == nil {
			return nil
		}
		return o
	}
	answers := map[string]func(in *js.Object) any{
		"search": func(in *js.Object) any {
			directory := js.AsString(in.Get("directory"))
			if found := findSearch(js.AsString(in.Get("command")), directory); found != nil {
				return found.refuse(directory)
			}
			return nil
		},
		"targets": func(in *js.Object) any {
			out := []any{}
			for _, one := range targetsOf(js.AsString(in.Get("command"))) {
				kind := "file"
				if one.directory {
					kind = "dir"
				}
				out = append(out, js.Obj("kind", kind, "path", one.path))
			}
			return out
		},
		"scan": func(in *js.Object) any {
			f := factsOf(in)
			if known := f.knownFiles(); known.isNew(f.api, js.AsObject(in.Get("args")), f.directory) {
				return values(known.directories)
			}
			return nil
		},
		"arguments": func(in *js.Object) any { return orNull(badArguments(js.AsString(in.Get("text")))) },
		"refusal": func(in *js.Object) any {
			return gatewayFailure(int(js.ToNumber(in.Get("status"))), js.AsString(in.Get("body")))
		},
		"shell": func(in *js.Object) any {
			f, state := factsOf(in), js.AsObject(in.Get("state"))
			id := watchedShell(state)
			if id == "" {
				return nil
			}
			before, _ := in.Get("waited").(float64)
			card := f.waiting(id, state, before, recordedAt)
			ended := endShell(card, js.AsObject(in.Get("ended")), recordedAt+js.ToNumber(in.Get("later")))
			return js.Obj("card", card, "ended", js.Obj("content", ended.Get("content"), "error", ended.Get("error"), "executionTime", ended.Get("executionTime"), "state", ended.Get("state"), "success", ended.Get("success")))
		},
	}
	scanner := bufio.NewScanner(text)
	scanner.Buffer(nil, 1<<26)
	counts, failures := map[string]int{}, map[string]int{}
	for scanner.Scan() {
		parsed, err := js.Parse(scanner.Text())
		if err != nil {
			t.Fatal(err)
		}
		vector := js.AsObject(parsed)
		kind, in, want := js.AsString(vector.Get("kind")), js.AsObject(vector.Get("input")), vector.Get("output")
		var got any
		if kind == "refusal" && in.Get("status") == 503.0 {
			continue // Go has the host look for a device that is away.
		}
		if kind == "call" {
			got, want = compared(t, in, js.AsObject(want))
		} else {
			got = answers[kind](in)
		}
		counts[kind]++
		if a, b := string(js.Stringify(got)), string(js.Stringify(want)); a != b {
			if failures[kind]++; failures[kind] <= 4 {
				t.Errorf("%s %s\n got %s\nwant %s", kind, js.Stringify(in), a, b)
			}
		}
	}
	if err := scanner.Err(); err != nil {
		t.Fatal(err)
	}
	for _, kind := range []string{"call", "search", "targets", "scan", "arguments", "refusal", "shell"} {
		if counts[kind] == 0 {
			t.Errorf("no %s cases", kind)
		}
	}
	t.Log(counts, "failures", failures)
}
