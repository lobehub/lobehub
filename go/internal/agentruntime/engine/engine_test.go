package engine

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/proto"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentruntime/state"
	"github.com/lobehub/lobehub/go/pkg/agentruntime"
	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

func TestAnswer(t *testing.T) {
	w := newWorld(t)
	w.replies = []reply{says("hello")}
	w.start(w.request())
	w.engine()
	f := w.finished("done", "done")
	w.equal(f.GetFinalMessageId(), "a1")
	w.is(`{"c":"hello","m":"m"}`, `SELECT jsonb_build_object('c', content, 'm', model) FROM messages WHERE id = 'a1'`)
	w.is(`{"llm":1,"cost":0.25,"steps":1}`, `SELECT jsonb_build_object('llm', llm_calls, 'cost', total_cost, 'steps', step_count) FROM agent_operations WHERE id = 'op'`)
	w.is(`"a1"`, `SELECT metadata #> '{turnBranch,tailMessageId}' FROM topics WHERE id = 'tpc'`)
	w.equal(w.sent(0), "system: Be brief.\nuser: hi")
}

func TestToolsRunAndTheModelReadsTheirResults(t *testing.T) {
	w := newWorld(t)
	w.replies = []reply{says("", `read {"path":"a"}`, `read {"path":"b"}`), says("done")}
	w.tools["read"] = func(ctx context.Context, r *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
		return gives("content of "+r.GetArgumentsJson())(ctx, r, receive)
	}
	w.start(w.request())
	w.engine()
	w.finished("done", "done")
	w.equal(w.sent(1), "system: Be brief.\nuser: hi\nassistant:  +2\ntool: content of {\"path\":\"a\"}\ntool: content of {\"path\":\"b\"}")
	w.is(`[{"r":"user","p":null},{"r":"assistant","p":null},{"r":"tool","p":"a1"},{"r":"tool","p":"a1"},{"r":"assistant","p":"a1"}]`,
		`SELECT jsonb_agg(jsonb_build_object('r', role, 'p', parent_id) ORDER BY created_at, id <> 'q') FROM messages`)
	w.is(`{"llm":2,"tools":2,"steps":3}`, `SELECT jsonb_build_object('llm', llm_calls, 'tools', tool_calls, 'steps', step_count) FROM agent_operations WHERE id = 'op'`)
}

func TestApproval(t *testing.T) {
	for _, kind := range []string{"approve", "reject", "reject_continue", "answer", "skip"} {
		t.Run(kind, func(t *testing.T) {
			w := newWorld(t)
			w.replies = []reply{says("may I?", `remove {"path":"a"}`), says("done")}
			w.tools["remove"] = gives("removed")
			w.start(w.request())
			w.engine()
			asked := event(w, (*agentruntimev1.TurnEvent).GetApprovalRequested)
			w.equal(asked.GetAssistantMessageId(), "a1")
			card := asked.GetToolMessageIds()[0]
			w.is(`"waiting_for_human"`, `SELECT status FROM agent_operations WHERE id = 'op'`)
			w.is(`"pending"`, `SELECT intervention -> 'status' FROM message_plugins WHERE id = $1`, card)
			w.is(`2`, `SELECT to_jsonb(step_count) FROM agent_operations WHERE id = 'op'`)
			w.signal("s1", &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_Decision{Decision: &agentruntimev1.Decision{
				Kind: kind, ToolMessageId: card, ResolutionId: "r1", Reason: "because", Answer: &agentruntimev1.ToolAnswer{Content: "blue", StateJson: `{"askUserAnswers":{"c":"blue"}}`},
			}}})
			status := "done"
			if kind == "reject" {
				status = "interrupted"
			}
			w.finished(status, status)
			want := map[string]string{
				"approve":         `{"c":"removed","s":"approved"}`,
				"reject":          `{"c":"User reject this tool calling with reason: because","s":"rejected"}`,
				"reject_continue": `{"c":"User reject this tool calling with reason: because","s":"rejected"}`,
				"answer":          `{"c":"blue","s":"approved"}`,
				"skip":            `{"c":"blue","s":"rejected"}`,
			}[kind]
			w.is(want, `SELECT jsonb_build_object('c', m.content, 's', p.intervention -> 'status') FROM messages m JOIN message_plugins p USING (id) WHERE m.id = $1`, card)
			w.equal(len(w.calls), map[bool]int{true: 1}[kind == "approve"])
			if kind == "reject" {
				w.equal(len(w.requests), 1)
			} else {
				w.equal(strings.Contains(w.sent(1), "tool: "), true)
			}
		})
	}
}

// An empty state is stored, and none leaves the row alone.
func TestTheStateOfAnAnswer(t *testing.T) {
	for state, want := range map[string]string{"": "null", "{}": "{}"} {
		t.Run(want, func(t *testing.T) {
			w := newWorld(t)
			w.replies = []reply{says("may I?", `remove {}`), says("done")}
			w.start(w.request())
			w.engine()
			card := event(w, (*agentruntimev1.TurnEvent).GetApprovalRequested).GetToolMessageIds()[0]
			w.signal("s1", &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_Decision{Decision: &agentruntimev1.Decision{
				Kind: "skip", ToolMessageId: card, ResolutionId: "r1", Answer: &agentruntimev1.ToolAnswer{Content: "no", StateJson: state},
			}}})
			w.finished("done", "done")
			w.is(want, `SELECT state FROM message_plugins WHERE id = $1`, card)
		})
	}
}

func TestSteerJoinsBetweenSteps(t *testing.T) {
	w := newWorld(t)
	w.replies = []reply{says("", `read {}`), says("done")}
	w.tools["read"] = func(ctx context.Context, r *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
		for _, text := range []string{"one", "two"} {
			w.signal(text, &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_Steer{Steer: &agentruntimev1.Steer{Id: text, Text: text, SentAtMs: 1767323045000, TimeZone: "Asia/Shanghai"}}})
		}
		return gives("x")(ctx, r, receive)
	}
	w.start(w.request())
	w.engine()
	w.finished("done", "done")
	w.equal(w.sent(1), "system: Be brief.\nuser: hi\nassistant:  +1\ntool: x\nuser: one\n\ntwo")
	w.is(`{"c":"one\n\ntwo","o":"op","s":true,"t":{"time":"2026-01-02T11:04:05+08:00","timezone":"Asia/Shanghai"}}`,
		`SELECT jsonb_build_object('c', content, 'o', metadata -> 'steerOperationId', 's', metadata -> 'steer', 't', metadata -> 'sentAt') FROM messages WHERE role = 'user' AND id <> 'q'`)
	// It follows the answer that made the calls, never the result of one.
	w.is(`true`, `SELECT to_jsonb(p.role = 'assistant' AND p.tools IS NOT NULL) FROM messages m JOIN messages p ON p.id = m.parent_id WHERE m.role = 'user' AND m.id <> 'q'`)
}

// The host looks for the ID of each message it handed over, to learn that it is
// stored.
func TestSteersThatBecomeOneAreAllAcknowledged(t *testing.T) {
	w := newWorld(t)
	w.replies = []reply{says("", `read {}`), says("done")}
	w.tools["read"] = func(ctx context.Context, r *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
		for _, id := range []string{"one", "two"} {
			w.signal(id, &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_Steer{Steer: &agentruntimev1.Steer{
				Id: id, Text: id, SentAtMs: 1767323045000, MetadataJson: `{"turnLink":{"queuedEntryIds":["` + id + `"]}}`,
			}}})
		}
		return gives("x")(ctx, r, receive)
	}
	w.start(w.request())
	w.engine()
	w.finished("done", "done")
	w.is(`["one","two"]`, `SELECT metadata #> '{turnLink,queuedEntryIds}' FROM messages WHERE role = 'user' AND id <> 'q'`)
}

// A message keeps the outside service it came from: what a person wrote, or
// another webhook sent, never becomes one with it.
func TestSteersOfOutsideServicesStayApart(t *testing.T) {
	w := newWorld(t)
	w.replies = []reply{says("", `read {}`), says("", `read {"n":1}`), says("", `read {"n":2}`), says("", `read {"n":3}`), says("done")}
	var once sync.Once
	w.tools["read"] = func(ctx context.Context, r *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
		once.Do(func() {
			for i, from := range []string{"", "a", "a", "b", ""} {
				id, metadata := strconv.Itoa(i), "{}"
				if from != "" {
					metadata = `{"externalOrigin":{"kind":"call","label":"Hook","provider":"webhook","resourceId":"` + from + `"}}`
				}
				w.signal(id, &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_Steer{Steer: &agentruntimev1.Steer{
					Id: id, Text: id, SentAtMs: 1767323045000 + int64(i), MetadataJson: metadata,
				}}})
			}
		})
		return gives("x")(ctx, r, receive)
	}
	w.start(w.request())
	w.engine()
	w.finished("done", "done")
	w.is(`[["0",null],["1\n\n2","a"],["3","b"],["4",null]]`,
		`SELECT jsonb_agg(jsonb_build_array(content, metadata #> '{externalOrigin,resourceId}') ORDER BY content) FROM messages WHERE role = 'user' AND id <> 'q'`)
}

// The rich text of a message stays with it. Two messages that became one have
// none, because neither describes the text of both.
func TestSteerKeepsItsRichText(t *testing.T) {
	const rich = `{"root":{"children":[],"type":"root"}}`
	for name, want := range map[string]string{"one": rich, "one,two": `null`} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			w.replies = []reply{says("", `read {}`), says("done")}
			w.tools["read"] = func(ctx context.Context, r *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
				for _, text := range strings.Split(name, ",") {
					w.signal(text, &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_Steer{Steer: &agentruntimev1.Steer{Id: text, Text: text, EditorDataJson: rich}}})
				}
				return gives("x")(ctx, r, receive)
			}
			w.start(w.request())
			w.engine()
			w.finished("done", "done")
			w.is(want, `SELECT coalesce(editor_data, 'null') FROM messages WHERE role = 'user' AND id <> 'q'`)
		})
	}
}

// A message that joins the turn gets the limits on repeated calls anew.
func TestSteerRenewsTheLimitsOnRepeatedCalls(t *testing.T) {
	const before, after = 12, 12 // together more than the limit, alone less
	w := newWorld(t)
	for range before + after {
		w.replies = append(w.replies, says("", `read {}`))
	}
	w.replies = append(w.replies, says("done"))
	ran := 0
	w.tools["read"] = func(ctx context.Context, r *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
		if ran++; ran == before {
			w.signal("more", &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_Steer{Steer: &agentruntimev1.Steer{Id: "more", Text: "keep going"}}})
		}
		return gives("x")(ctx, r, receive)
	}
	w.start(w.request())
	w.engine()
	w.finished("done", "done")
	w.equal(ran, before+after)
	w.equal(len(w.requests), before+after+1)
}

func TestSteerAfterTheLastReplyGoesBack(t *testing.T) {
	w := newWorld(t)
	w.replies = []reply{func(ctx context.Context, r *Request) (*modelruntime.Completion, error) {
		w.signal("late", &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_Steer{Steer: &agentruntimev1.Steer{Id: "late", Text: "late"}}})
		return says("done")(ctx, r)
	}}
	w.start(w.request())
	w.engine()
	f := w.finished("done", "done")
	w.equal(len(f.GetSteers()), 1)
	w.equal(f.GetSteers()[0].GetId(), "late")
}

func TestStopWhileTheModelWrites(t *testing.T) {
	w := newWorld(t)
	w.replies = []reply{func(ctx context.Context, r *Request) (*modelruntime.Completion, error) {
		w.signal("stop", &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_Stop{Stop: &agentruntimev1.Stop{Reason: "user"}}})
		<-ctx.Done()
		return &modelruntime.Completion{Content: "half an ans"}, ctx.Err()
	}}
	w.start(w.request())
	w.engine()
	w.finished("interrupted", "interrupted")
	w.is(`{"c":"half an ans","i":true}`, `SELECT jsonb_build_object('c', content, 'i', metadata -> 'interruptedMidStream') FROM messages WHERE id = 'a1'`)
}

func TestStopWhileAToolRuns(t *testing.T) {
	w := newWorld(t)
	w.replies = []reply{says("", `write {}`)}
	w.tools["write"] = func(ctx context.Context, r *agentruntimev1.ExecuteToolRequest, _ func(*agentruntimev1.ExecuteToolEvent) error) error {
		w.signal("stop", &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_Stop{Stop: &agentruntimev1.Stop{}}})
		<-ctx.Done()
		return ctx.Err()
	}
	w.start(w.request())
	w.engine()
	cancelled := event(w, (*agentruntimev1.TurnEvent).GetToolCancelled)
	w.equal(cancelled.GetDispatchIds(), []string{"a1/0"})
	w.equal(w.finished("interrupted", "interrupted").GetWaited(), false)
	w.is(`"Tool execution was aborted by user."`, `SELECT content FROM messages WHERE role = 'tool'`)
}

// Like in LobeHub, a stop does not wait for what the tool says about it.
func TestStopWhileAToolFinishes(t *testing.T) {
	w := newWorld(t)
	w.replies = []reply{says("", `write {}`)}
	w.tools["write"] = func(ctx context.Context, r *agentruntimev1.ExecuteToolRequest, send func(*agentruntimev1.ExecuteToolEvent) error) error {
		w.signal("stop", &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_Stop{Stop: &agentruntimev1.Stop{}}})
		select {
		case <-ctx.Done():
		case <-time.After(500 * time.Millisecond):
		}
		return send(&agentruntimev1.ExecuteToolEvent{Kind: &agentruntimev1.ExecuteToolEvent_Result{Result: &agentruntimev1.ToolResult{DispatchId: r.DispatchId, Content: "written", Success: true}}})
	}
	w.start(w.request())
	w.engine()
	w.finished("interrupted", "interrupted")
	w.is(`{"content":"Tool execution was aborted by user.","intervention":{"runtimeType":"server","status":"aborted"}}`, `SELECT jsonb_build_object('content', m.content, 'intervention', p.intervention) FROM messages m JOIN message_plugins p USING (id)`)
}

// A card of an earlier turn that nobody answered is not part of this one.
func TestAStopLeavesTheCardsOfEarlierTurns(t *testing.T) {
	w := newWorld(t)
	w.exec(`INSERT INTO messages (id, role, content, user_id, topic_id, parent_id) VALUES ('a0', 'assistant', 'may I?', 'u', 'tpc', NULL), ('t0', 'tool', '', 'u', 'tpc', 'a0')`)
	w.exec(`INSERT INTO message_plugins (id, user_id, tool_call_id, identifier, api_name, arguments, type, intervention) VALUES ('t0', 'u', 'c0', 'files', 'remove', '{}', 'builtin', '{"status":"pending"}')`)
	w.replies = []reply{says("", `write {}`)}
	w.tools["write"] = func(ctx context.Context, r *agentruntimev1.ExecuteToolRequest, _ func(*agentruntimev1.ExecuteToolEvent) error) error {
		w.signal("stop", &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_Stop{Stop: &agentruntimev1.Stop{}}})
		<-ctx.Done()
		return ctx.Err()
	}
	r := w.request()
	call := `{"id":"c0","identifier":"files","apiName":"remove","arguments":"{}","type":"builtin"}`
	r.Context.MaterialsJson = strings.Replace(r.Context.MaterialsJson, `"messages":[`, `"messages":[`+
		`{"id":"a0","role":"assistant","content":"may I?","tools":[`+call+`],"createdAt":1767323000000,"updatedAt":1767323000000},`+
		`{"id":"t0","role":"tool","content":"","parentId":"a0","tool_call_id":"c0","plugin":`+call+`,"pluginIntervention":{"status":"pending"},"createdAt":1767323000001,"updatedAt":1767323000001},`, 1)
	w.start(r)
	w.engine()
	w.finished("interrupted", "interrupted")
	w.is(`{"content":"","status":"pending"}`, `SELECT jsonb_build_object('content', m.content, 'status', p.intervention -> 'status') FROM messages m JOIN message_plugins p USING (id) WHERE m.id = 't0'`)
	w.is(`"aborted"`, `SELECT intervention -> 'status' FROM message_plugins WHERE id <> 't0'`)
}

func TestADeviceCall(t *testing.T) {
	w := newWorld(t)
	r := w.request()
	tool := r.Toolset.Tools[0]
	tool.Executor = "device"
	w.ok(w.ledger("").SaveCatalog(context.Background(), "hash", []byte(`{"files":`+tool.ManifestJson+`}`)))
	r.Toolset.CatalogHash, tool.ManifestJson = "hash", ""
	r.Toolset.Device = &agentruntimev1.Device{Id: "laptop", WorkingDirectory: "/work"}
	r.Limits = &agentruntimev1.TurnLimits{ResultMaxLength: 500}
	r.Context.MaterialsJson = strings.Replace(r.Context.MaterialsJson, "{", `{"deviceRun":{"sandbox":true},`, 1)
	stopped := make(chan error, 1)
	var late atomic.Int64
	w.replies = []reply{says("", `write {"timeout":5000}`)}
	w.tools["write"] = func(ctx context.Context, r *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
		until, _ := ctx.Deadline()
		late.Store(int64(until.Sub(time.UnixMilli(r.GetDeadlineMs()))))
		w.signal("stop", &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_Stop{Stop: &agentruntimev1.Stop{}}})
		<-ctx.Done()
		stopped <- context.Cause(ctx)
		return gives("written before it could be stopped")(ctx, r, receive)
	}
	w.start(r)
	w.engine()
	w.finished("interrupted", "interrupted")
	w.equal(errors.Is(<-stopped, ErrStopped), true)
	w.is(`"Tool execution was aborted by user."`, `SELECT content FROM messages WHERE role = 'tool'`)
	runtime, err := js.Parse(w.calls[0].GetRuntimeJson())
	w.ok(err)
	w.equal(string(js.Stringify(obj(runtime).Get("device"))),
		`{"sandbox":true,"id":"laptop","workingDirectory":"/work","knownToolIds":["files"],"enabledToolIds":["files"],"resultMaxLength":500,"timeoutMs":5000}`)
	w.equal(time.Duration(late.Load()).Round(time.Second), replyTime+HostTime(5*time.Second))
	w.equal(strings.Contains(w.calls[0].GetManifestJson(), `"identifier":"files"`), true)
}

// A run whose device is open works on the one the model picks last.
func TestTheModelPicksADevice(t *testing.T) {
	w := newWorld(t)
	r := w.request()
	pick, read := proto.CloneOf(r.Toolset.Tools[0]), r.Toolset.Tools[0]
	pick.Identifier, read.Executor = "picker", "device"
	pick.ManifestJson = strings.Replace(pick.ManifestJson, read.Identifier, "picker", 1)
	r.Toolset.Tools, r.Toolset.EnabledIds = append(r.Toolset.Tools, pick), append(r.Toolset.EnabledIds, "picker")
	r.Context.MaterialsJson = strings.Replace(r.Context.MaterialsJson, "{", `{"deviceRun":{"sandbox":true,"scope":"workspace"},`, 1)
	r.Context.MaterialsJson = strings.Replace(r.Context.MaterialsJson, `"input":{`, `"input":{"contextReplay":{"actorId":"u","runtimeContext":{"environment":"auto","replyLanguage":""}},`, 1)
	w.replies = []reply{func(ctx context.Context, r *Request) (*modelruntime.Completion, error) {
		c, err := says("", `write {}`)(ctx, r)
		obj(obj(c.ToolCalls[0]).Get("function")).Set("name", "picker____write____builtin")
		return c, err
	}, says("", `read {}`), says("done")}
	w.tools["write"] = func(_ context.Context, _ *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
		return receive(&agentruntimev1.ExecuteToolEvent{Kind: &agentruntimev1.ExecuteToolEvent_Result{Result: &agentruntimev1.ToolResult{
			Content: "ok", Success: true, MaterialsPatchJson: `{"device":{"id":"laptop","platform":"linux","scope":"personal","systemInfo":{"homePath":"/me","workingDirectory":"/work"}}}`,
		}}})
	}
	w.tools["read"] = gives("x")
	w.start(r)
	w.engine()
	w.finished("done", "done")
	w.equal(len(w.calls), 2)
	for i, told := range []bool{false, true, true} {
		asked := string(js.Stringify(w.requests[i].Payload.Get("messages")))
		w.equal(strings.Contains(asked, `{\"environment\":\"auto\",\"deviceId\":\"laptop\",\"replyLanguage`), told)
	}
	runtime := must(js.Parse(w.calls[1].GetRuntimeJson())).(object)
	device := obj(runtime.Get("device"))
	w.equal(string(js.Stringify([]any{device.Get("id"), device.Get("workingDirectory"), device.Get("scope")})), `["laptop","/work","personal"]`)
	step := obj(runtime.Get("step"))
	w.equal(string(js.Stringify([]any{step.Get("device"), step.Get("deviceScope")})),
		`[{"id":"laptop","platform":"linux","systemInfo":{"homePath":"/me","workingDirectory":"/work"}},"personal"]`)
}

// The activator finds a tool by the names the model saw, also one that is not
// offered yet. No other tool needs to know the rest.
func TestTheActivatorKnowsTheOtherTools(t *testing.T) {
	w := newWorld(t)
	r := w.request()
	add := func(manifest string) {
		id := str(must(js.Parse(manifest)).(object).Get("identifier"))
		r.Toolset.Tools = append(r.Toolset.Tools, &agentruntimev1.Tool{Identifier: id, ManifestJson: manifest, Source: "builtin", Executor: "server"})
	}
	add(`{"identifier":"lobe-activator","type":"builtin","meta":{"title":"Activator"},"api":[{"name":"activateTools","description":"Activates","parameters":{"type":"object","properties":{}}}]}`)
	add(`{"identifier":"remote","type":"mcp","meta":{"title":"Remote","avatar":"R"},"systemRole":"Long.","api":[{"name":"look_up","description":"Looks","parameters":{"type":"object","properties":{"q":{"type":"string"}}}}]}`)
	r.Toolset.Tools[0].ManifestJson = `{"identifier":"files","api":[{"name":"read","description":"Reads","parameters":{"type":"object","properties":{}}}]}`
	r.Toolset.EnabledIds = append(r.Toolset.EnabledIds, "lobe-activator")
	r.Context.MaterialsJson = strings.Replace(r.Context.MaterialsJson, "{", `{"deferredManifests":{"later":{"identifier":"later","type":"builtin","meta":{},"api":[]}},`, 1)
	w.replies = []reply{func(ctx context.Context, r *Request) (*modelruntime.Completion, error) {
		c, err := says("", `write {"identifiers":["look_up"]}`)(ctx, r)
		obj(obj(c.ToolCalls[0]).Get("function")).Set("name", "lobe-activator____activateTools____builtin")
		return c, err
	}, says("", `read {}`), says("done")}
	w.tools["activateTools"], w.tools["read"] = gives("x"), gives("x")
	w.start(r)
	w.engine()
	w.finished("done", "done")
	w.equal(len(w.calls), 2)
	known := func(i int) any {
		return obj(must(js.Parse(w.calls[i].GetRuntimeJson())).(object).Get("step")).Get("knownTools")
	}
	w.equal(string(js.Stringify(known(0))), `{"files":{"api":[{"name":"read"}],"identifier":"files","meta":{}},`+
		`"lobe-activator":{"api":[{"name":"activateTools"}],"identifier":"lobe-activator","meta":{"title":"Activator"},"type":"builtin"},`+
		`"remote":{"api":[{"name":"look_up"}],"identifier":"remote","meta":{"title":"Remote"},"type":"mcp"},`+
		`"later":{"api":[],"identifier":"later","meta":{},"type":"builtin"}}`)
	w.equal(js.IsUndefined(known(1)), true)
}

func TestADeviceCallMovesToAnotherWorker(t *testing.T) {
	w := newWorld(t)
	r := w.request()
	r.Toolset.Tools[0].Executor = "device"
	cause := make(chan error, 1)
	started := make(chan struct{})
	var calls atomic.Int64
	w.replies = []reply{says("", `write {}`), says("done")}
	w.tools["write"] = func(ctx context.Context, r *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
		if calls.Add(1) > 1 {
			return gives("written")(ctx, r, receive)
		}
		close(started)
		<-ctx.Done()
		cause <- context.Cause(ctx)
		return ctx.Err()
	}
	w.start(r)
	_, kill := w.engine()
	<-started
	kill()
	w.equal(errors.Is(<-cause, ErrStopped), false)
	w.die()
	w.engine()
	w.finished("done", "done")
	w.is(`"written"`, `SELECT content FROM messages WHERE role = 'tool'`)
}

// A command can end while somebody looks whether it did.
func TestACommandThatEndsDuringItsCall(t *testing.T) {
	w := newWorld(t)
	r := w.request()
	r.Toolset.Tools[0].Executor = "device"
	w.replies = []reply{says("", `write {}`), says("done")}
	w.tools["write"] = func(ctx context.Context, r *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
		if len(r.GetContinuation()) > 0 {
			return gives("written")(ctx, r, receive)
		}
		w.signal("end", &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_ToolInput{ToolInput: &agentruntimev1.ToolInput{DispatchId: r.GetDispatchId(), AnswerJson: "{}"}}})
		time.Sleep(300 * time.Millisecond)
		return receive(&agentruntimev1.ExecuteToolEvent{Kind: &agentruntimev1.ExecuteToolEvent_Deferred{Deferred: &agentruntimev1.Deferred{
			Reason: "remote", Continuation: []byte("more"), NextCheckMs: time.Now().Add(time.Minute).UnixMilli(),
		}}})
	}
	w.start(r)
	w.engine()
	w.finished("done", "done")
	w.is(`"written"`, `SELECT content FROM messages WHERE role = 'tool'`)
}

// LobeHub hands over the end of a command that its gateway reported. The turn
// goes on at once, whichever worker finds it, and hears of it once.
func TestTheEndOfACommandWakesTheTurn(t *testing.T) {
	for _, replaced := range []bool{false, true} {
		t.Run(fmt.Sprintf("replaced=%v", replaced), func(t *testing.T) {
			w := newWorld(t)
			r := w.request()
			r.Toolset.Tools[0].Executor = "device"
			w.replies = []reply{says("", `write {}`), says("done")}
			var dispatch atomic.Value
			var calls atomic.Int32
			w.tools["write"] = func(_ context.Context, r *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
				calls.Add(1)
				dispatch.Store(r.GetDispatchId())
				return receive(&agentruntimev1.ExecuteToolEvent{Kind: &agentruntimev1.ExecuteToolEvent_Deferred{Deferred: &agentruntimev1.Deferred{
					Reason: "remote", Continuation: []byte("more"), NextCheckMs: time.Now().Add(time.Minute).UnixMilli(),
				}}})
			}
			w.start(r)
			_, kill := w.engine()
			w.until("the turn waits", func() bool {
				phase, err := w.ledger("").Phase(context.Background(), "op")
				return err == nil && phase == state.Parked
			})
			if replaced {
				kill()
			}
			result := func(content string) *agentruntimev1.SignalRequest {
				return &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_ToolResult{ToolResult: &agentruntimev1.ToolResult{
					DispatchId: dispatch.Load().(string), Content: content, Success: true,
				}}}
			}
			id := "device_result:" + dispatch.Load().(string)
			w.signal(id, result("written"))
			again := result("written again")
			again.SignalId = id
			w.equal(w.try(again), state.Conflict)
			if replaced {
				w.engine()
			}
			w.finished("done", "done")
			w.equal(calls.Load(), int32(1))
			w.equal(len(w.requests), 2)
			w.is(`"written"`, `SELECT content FROM messages WHERE role = 'tool'`)
		})
	}
}

func TestModelErrorsAreRetriedAndThenShown(t *testing.T) {
	w := newWorld(t)
	fails := func(context.Context, *Request) (*modelruntime.Completion, error) {
		return nil, &modelruntime.Failure{Type: "InvalidProviderAPIKey", Message: "no key", Detail: js.Obj("errorType", "InvalidProviderAPIKey", "error", js.Obj("message", "no key"), "provider", "p")}
	}
	w.replies = []reply{func(context.Context, *Request) (*modelruntime.Completion, error) {
		return nil, &modelruntime.Failure{Type: "ProviderBizError", Message: "busy", Status: 529, Detail: js.Obj("errorType", "ProviderBizError", "error", js.Obj("message", "overloaded", "status", 529.0), "provider", "p")}
	}, fails}
	w.start(w.request())
	w.engine()
	f := w.finished("error", "error")
	w.equal(len(w.requests), 2)
	w.is(`"InvalidProviderAPIKey"`, `SELECT error -> 'type' FROM messages WHERE id = 'a1'`)
	w.equal(strings.Contains(f.GetErrorJson(), "InvalidProviderAPIKey"), true)
}

// Trying again would use up the same limit. What the user saw of it stays.
func TestThinkingThatUsesUpTheLimitIsKept(t *testing.T) {
	for _, thinking := range []string{"let me see", ""} {
		t.Run(thinking, func(t *testing.T) {
			w := newWorld(t)
			w.replies = []reply{func(context.Context, *Request) (*modelruntime.Completion, error) {
				return &modelruntime.Completion{Thinking: thinking, FinishReason: "max_tokens"}, &modelruntime.Failure{
					Type: "ModelOutputLimitReached", Name: "ModelOutputLimitError", Message: "used up", Detail: js.Obj("errorType", "ModelOutputLimitReached"),
				}
			}}
			w.start(w.request())
			w.engine()
			w.finished("error", "error")
			w.equal(len(w.requests), 1)
			want := `{"content":"","reasoning":{"content":"let me see"},"interrupted":true,"type":"ModelOutputLimitReached"}`
			if thinking == "" {
				want = `{"content":"...","reasoning":null,"interrupted":null,"type":"ModelOutputLimitReached"}`
			}
			w.is(want, `SELECT jsonb_build_object('content', content, 'reasoning', reasoning, 'interrupted', metadata -> 'interruptedMidStream', 'type', error -> 'type') FROM messages WHERE id = 'a1'`)
		})
	}
}

// The words before a provider fell silent stay, and nobody waits a second time.
func TestAnswerOfASilentProviderIsKept(t *testing.T) {
	w := newWorld(t)
	w.replies = []reply{func(context.Context, *Request) (*modelruntime.Completion, error) {
		return &modelruntime.Completion{Content: "The first"}, &modelruntime.Failure{
			Type: "ProviderResponseTimeout", Name: "Error", Message: "silent", Thrown: true, Detail: js.Obj(
				"error", js.Obj("elapsedMs", 200_000.0, "stage", "stream_idle", "message", "silent"), "errorType", "ProviderResponseTimeout", "provider", "p"),
		}
	}}
	w.start(w.request())
	w.engine()
	w.finished("error", "error")
	w.equal(len(w.requests), 1)
	w.is(`{"content":"The first","interrupted":true,"type":"ProviderResponseTimeout","stage":"stream_idle","elapsed":200000}`,
		`SELECT jsonb_build_object('content', content, 'interrupted', metadata -> 'interruptedMidStream', 'type', error -> 'type', 'stage', error -> 'body' -> 'stage', 'elapsed', error -> 'body' -> 'elapsedMs') FROM messages WHERE id = 'a1'`)
}

func TestAnotherWorkerTakesOver(t *testing.T) {
	w := newWorld(t)
	started := make(chan struct{}, 2)
	w.replies = []reply{says("", `write {}`), func(ctx context.Context, _ *Request) (*modelruntime.Completion, error) {
		started <- struct{}{}
		<-ctx.Done()
		return nil, ctx.Err()
	}, says("done")}
	w.tools["write"] = gives("written")
	w.start(w.request())
	_, kill := w.engine()
	<-started
	kill()
	w.engine()
	w.finished("done", "done")
	w.equal(len(w.calls), 1)
	w.equal(w.sent(1), w.sent(2))
}

func TestDrainLetsTheModelFinish(t *testing.T) {
	w := newWorld(t)
	started, finish := make(chan struct{}), make(chan struct{})
	w.replies = []reply{func(ctx context.Context, r *Request) (*modelruntime.Completion, error) {
		close(started)
		select {
		case <-finish:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
		return says("", `write {}`)(ctx, r)
	}, says("done")}
	w.tools["write"] = gives("written")
	w.start(w.request())
	leave, _ := w.engine()
	<-started
	left := make(chan struct{})
	go func() { leave(); close(left) }()
	time.Sleep(50 * time.Millisecond)
	close(finish)
	<-left
	w.equal(len(w.requests), 1)
	w.equal(len(w.calls), 0)
	w.engine()
	w.finished("done", "done")
	w.equal(len(w.requests), 2)
}

func TestATurnThatKeepsLosingItsWorkerIsGivenUp(t *testing.T) {
	w := newWorld(t)
	w.replies = []reply{says("never")}
	w.start(w.request())
	for range state.MaxCrashes {
		claim, _, err := w.ledger("").Next(context.Background(), state.Room{})
		w.ok(err)
		w.equal(claim.Turn, "op")
		w.die()
	}
	w.engine()
	w.finished("abandoned", "lease_expired")
	w.equal(len(w.requests), 0)
	w.is(`{"body":{"message":"Operation abandoned: lease_expired","reason":"lease_expired"},"message":"Operation abandoned: lease_expired","type":"OperationInactivityTimeout"}`,
		`SELECT error FROM messages WHERE id = 'a1'`)
}

func TestDeletedConversation(t *testing.T) {
	w := newWorld(t)
	w.replies = []reply{func(ctx context.Context, r *Request) (*modelruntime.Completion, error) {
		w.exec(`DELETE FROM topics`)
		return says("hello")(ctx, r)
	}}
	w.start(w.request())
	w.engine()
	f := event(w, (*agentruntimev1.TurnEvent).GetFinished)
	w.equal(f.GetStatus(), "error")
	// The host takes the end only once the operation has one.
	w.is(`{"s":"error","t":null}`, `SELECT jsonb_build_object('s', status, 't', topic_id) FROM agent_operations WHERE id = 'op' AND completed_at IS NOT NULL`)
}

// Without its catalog the turn would go on with other tools.
func TestAMissingCatalogEndsTheTurn(t *testing.T) {
	w := newWorld(t)
	w.replies = []reply{says("never")}
	r := w.request()
	r.Toolset.CatalogHash = "gone"
	w.start(r)
	w.engine()
	w.finished("error", "error")
	w.equal(len(w.requests), 0)
}

func TestAsyncToolAnswersThroughASignal(t *testing.T) {
	w := newWorld(t)
	w.replies = []reply{says("", `write {}`), says("done")}
	w.tools["write"] = func(_ context.Context, r *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
		return receive(&agentruntimev1.ExecuteToolEvent{Kind: &agentruntimev1.ExecuteToolEvent_Deferred{Deferred: &agentruntimev1.Deferred{Reason: "child", ChildTurnId: "op2", RequestJson: `{"state":{"threadId":"thd"}}`}}})
	}
	w.start(w.request())
	w.engine()
	parked := event(w, (*agentruntimev1.TurnEvent).GetParked)
	w.equal(parked.GetStatus(), "waiting_for_async_tool")
	w.is(`{"s":"waiting_for_async_tool","i":"async_tool"}`, `SELECT jsonb_build_object('s', status, 'i', interruption -> 'reason') FROM agent_operations WHERE id = 'op'`)
	w.is(`{"threadId":"thd"}`, `SELECT state FROM message_plugins`)
	w.signal("r", &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_ToolResult{ToolResult: &agentruntimev1.ToolResult{DispatchId: "a1/0", Content: "child says", Success: true}}})
	w.finished("done", "done")
	event(w, (*agentruntimev1.TurnEvent).GetResumed)
	w.equal(w.sent(1), "system: Be brief.\nuser: hi\nassistant:  +1\ntool: child says")
	// Only calls that somebody waited for count, as in the previous engine.
	w.is(`0`, `SELECT tool_calls FROM agent_operations WHERE id = 'op'`)
}

// Tools that an earlier turn activated are there from the first request on.
func TestToolsOfEarlierTurnsStayActivated(t *testing.T) {
	w := newWorld(t)
	w.replies = []reply{says("", `look {}`), says("done")}
	w.replies[0] = func(context.Context, *Request) (*modelruntime.Completion, error) {
		return &modelruntime.Completion{FinishReason: "tool_calls", ToolCalls: []object{js.Obj("function", js.Obj("arguments", "{}", "name", "more____look"), "id", "c", "type", "function")}}, nil
	}
	w.tools["look"] = gives("x")
	r := w.request()
	r.Toolset.Tools = append(r.Toolset.Tools, &agentruntimev1.Tool{
		Identifier: "more", Source: "builtin", Executor: "server",
		ManifestJson: `{"identifier":"more","meta":{"title":"More"},"type":"builtin","api":[{"name":"look","description":"Looks","parameters":{"type":"object","properties":{}}}]}`,
	})
	r.Context.MaterialsJson = strings.Replace(r.Context.MaterialsJson, `{"input"`, `{"activatedStepTools":[{"activatedAtStep":0,"id":"more","source":"discovery"}],"input"`, 1)
	estimate := &Engine{Config: Config{Snapshots: w, Names: agentruntime.ToolNames{MaxLength: 64}, Now: time.Now, Mark: func() string { return "mark" }, Log: slog.Default()}}
	with, err := estimate.Estimate(context.Background(), r)
	w.ok(err)
	fewer := proto.Clone(r).(*agentruntimev1.StartRequest)
	fewer.Context.MaterialsJson = w.request().Context.MaterialsJson
	without, err := estimate.Estimate(context.Background(), fewer)
	w.ok(err)
	if with.GetInput() <= without.GetInput() {
		t.Fatalf("the estimate %d misses the activated tool: %d without", with.GetInput(), without.GetInput())
	}
	w.start(r)
	w.engine()
	w.finished("done", "done")
	var names []string
	for _, tool := range list(w.requests[0].Payload.Get("tools")) {
		names = append(names, str(obj(obj(tool).Get("function")).Get("name")))
	}
	w.equal(names, []string{"files____read____builtin", "files____write____builtin", "files____remove____builtin", "more____look"})
	w.equal(w.calls[0].GetApiName(), "look")
}

// Auto picks a model for the request. Everything a person or the model itself
// sees names the one that was selected.
func TestTheSelectedModelIsShown(t *testing.T) {
	w := newWorld(t)
	w.replies = []reply{says("", `read {}`), says("done")}
	w.tools["read"] = gives("x")
	r := w.request()
	r.Context.MaterialsJson = strings.Replace(strings.Replace(r.Context.MaterialsJson, `"systemRole":"Be brief."`, `"systemRole":"Be brief. {{model}}"`, 1),
		`"cards":[{"id":"m",`, `"cards":[{"id":"m","maxOutput":128000,"displayName":"The Real One",`, 1)
	r.Context.MaterialsJson = strings.Replace(r.Context.MaterialsJson, `"model":{`, `"model":{"requested":{"model":"auto","modelDisplayName":"Auto","cards":[{"id":"auto","providerId":"p"}]},`, 1)
	w.start(r)
	w.engine()
	w.finished("done", "done")
	w.equal(len(w.requests), 2)
	for _, sent := range w.requests {
		w.equal(sent.Route.GetModel(), "m")
		w.equal(sent.Model, "auto")
		w.equal(sent.Payload.Get("model"), "m")
		w.equal(sent.Payload.Has("max_tokens"), false) // The card of the selected model decides.
		if text := string(js.Stringify(sent.Payload.Get("messages"))); strings.Contains(text, "The Real One") {
			t.Fatal("the model reads what serves it: ", text)
		}
	}
	w.is(`["auto"]`, `SELECT jsonb_agg(DISTINCT model) FROM messages WHERE role = 'assistant'`)
	w.is(`"auto"`, `SELECT model FROM agent_operations WHERE id = 'op'`)
	for _, u := range w.shown {
		if u.Kind == "stream_start" {
			w.equal(obj(u.Data).Get("model"), "auto")
		}
	}
}

// A summary is counted and recorded under the name that was selected for it.
func TestTheSelectedModelOfASummaryIsShown(t *testing.T) {
	for _, c := range []struct{ name, selected, shown, tried string }{
		{"of an older host", "", "small", "cold_cheap_model"},
		{"what serves", "small", "small", "cold_cheap_model"},
		{"Auto", "auto", "auto", "cold_cheap_model"},
		// The run itself was started with it, so there is no cheaper one.
		{"the model of the run", "m", "m", "cold_main_model"},
	} {
		t.Run(c.name, func(t *testing.T) {
			w := newWorld(t)
			trace := w.record()
			r := w.long(byHistory(says("done")))
			r.Compression.SummaryModel = c.selected
			w.start(r)
			w.engine()
			w.finished("done", "done")
			asked := w.requests[0]
			w.equal(asked.Summary, true)
			w.equal(asked.Model, c.shown)
			w.equal(asked.Route.GetModel(), map[bool]string{false: "small", true: "m"}[c.tried == "cold_main_model"])
			w.equal(asked.Payload.Get("model"), asked.Route.GetModel())
			w.is(`true`, `SELECT to_jsonb(bool_or(m ->> 'model' = '`+c.shown+`') AND bool_and(m ->> 'model' IN ('m', '`+c.shown+`')))
				FROM agent_operations, jsonb_array_elements(cost -> 'llm' -> 'byModel') m WHERE id = 'op'`)
			event := at(trace(), "steps", 1, "events", 0)
			w.equal(at(event, "model"), c.shown)
			w.equal(at(event, "strategy"), c.tried)
		})
	}
}

// What a model gets of its own reasoning depends on the model that serves the
// turn, not on the name that was selected.
func TestTheServingModelDecidesOnReasoning(t *testing.T) {
	for _, selected := range []string{"auto", "an-alias"} {
		for model, kept := range map[string]bool{"deepseek-v4-pro": true, "gpt-4o": false} {
			t.Run(selected+" as "+model, func(t *testing.T) {
				w := newWorld(t)
				w.replies = []reply{says("done")}
				r := w.request()
				r.Route.Provider, r.Route.Model = "lobehub", model
				for _, change := range [][2]string{
					{`"messages":[`, `"messages":[{"id":"q0","role":"user","content":"before"},{"id":"a0","role":"assistant","content":"yes","reasoning":{"content":"because"}},`},
					{`"cards":[{"id":"m","providerId":"p"`, `"cards":[{"id":"` + model + `","providerId":"lobehub"`},
					{`"model":{`, `"model":{"requested":{"model":"` + selected + `","cards":[{"id":"` + selected + `","providerId":"lobehub"}]},`},
				} {
					r.Context.MaterialsJson = strings.Replace(r.Context.MaterialsJson, change[0], change[1], 1)
				}
				w.start(r)
				w.engine()
				w.finished("done", "done")
				sent := w.requests[0].Payload
				w.equal(strings.Contains(string(js.Stringify(sent.Get("messages"))), "because"), kept)
				w.equal(sent.Get("preserveThinking") == true, kept)
			})
		}
	}
}

// The next request has what the database gives back, with the keys in the order
// jsonb keeps them in. The turn after this one reads it from there.
func TestTheNextRequestHasTheOrderOfTheDatabase(t *testing.T) {
	w := newWorld(t)
	r := w.request()
	// A model that gets its reasoning back.
	r.Route.Provider, r.Route.Model = "lobehub", "deepseek-v4-pro"
	r.Context.MaterialsJson = strings.Replace(r.Context.MaterialsJson, `"cards":[{"id":"m","providerId":"p"`, `"cards":[{"id":"deepseek-v4-pro","providerId":"lobehub"`, 1)
	w.replies = []reply{func(ctx context.Context, r *Request) (*modelruntime.Completion, error) {
		out, err := says("", `read {}`)(ctx, r)
		out.Reasoning = must(js.Parse(`{"content":"I look","responseItems":[{"type":"reasoning","id":"rs_1","summary":[{"type":"summary_text","text":"I look"}],"encrypted_content":"e"}],"signature":"s"}`)).(object)
		return out, err
	}, says("done")}
	w.tools["read"] = gives("x")
	w.start(r)
	w.engine()
	w.finished("done", "done")
	want := `"reasoning":{"content":"I look","signature":"s","responseItems":[{"id":"rs_1","type":"reasoning","summary":[{"text":"I look","type":"summary_text"}],"encrypted_content":"e"}]}`
	if sent := string(js.Stringify(w.requests[1].Payload.Get("messages"))); !strings.Contains(sent, want) {
		t.Fatal(sent)
	}
}

// Whoever chooses another model does so for the next request. The answer that is
// being written stays one of the model that writes it.
func TestAnotherModelIsChosenDuringAnAnswer(t *testing.T) {
	price := `{"units":[{"name":"textInput","rate":7,"strategy":"fixed","unit":"millionTokens"}]}`
	choose := func(w *world) {
		w.signal("switch", &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_SwitchModel{SwitchModel: &agentruntimev1.SwitchModel{
			Route:              &agentruntimev1.ModelRoute{Provider: "p2", Model: "m2", ApiType: "openai", PricingJson: &price, CardJson: `{"pricing":{"units":[{"name":"textInput","rate":9,"strategy":"fixed","unit":"millionTokens"}]}}`},
			MaterialsPatchJson: `{"model":{"facts":{"cards":[{"id":"m2","providerId":"p2"}]}}}`,
		}}})
	}
	models := func(w *world) (out []string) {
		for _, sent := range w.requests {
			w.equal(sent.Payload.Get("model"), sent.Route.GetModel())
			out = append(out, sent.Route.GetModel())
		}
		return out
	}

	t.Run("that calls a tool", func(t *testing.T) {
		w := newWorld(t)
		w.replies = []reply{func(ctx context.Context, r *Request) (*modelruntime.Completion, error) {
			choose(w)
			// The worker should hear of it before the answer ends.
			time.Sleep(200 * time.Millisecond)
			return says("", `read {}`)(ctx, r)
		}, says("done")}
		w.tools["read"] = gives("x")
		w.start(w.request())
		w.engine()
		w.finished("done", "done")
		w.equal(models(w), []string{"m", "m2"})
		// Each request goes by the price of its own model.
		w.equal([]string{w.requests[0].Route.GetPricingJson(), w.requests[1].Route.GetPricingJson()}, []string{"", price})
		w.is(`["m","m2"]`, `SELECT jsonb_agg(model ORDER BY created_at, id) FROM messages WHERE role = 'assistant'`)
		w.is(`["p/m","p2/m2"]`, `SELECT jsonb_agg(concat(m ->> 'provider', '/', m ->> 'model')) FROM agent_operations, jsonb_array_elements(cost -> 'llm' -> 'byModel') m WHERE id = 'op'`)
	})

	t.Run("that fails", func(t *testing.T) {
		w := newWorld(t)
		w.replies = []reply{func(context.Context, *Request) (*modelruntime.Completion, error) {
			choose(w)
			time.Sleep(200 * time.Millisecond)
			return nil, &modelruntime.Failure{Type: "ProviderBizError", Message: "busy", Status: 529, Detail: js.Obj("errorType", "ProviderBizError", "error", js.Obj("message", "overloaded", "status", 529.0), "provider", "p")}
		}, says("done")}
		w.start(w.request())
		w.engine()
		w.finished("done", "done")
		w.equal(models(w), []string{"m", "m2"})
		w.is(`["m2"]`, `SELECT jsonb_agg(model) FROM messages WHERE role = 'assistant'`)
	})

	t.Run("that is the last one", func(t *testing.T) {
		w := newWorld(t)
		w.replies = []reply{func(ctx context.Context, r *Request) (*modelruntime.Completion, error) {
			choose(w)
			time.Sleep(200 * time.Millisecond)
			return says("done")(ctx, r)
		}}
		w.start(w.request())
		w.engine()
		w.finished("done", "done")
		w.is(`"m"`, `SELECT model FROM agent_operations WHERE id = 'op'`)
	})
}

// Results that arrive together each know the plan from before. The host puts
// their changes together.
func TestChangesOfOneRoundAreMerged(t *testing.T) {
	w := newWorld(t)
	w.replies = []reply{says("", `read {"path":"a"}`, `read {"path":"b"}`), says("", `read {"path":"c"}`), says("done")}
	w.tools["read"] = func(_ context.Context, r *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
		path := str(must(js.Parse(r.GetArgumentsJson())).(object).Get("path"))
		return receive(&agentruntimev1.ExecuteToolEvent{Kind: &agentruntimev1.ExecuteToolEvent_Result{Result: &agentruntimev1.ToolResult{
			Content: path, Success: true, MaterialsPatchJson: `{"toolRun":"` + path + `"}`,
		}}})
	}
	w.start(w.request())
	w.engine()
	w.finished("done", "done")
	w.equal(len(w.refreshed), 1) // One change alone needs no merging.
	patches := string(js.Stringify(w.refreshed[0].Get("patches")))
	if patches != `[{"toolRun":"a"},{"toolRun":"b"}]` && patches != `[{"toolRun":"b"},{"toolRun":"a"}]` {
		t.Fatal(patches)
	}
	last := must(js.Parse(w.calls[2].GetRuntimeJson())).(object)
	w.equal(last.Get("run"), "merged")
}

func TestFinishEarly(t *testing.T) {
	w := newWorld(t)
	w.replies = []reply{says("", `read {}`), says("never")}
	w.tools["read"] = func(ctx context.Context, r *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
		w.signal("e", &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_FinishEarly{FinishEarly: &agentruntimev1.FinishEarly{EntryId: "entry"}}})
		return gives("x")(ctx, r, receive)
	}
	w.start(w.request())
	w.engine()
	f := w.finished("done", "done")
	w.equal(f.GetFinishEarlyEntryId(), "entry")
	w.equal(len(w.requests), 1)
	w.is(`1`, `SELECT count(*) FROM messages WHERE role = 'assistant'`)
}

// A worker that dies around any change leaves the same rows as one that lives.
func TestPowerCuts(t *testing.T) {
	scenario := func(t *testing.T, cut int) (string, int, []string) {
		w := newWorld(t)
		trace := w.record()
		w.cut = cut
		w.replies = []reply{
			says("reading", `read {"path":"a"}`, `write {"path":"b"}`), says("may I?", `remove {"path":"a"}`), says("done"),
		}
		// The host runs an attempt once, whoever asks.
		ran := map[string]bool{}
		for name := range map[string]bool{"read": true, "write": true, "remove": true} {
			w.tools[name] = func(ctx context.Context, r *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
				w.mu.Lock()
				ran[r.GetDispatchId()+r.GetApiName()] = true
				w.mu.Unlock()
				return gives("result of "+r.GetApiName())(ctx, r, receive)
			}
		}
		// The model answers by what it reads, not by how often it was asked.
		script := w.replies
		w.replies = []reply{func(ctx context.Context, r *Request) (*modelruntime.Completion, error) {
			answers := 0
			for _, m := range list(r.Payload.Get("messages")) {
				if obj(m).Get("role") == "assistant" {
					answers++
				}
			}
			return script[answers](ctx, r)
		}}
		w.start(w.request())
		w.engine()
		var asked *agentruntimev1.ApprovalRequested
		restarted := cut == 0
		w.until("question", func() bool {
			if !restarted && w.changes >= cut {
				restarted = true
				w.mu.Unlock()
				w.engine()
				w.mu.Lock()
			}
			for _, e := range w.events {
				if asked = e.GetApprovalRequested(); asked != nil {
					return true
				}
			}
			return false
		})
		w.signal("s1", &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_Decision{Decision: &agentruntimev1.Decision{Kind: "approve", ToolMessageId: asked.GetToolMessageIds()[0], ResolutionId: "r1"}}})
		w.until("end", func() bool {
			if !restarted && w.changes >= cut {
				restarted = true
				w.mu.Unlock()
				w.engine()
				w.mu.Lock()
			}
			return slices.ContainsFunc(w.events, func(e *agentruntimev1.TurnEvent) bool { return e.GetFinished() != nil })
		})
		w.finished("done", "done")
		w.equal(len(ran), 3)
		var events []string
		for _, e := range w.events {
			if kind, _, _ := strings.Cut(strings.TrimPrefix(e.GetEventId(), "op/"), ":"); !slices.Contains(events, kind) {
				events = append(events, kind)
			}
		}
		// Nor does the trace lose a step or have one twice.
		return w.rows() + outline(trace()), w.changes, events
	}
	want, changes, events := scenario(t, 0)
	t.Log(changes, events)
	for cut := 1; cut <= changes; cut++ {
		t.Run(fmt.Sprint(cut), func(t *testing.T) {
			got, _, seen := scenario(t, cut)
			if got != want {
				t.Fatalf("got  %s\nwant %s", got, want)
			}
			if !slices.Equal(seen, events) {
				t.Fatalf("got %v want %v", seen, events)
			}
		})
	}
}

func TestSeveralDecisionsAtOnce(t *testing.T) {
	w := newWorld(t)
	w.replies = []reply{says("", `remove {"path":"a"}`, `remove {"path":"b"}`, `remove {"path":"c"}`), says("done")}
	w.tools["remove"] = gives("removed")
	w.start(w.request())
	w.engine()
	cards := event(w, (*agentruntimev1.TurnEvent).GetApprovalRequested).GetToolMessageIds()
	w.equal(len(cards), 3)
	decide := func(id, card, kind string, size uint32) {
		w.signal(id, &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_Decision{Decision: &agentruntimev1.Decision{Kind: kind, ToolMessageId: card, ResolutionId: "r" + id[:1], BatchSize: size}}})
	}
	decide("a1", cards[0], "approve", 2)
	time.Sleep(100 * time.Millisecond)
	w.mu.Lock()
	w.equal(len(w.calls), 0)
	w.mu.Unlock()
	decide("a2", cards[1], "reject_continue", 2)
	w.until("the open card", func() bool {
		n := 0
		for _, e := range w.events {
			if asked := e.GetApprovalRequested(); asked != nil {
				n++
				if n == 2 {
					w.equal(asked.GetToolMessageIds(), cards[2:])
				}
			}
		}
		return n == 2
	})
	w.equal(len(w.requests), 1)
	decide("b1", cards[2], "approve", 0)
	w.finished("done", "done")
	w.equal(len(w.calls), 2)
	w.equal(w.sent(1), "system: Be brief.\nuser: hi\nassistant:  +3\ntool: removed\ntool: User reject this tool calling without reason\ntool: removed")
}

// What people decide is stored under the id of the batch. Calls that are asked
// about again need another one, or their review cannot be stored.
func TestCallsAskedAgainAreABatchOfTheirOwn(t *testing.T) {
	w := newWorld(t)
	w.replies = []reply{says("", `remove {"path":"a"}`, `remove {"path":"b"}`, `remove {"path":"c"}`), says("done")}
	w.tools["remove"] = gives("removed")
	w.start(w.request())
	w.engine()
	var batches []string
	for i := range 3 {
		var open []string
		w.until("the open cards", func() bool {
			n := 0
			for _, e := range w.events {
				if asked := e.GetApprovalRequested(); asked != nil {
					n, open = n+1, asked.GetToolMessageIds()
				}
			}
			return n == i+1
		})
		w.equal(len(open), 3-i)
		batches = append(batches, w.read(`SELECT intervention ->> 'batchId' FROM message_plugins WHERE id = $1`, open[0]))
		w.signal(fmt.Sprint(i), &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_Decision{Decision: &agentruntimev1.Decision{Kind: "approve", ToolMessageId: open[0], ResolutionId: fmt.Sprint("r", i)}}})
	}
	w.finished("done", "done")
	slices.Sort(batches)
	if len(slices.Compact(slices.Clone(batches))) != 3 {
		t.Fatalf("batches %v are not three", batches)
	}
}

// The previous engine hung the next answer on the one that made the calls when
// calls were approved together, and on the first card when none was.
func TestWhereTheAnswerToSeveralDecisionsHangs(t *testing.T) {
	for _, c := range []struct {
		kinds []string
		card  int
	}{{[]string{"approve", "reject_continue"}, -1}, {[]string{"approve", "approve"}, -1}, {[]string{"reject_continue", "reject_continue"}, 1}} {
		t.Run(strings.Join(c.kinds, " "), func(t *testing.T) {
			w := newWorld(t)
			w.replies = []reply{says("", `remove {"path":"a"}`, `remove {"path":"b"}`), says("done")}
			w.tools["remove"] = gives("removed")
			w.start(w.request())
			w.engine()
			cards := event(w, (*agentruntimev1.TurnEvent).GetApprovalRequested).GetToolMessageIds()
			w.is(`"server"`, `SELECT intervention -> 'runtimeType' FROM message_plugins WHERE id = $1`, cards[0])
			for i, kind := range slices.Backward(c.kinds) {
				w.signal(fmt.Sprint(i), &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_Decision{Decision: &agentruntimev1.Decision{
					Kind: kind, ToolMessageId: cards[i], ResolutionId: "r", BatchSize: 2,
				}}})
				time.Sleep(50 * time.Millisecond)
			}
			w.finished("done", "done")
			want := "a1"
			if c.card >= 0 {
				want = cards[c.card]
			}
			w.is(strconv.Quote(want), `SELECT to_jsonb(parent_id) FROM messages WHERE content = 'done'`)
			w.is(`"server"`, `SELECT intervention -> 'runtimeType' FROM message_plugins WHERE id = $1`, cards[0])
		})
	}
}

// Most tools have no executor of their own.
func TestACallNamesNoExecutorWhenThereIsNone(t *testing.T) {
	w := newWorld(t)
	w.replies = []reply{says("", `read {}`), says("done")}
	w.tools["read"] = gives("x")
	r := w.request()
	r.Toolset.Tools[0].Executor = ""
	w.start(r)
	w.engine()
	w.finished("done", "done")
	w.is(`false`, `SELECT to_jsonb(tools -> 0 ? 'executor') FROM messages WHERE id = 'a1'`)
}

// Another window decided one call of a batch. The rest of it is open again, and
// does not hold up what was decided.
func TestABatchThatWasGivenUp(t *testing.T) {
	w := newWorld(t)
	w.replies = []reply{says("", `remove {"path":"a"}`, `remove {"path":"b"}`), says("done")}
	w.tools["remove"] = gives("removed")
	w.start(w.request())
	w.engine()
	cards := event(w, (*agentruntimev1.TurnEvent).GetApprovalRequested).GetToolMessageIds()
	decide := func(id, card, kind string, size uint32) {
		w.signal(id, &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_Decision{Decision: &agentruntimev1.Decision{Kind: kind, ToolMessageId: card, ResolutionId: "r" + id[:1], BatchSize: size}}})
	}
	decide("a1", cards[0], "reject_continue", 2)
	decide("b1", cards[1], "approve", 0)
	w.until("the first call", func() bool { return len(w.calls) == 1 })
	decide("c1", cards[0], "approve", 0)
	w.finished("done", "done")
	w.equal(w.sent(1), "system: Be brief.\nuser: hi\nassistant:  +2\ntool: removed\ntool: removed")
}

// The request to start a turn was repeated after the turn was over.
func TestALateStartRunsNothing(t *testing.T) {
	for name, change := range map[string]string{
		"ended": `UPDATE agent_operations SET status = 'interrupted'`,
		"ran":   `UPDATE agent_operations SET metadata = '{"turn":{"generation":1,"epoch":3}}'`,
	} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			w.exec(change)
			w.start(w.request())
			w.engine()
			w.until("an empty ledger", func() bool {
				view, err := w.ledger("").Inspect(context.Background(), "op")
				return err == nil && view == nil && len(w.shown) > 0
			})
			w.equal(len(w.requests)+len(w.events), 0)
			w.equal(w.kinds(), "left")
		})
	}
}

// An event the host never takes does not hold up the others.
func TestTheHostRefusesAnEvent(t *testing.T) {
	w := newWorld(t)
	w.replies = []reply{says("", `remove {"path":"a"}`)}
	w.refuses = func(e *agentruntimev1.TurnEvent) error {
		switch {
		case e.GetApprovalRequested() != nil:
			return connect.NewError(connect.CodeUnavailable, errors.New("no mail today"))
		case e.GetParked() != nil:
			return connect.NewError(connect.CodeNotFound, errors.New("gone"))
		}
		return nil
	}
	w.start(w.request())
	w.engine()
	w.until("a waiting turn", func() bool { return len(w.shown) > 0 && w.shown[len(w.shown)-1].Kind == "left" })
	w.signal("s1", &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_Stop{Stop: &agentruntimev1.Stop{}}})
	w.finished("interrupted", "interrupted")
}

// The server closes the cards itself when a user stops on them or nobody
// answered for a day. What it wrote says why.
func TestAStopKeepsWhatTheServerWroteOnTheCards(t *testing.T) {
	w := newWorld(t)
	w.replies = []reply{says("", `remove {"path":"a"}`, `remove {"path":"b"}`)}
	w.start(w.request())
	w.engine()
	w.until("a waiting turn", func() bool { return len(w.shown) > 0 && w.shown[len(w.shown)-1].Kind == "left" })
	w.exec(`UPDATE messages SET content = 'expired' WHERE id = (SELECT id FROM message_plugins WHERE arguments::jsonb ->> 'path' = 'a')`)
	w.exec(`UPDATE message_plugins SET intervention = intervention || '{"status":"aborted"}' WHERE arguments::jsonb ->> 'path' = 'a'`)
	w.signal("s1", &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_Stop{Stop: &agentruntimev1.Stop{}}})
	w.equal(w.finished("interrupted", "interrupted").GetWaited(), true)
	w.is(`["expired","Tool execution was aborted by user."]`, `SELECT jsonb_agg(m.content ORDER BY p.arguments) FROM messages m JOIN message_plugins p USING (id)`)
	w.is(`["aborted","aborted"]`, `SELECT jsonb_agg(intervention -> 'status') FROM message_plugins`)
}

// earlier is a request to go on from an approval that an earlier turn asked for.
func (w *world) earlier() *agentruntimev1.StartRequest {
	w.exec(`UPDATE messages SET created_at = now() - interval '1 hour', content = 'may I?', tools = '[{"id":"c1","identifier":"files","apiName":"remove","arguments":"{}","type":"builtin"}]' WHERE id = 'a1'`)
	w.exec(`INSERT INTO messages (id, role, content, user_id, topic_id, parent_id) VALUES ('t1', 'tool', '', 'u', 'tpc', 'a1'), ('a2', 'assistant', '...', 'u', 'tpc', 't1')`)
	w.exec(`INSERT INTO message_plugins (id, user_id, tool_call_id, identifier, api_name, arguments, type, intervention) VALUES ('t1', 'u', 'c1', 'files', 'remove', '{}', 'builtin', '{"status":"pending"}')`)
	r := w.request()
	r.AssistantMessageId = "a2"
	call := `{"id":"c1","identifier":"files","apiName":"remove","arguments":"{}","type":"builtin"}`
	r.Context.MaterialsJson = strings.Replace(r.Context.MaterialsJson, `"updatedAt":1767323045000}]`, `"updatedAt":1767323045000},
		{"id":"a1","role":"assistant","content":"may I?","parentId":"q","createdAt":1767323045001,"updatedAt":1767323045001,"tools":[`+call+`]},
		{"id":"t1","role":"tool","content":"","parentId":"a1","createdAt":1767323045002,"updatedAt":1767323045002,"tool_call_id":"c1","plugin":`+call+`,"pluginIntervention":{"status":"pending"}}]`, 1)
	r.Cause = &agentruntimev1.Cause{ToolMessageId: "t1", OriginTurnId: "op0", Decision: &agentruntimev1.Decision{Kind: "approve", ResolutionId: "r1"}}
	return r
}

func TestATurnThatAnswersAnEarlierOne(t *testing.T) {
	w := newWorld(t)
	w.replies = []reply{says("done")}
	w.tools["remove"] = gives("removed")
	w.start(w.earlier())
	w.engine()
	w.finished("done", "done")
	w.equal(w.sent(0), "system: Be brief.\nuser: hi\nassistant: may I? +1\ntool: removed")
	w.is(`{"c":"removed","s":"approved"}`, `SELECT jsonb_build_object('c', m.content, 's', p.intervention -> 'status') FROM messages m JOIN message_plugins p USING (id) WHERE m.id = 't1'`)
	w.is(`"done"`, `SELECT content FROM messages WHERE id = 'a2'`)
}

// The tool got another name while the call waited.
func TestAnEarlierCallKeepsTheFormerNameOfItsTool(t *testing.T) {
	w := newWorld(t)
	w.replies = []reply{says("done")}
	w.tools["remove"] = gives("removed")
	r := w.earlier()
	w.exec(`UPDATE message_plugins SET identifier = 'old-files'`)
	r.Context.MaterialsJson = strings.ReplaceAll(r.Context.MaterialsJson, `"identifier":"files","apiName"`, `"identifier":"old-files","apiName"`)
	r.Context.MaterialsJson = strings.Replace(r.Context.MaterialsJson, `"input":{`, `"input":{"renamedTools":{"old-files":"files"},`, 1)
	r.Toolset.Tools[0].Executor = "device"
	w.start(r)
	w.engine()
	w.finished("done", "done")
	w.equal(len(w.calls), 1)
	call := w.calls[0]
	w.equal(call.GetIdentifier(), "old-files")
	w.equal(obj(must(js.Parse(call.GetRuntimeJson()))).Has("device"), true)
	w.equal(apiOf(obj(must(js.Parse(call.GetManifestJson()))), js.Obj("apiName", "remove")) != nil, true)
}

// The result of the earlier call is still there for the next worker.
func TestATurnThatAnswersAnEarlierOneChangesWorkers(t *testing.T) {
	w := newWorld(t)
	started := make(chan struct{})
	w.replies = []reply{func(ctx context.Context, _ *Request) (*modelruntime.Completion, error) {
		close(started)
		<-ctx.Done()
		return nil, ctx.Err()
	}, says("done")}
	w.tools["remove"] = gives("removed")
	w.start(w.earlier())
	_, kill := w.engine()
	<-started
	kill()
	w.engine()
	w.finished("done", "done")
	w.equal(w.sent(0), "system: Be brief.\nuser: hi\nassistant: may I? +1\ntool: removed")
	w.equal(w.sent(1), w.sent(0))
}

func TestLimits(t *testing.T) {
	t.Run("steps", func(t *testing.T) {
		w := newWorld(t)
		w.replies = []reply{says("", `read {}`), says("so far")}
		w.tools["read"] = gives("x")
		r := w.request()
		r.Limits = &agentruntimev1.TurnLimits{MaxSteps: 2}
		w.start(r)
		w.engine()
		w.finished("done", "done")
		w.equal(len(w.requests), 2)
		w.equal(js.IsUndefined(w.requests[1].Payload.Get("tools")), true)
		w.is(`true`, `SELECT force_finish FROM agent_operations`)
	})
	t.Run("cost", func(t *testing.T) {
		w := newWorld(t)
		w.replies = []reply{says("", `read {}`)}
		w.tools["read"] = gives("x")
		r := w.request()
		r.Limits = &agentruntimev1.TurnLimits{MaxCost: 0.4}
		w.start(r)
		w.engine()
		w.finished("done", "cost_limit")
		w.equal(len(w.requests), 2)
	})
}

func TestToolsAreRetriedWhenTheySaySo(t *testing.T) {
	w := newWorld(t)
	w.replies = []reply{says("", `write {}`), says("done")}
	w.tools["write"] = func(ctx context.Context, r *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
		if attempt := obj(obj(must(js.Parse(r.GetRuntimeJson()))).Get("step")).Get("attempt"); attempt == 3.0 {
			return gives("third time")(ctx, r, receive)
		}
		return receive(&agentruntimev1.ExecuteToolEvent{Kind: &agentruntimev1.ExecuteToolEvent_Result{Result: &agentruntimev1.ToolResult{ErrorJson: `{"kind":"retry","message":"busy"}`}}})
	}
	w.start(w.request())
	w.engine()
	w.finished("done", "done")
	w.equal(len(w.calls), 3)
	w.equal(strings.Contains(w.sent(1), "tool: third time"), true)
}
