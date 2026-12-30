package engine

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/klauspost/compress/zstd"
	"github.com/redis/go-redis/v9"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentruntime/state"
	"github.com/lobehub/lobehub/go/internal/testutil/testredis"
	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

// Tracing starts the real recorder with stores of its own. It returns the
// finished trace, or nil.
var Tracing func(t *testing.T, db *redis.Client, deployment string) (Recorder, func() []byte)

// record keeps the trace of the turn. The result waits for it.
func (w *world) record() func() object {
	var stored func() []byte
	w.recorder, stored = Tracing(w.t, w.redis, w.dep)
	w.traced = func() bool { return stored() != nil }
	return func() object {
		w.t.Helper()
		var body []byte
		w.until("trace", func() bool { body = stored(); return body != nil })
		reader, err := zstd.NewReader(nil)
		w.ok(err)
		defer reader.Close()
		raw, err := reader.DecodeAll(body, nil)
		w.ok(err)
		// The CLI of LobeHub can read what is kept here.
		if dir := os.Getenv("TRACE_TEST_KEEP"); dir != "" {
			w.ok(os.WriteFile(filepath.Join(dir, strings.ReplaceAll(w.t.Name(), "/", "_")+".json.zst"), body, 0o600))
		}
		w.is(`"agent-traces/agt/tpc/op.json.zst"`, `SELECT trace_s3_key FROM agent_operations WHERE id = 'op'`)
		return obj(must(js.Parse(string(raw))))
	}
}

func at(value any, path ...any) any {
	for _, one := range path {
		switch key := one.(type) {
		case int:
			items := list(value)
			if key < 0 {
				key += len(items)
			}
			if key < 0 || key >= len(items) {
				return js.Undefined
			}
			value = items[key]
		case string:
			value = obj(value).Get(key)
		}
	}
	return value
}

// poolOf has the values that steps refer to, by their names.
func poolOf(trace object) map[string]any {
	pool := map[string]any{}
	for _, step := range list(trace.Get("steps")) {
		for _, one := range []any{at(step, "contextEngine", "pool"), at(step, "turn", "pool")} {
			for ref, value := range obj(one).All() {
				pool[ref] = value
			}
		}
	}
	return pool
}

func listOf(pool map[string]any, ref any) (values []any, ok bool) {
	for ref := js.AsString(ref); ref != ""; ref = js.AsString(at(pool[ref], "base")) {
		var some []any
		for _, one := range list(at(pool[ref], "refs")) {
			some = append(some, pool[js.AsString(one)])
		}
		if len(some) == 0 {
			return nil, false
		}
		values = append(some, values...)
	}
	return values, true
}

func sentBy(trace object, step int) string {
	values, _ := listOf(poolOf(trace), at(trace, "steps", step, "contextEngine", "outputRef"))
	return string(js.Stringify(values))
}

func bodyOf(trace object, step int, llmCall string) string {
	pool, body := poolOf(trace), js.Obj()
	for _, field := range list(at(trace, "steps", step, "turn", "requests", llmCall, "fields")) {
		if at(field, 2) == "list" {
			values, _ := listOf(pool, at(field, 1))
			body.Set(str(at(field, 0)), values)
		} else {
			body.Set(str(at(field, 0)), pool[str(at(field, 1))])
		}
	}
	return string(js.Stringify(body))
}

// outline shows the steps of a trace without what differs between two runs. It
// puts the conversation together from the changes of each step, as readers do.
func outline(trace object) string {
	var out strings.Builder
	pool := poolOf(trace)
	var said []any
	for i, step := range list(trace.Get("steps")) {
		if base, ok := at(step, "messagesBaseline").([]any); ok {
			said = slices.Clone(base)
		}
		said = append(said, list(at(step, "messagesDelta"))...)
		for _, row := range list(at(step, "turn", "messagesChanged")) {
			if j := slices.IndexFunc(said, func(m any) bool { return at(m, "id") == at(row, "id") }); j >= 0 {
				said[j] = row
			}
		}
		fmt.Fprintf(&out, "%d", i)
		if at(step, "stepIndex") != float64(i) {
			fmt.Fprintf(&out, "!=%v", at(step, "stepIndex"))
		}
		fmt.Fprintf(&out, " %v %v", at(step, "stepType"), at(step, "context", "phase"))
		for _, event := range list(at(step, "events")) {
			fmt.Fprintf(&out, " %v", at(event, "type"))
		}
		if results := list(at(step, "toolsResult")); len(results) > 0 {
			fmt.Fprintf(&out, " results=%d", len(results))
		}
		if ref, ok := at(step, "contextEngine", "outputRef").(string); ok {
			sent, ok := listOf(pool, ref)
			if !ok || slices.Contains(sent, nil) {
				out.WriteString(" LOST")
			}
			fmt.Fprintf(&out, " sent=%d", len(sent))
		}
		out.WriteString(" said=")
		for _, m := range said {
			out.WriteString(str(at(m, "role"))[:1])
		}
		out.WriteString("\n")
	}
	turn := obj(trace.Get("turn"))
	fmt.Fprintf(&out, "%v %v %v %v", trace.Get("completionReason"), trace.Get("totalSteps"), trace.Get("totalCost"), turn.Get("state"))
	return out.String()
}

func busy(context.Context, *Request) (*modelruntime.Completion, error) {
	return nil, &modelruntime.Failure{Type: "ProviderBizError", Message: "busy", Status: 529, Detail: js.Obj("errorType", "ProviderBizError", "error", js.Obj("message", "overloaded", "status", 529.0), "provider", "p")}
}

func (w *world) approve(kind string) {
	w.t.Helper()
	asked := event(w, (*agentruntimev1.TurnEvent).GetApprovalRequested)
	w.signal("s1", &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_Decision{Decision: &agentruntimev1.Decision{Kind: kind, ToolMessageId: asked.GetToolMessageIds()[0], ResolutionId: "r1"}}})
}

func TestTheTraceOfATurn(t *testing.T) {
	w := newWorld(t)
	trace := w.record()
	w.replies = []reply{busy, says("reading", `read {"path":"a"}`, `write {"path":"b"}`), says("may I?", `read {"path":"c"}`, `remove {"path":"a"}`), says("done")}
	w.tools["read"], w.tools["write"], w.tools["remove"] = gives("text"), gives("written"), gives("removed")
	w.start(w.request())
	w.engine()
	event(w, (*agentruntimev1.TurnEvent).GetApprovalRequested)
	w.equal(w.traced(), false)
	w.approve("approve")
	w.finished("done", "done")
	got := trace()
	w.equal(outline(got), strings.Join([]string{
		"0 call_llm user_input stream_retry llm_result sent=4 said=ua",
		"1 call_tool llm_result tool_result tool_result results=2 said=uatt",
		"2 call_llm tools_batch_result llm_result sent=7 said=uatta",
		"3 call_llm llm_result tool_result human_approve_required tool_pending said=uattatt",
		"4 call_tool human_approved_tool tool_result results=1 said=ua",
		"5 call_llm tool_result llm_result sent=10 said=uaa",
		"6 call_llm llm_result done said=uaa",
		"done 7 0.75 ready",
	}, "\n"))
	first := at(got, "steps", 0)
	w.equal(at(first, "content"), "reading")
	w.equal(at(first, "inputTokens"), 10.0)
	w.equal(at(first, "totalCost"), 0.25)
	w.equal(at(first, "context", "payload", "parentMessageId"), "q")
	w.equal(len(list(at(first, "toolsCalling"))), 2)
	w.equal(at(first, "messagesDelta", 0, "tool_calls", 1, "id"), "call_write_1")
	w.equal(js.Truthy(at(first, "toolsetBaseline", "sourceMap", "files")), true)
	calls := list(at(first, "turn", "llmCalls"))
	w.equal(len(calls), 2)
	w.equal(at(calls, 0, "status"), "failed")
	w.equal(at(calls, 1, "status"), "completed")
	w.equal(at(first, "turn", "llmCallId"), at(calls, 1, "llmCallId"))
	w.equal(js.Truthy(at(calls, 0, "error")), true)
	for _, one := range calls {
		w.equal(js.Truthy(at(one, "timing", "providerSentAtMs")) && js.Truthy(at(one, "completedAtMs")), true)
		w.equal(js.Truthy(at(first, "turn", "requests", str(at(one, "llmCallId")), "fields")), true)
	}
	for _, one := range list(at(got, "steps", 1, "toolsResult")) {
		// They are in the order in which the calls ended.
		said := map[any]string{"read": "text", "write": "written"}[at(one, "apiName")]
		w.equal(at(one, "output"), `{"content":"`+said+`","success":true,"executionTime":0}`)
	}
	// After the answer the conversation starts over, with every call under the
	// reply that made it.
	w.equal(strings.Contains(string(js.Stringify(at(got, "steps", 4, "messagesBaseline"))), `"content":"removed"`), true)
	// Every request can be read as it left, also those that were not answered.
	w.equal(len(w.requests), 4)
	for i, step := range []int{0, 0, 2, 5} {
		w.equal(bodyOf(got, step, w.requests[i].LLMCall), string(js.Stringify(w.requests[i].Payload)))
		w.equal(sentBy(got, step), string(js.Stringify(w.requests[i].Payload.Get("messages"))))
	}
	w.equal(at(got, "steps", 6, "events", 0, "finalState", "status"), "done")
	w.equal(at(got, "userId"), "u")
	w.equal(at(got, "error"), js.Undefined)
}

func TestTheTraceOfACompression(t *testing.T) {
	for _, fails := range []bool{false, true} {
		t.Run(fmt.Sprint(fails), func(t *testing.T) {
			w := newWorld(t)
			trace := w.record()
			w.start(w.long(func(ctx context.Context, r *Request) (*modelruntime.Completion, error) {
				if r.Summary {
					time.Sleep(20 * time.Millisecond)
				}
				if r.Summary && fails {
					return nil, &modelruntime.Failure{Type: "ProviderBizError", Message: "no", Detail: js.Obj("errorType", "ProviderBizError")}
				}
				if r.Summary {
					return says("they talked")(ctx, r)
				}
				return says("done")(ctx, r)
			}))
			w.engine()
			w.finished("done", "done")
			got := trace()
			event := map[bool]string{false: "compression_complete", true: "compression_error"}[fails]
			// All 25 messages, or the summary and the two that stay.
			old, after, sent := strings.Repeat("ua", 12)+"u", "cau", 6
			if fails {
				after, sent = old, 28
			}
			w.equal(outline(got), strings.Join([]string{
				"0 call_llm user_input sent=28 said=" + old,
				"1 call_llm compression_required " + event + " said=" + old,
				fmt.Sprintf("2 call_llm compression_result llm_result sent=%d said=%sa", sent, after),
				"3 call_llm llm_result done said=" + after + "a",
				"done 4 " + map[bool]string{false: "0.5", true: "0.25"}[fails] + " ready",
			}, "\n"))
			w.equal(at(got, "steps", 1, "isCompressionReset"), map[bool]any{false: true, true: js.Undefined}[fails])
			w.equal(strings.Contains(string(js.Stringify(at(got, "steps", 1, "messagesDelta"))), "a1"), false)
			calls := list(at(got, "steps", 1, "turn", "llmCalls"))
			w.equal(len(calls) > 0 && at(calls, 0, "model") == "small", true)
			if !fails {
				w.equal(at(got, "steps", 1, "events", 0, "model"), "small")
			}
			// Every way to write it counts, whether one worked or not.
			took, _ := at(got, "steps", 1, "events", 0, "durationMs").(float64)
			w.equal(took >= 20, true)
			w.is(fmt.Sprintf(`{"count": 1, "totalTimeMs": %v}`, took), `SELECT usage -> 'compression' FROM agent_operations WHERE id = 'op'`)
		})
	}
}

// Somebody deletes a message that the summary was going to cover. The worker
// that finds out may be the one after the one that decided on the summary.
func TestTheTraceOfASummaryWithoutItsMessages(t *testing.T) {
	for _, cut := range []int{0, 1} {
		t.Run(fmt.Sprint(cut), func(t *testing.T) {
			w := newWorld(t)
			w.cut, w.revive = cut, true
			trace := w.record()
			w.look = func(u Update) {
				if u.Kind == "claimed" {
					w.exec(`DELETE FROM messages WHERE id = 'h03'`)
				}
			}
			w.start(w.long(says("done")))
			w.engine()
			w.finished("done", "done")
			w.is(`0`, `SELECT count(*) FROM message_groups`)
			got := trace()
			event := at(got, "steps", 1, "events", 0)
			w.equal(at(event, "type"), "compression_error")
			w.equal(at(event, "error", "message"), "Compression selection is unavailable or already grouped")
			w.equal(strings.Count(string(js.Stringify(got)), `"compression_error"`), 1)
			w.is(`1`, `SELECT usage -> 'compression' -> 'count' FROM agent_operations WHERE id = 'op'`)
		})
	}
}

// A summary has one error for every reply without text.
func TestTheTraceOfAnEmptySummary(t *testing.T) {
	thought := modelruntime.Completion{Thinking: "hm"}
	salvaged := modelruntime.Completion{Content: "hm", AnswerFromThinking: true}
	for name, given := range map[string]struct {
		completion modelruntime.Completion
		failure    string
	}{"blank": {}, "salvaged": {salvaged, ""}, "empty": {thought, "ModelEmptyCompletion"}, "refused": {thought, "ModelRefusal"}, "limited": {thought, "ModelOutputLimitReached"}} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			trace := w.record()
			w.start(w.long(func(ctx context.Context, r *Request) (*modelruntime.Completion, error) {
				if !r.Summary {
					return says("done")(ctx, r)
				}
				completion := given.completion
				if given.failure == "" {
					return &completion, nil
				}
				return &completion, &modelruntime.Failure{Type: given.failure, Message: "no", Detail: js.Obj("errorType", given.failure)}
			}))
			w.engine()
			w.finished("done", "done")
			w.equal(at(trace(), "steps", 1, "events", 0, "error", "message"), "Context compression returned an empty summary")
		})
	}
}

func TestTheTraceAfterAWorkerDied(t *testing.T) {
	w := newWorld(t)
	trace := w.record()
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
	got := trace()
	w.equal(outline(got), strings.Join([]string{
		"0 call_llm user_input llm_result sent=4 said=ua",
		"1 call_tool llm_result tool_result results=1 said=uat",
		"2 call_llm tool_result llm_result sent=6 said=uata",
		"3 call_llm llm_result done said=uata",
		"done 4 0.5 ready",
	}, "\n"))
	calls := list(at(got, "steps", 2, "turn", "llmCalls"))
	w.equal(len(calls), 2)
	w.equal(fmt.Sprint(at(calls, 0, "status"), at(calls, 1, "status")), "unknowncompleted")
	w.equal(at(calls, 0, "epoch") != at(calls, 1, "epoch") && at(calls, 0, "llmCallId") != at(calls, 1, "llmCallId"), true)
}

func TestTheTraceAfterAWorkerDiedBetweenTwoCalls(t *testing.T) {
	w := newWorld(t)
	trace := w.record()
	w.replies = []reply{busy, says("done")}
	w.start(w.request())
	_, kill := w.engine()
	w.until("request", func() bool { return len(w.requests) == 1 })
	time.Sleep(300 * time.Millisecond) // It waits a second before it asks again.
	kill()
	w.engine()
	w.finished("done", "done")
	calls := list(at(trace(), "steps", 0, "turn", "llmCalls"))
	w.equal(len(calls), 2)
	w.equal(fmt.Sprint(at(calls, 0, "status"), at(calls, 1, "status")), "failedcompleted")
}

func TestTheTraceOfAStop(t *testing.T) {
	w := newWorld(t)
	trace := w.record()
	w.replies = []reply{func(ctx context.Context, r *Request) (*modelruntime.Completion, error) {
		w.signal("stop", &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_Stop{Stop: &agentruntimev1.Stop{Reason: "user"}}})
		<-ctx.Done()
		return &modelruntime.Completion{Content: "half an ans"}, ctx.Err()
	}}
	w.start(w.request())
	w.engine()
	w.finished("interrupted", "interrupted")
	got := trace()
	w.equal(outline(got), "0 call_llm user_input llm_result interrupted sent=4 said=ua\ninterrupted 1 0 ready")
	w.equal(at(got, "steps", 0, "turn", "llmCalls", 0, "stopped"), true)
}

func TestTheTraceOfAnError(t *testing.T) {
	w := newWorld(t)
	trace := w.record()
	w.replies = []reply{func(context.Context, *Request) (*modelruntime.Completion, error) {
		return nil, &modelruntime.Failure{Type: "InvalidProviderAPIKey", Message: "no key", Detail: js.Obj("errorType", "InvalidProviderAPIKey", "error", js.Obj("message", "no key"), "provider", "p")}
	}}
	w.start(w.request())
	w.engine()
	w.finished("error", "error")
	got := trace()
	w.equal(outline(got), "0 call_llm user_input error sent=4 said=ua\nerror 1 0 ready")
	w.equal(at(got, "error", "type"), "InvalidProviderAPIKey")
	w.equal(at(got, "steps", 0, "events", 0, "error", "type"), "InvalidProviderAPIKey")
}

func TestTheTraceOfATurnThatIsGivenUp(t *testing.T) {
	w := newWorld(t)
	trace := w.record()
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
	got := trace()
	w.equal(outline(got), "0 call_tool user_input error said=ua\nerror 1 0 ready")
	w.equal(at(got, "steps", 0, "events", 0, "error", "type"), "OperationInactivityTimeout")
	w.equal(at(got, "error", "type"), "OperationInactivityTimeout")
}

func TestTheTraceOfAWaitForAnotherTurn(t *testing.T) {
	w := newWorld(t)
	trace := w.record()
	w.replies = []reply{says("", `write {}`), says("done")}
	w.tools["write"] = func(_ context.Context, r *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
		return receive(&agentruntimev1.ExecuteToolEvent{Kind: &agentruntimev1.ExecuteToolEvent_Deferred{Deferred: &agentruntimev1.Deferred{Reason: "child", ChildTurnId: "op2"}}})
	}
	w.start(w.request())
	w.engine()
	event(w, (*agentruntimev1.TurnEvent).GetParked)
	w.signal("r", &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_ToolResult{ToolResult: &agentruntimev1.ToolResult{DispatchId: "a1/0", Content: "child says", Success: true}}})
	w.finished("done", "done")
	got := trace()
	w.equal(outline(got), strings.Join([]string{
		"0 call_llm user_input llm_result sent=4 said=ua",
		"1 call_llm llm_result interrupted said=uat",
		"2 call_tool {} tool_result results=1 said=uat",
		"3 call_llm tool_result llm_result sent=6 said=uata",
		"4 call_llm llm_result done said=uata",
		"done 5 0.5 ready",
	}, "\n"))
	w.equal(at(got, "steps", 1, "turn", "waitsFor", 0, "apiName"), "write")
	// The row was there since the step before.
	w.equal(at(got, "steps", 2, "turn", "messagesChanged", 0, "content"), "child says")
}

func TestNothingIsRecordedWithoutARecorder(t *testing.T) {
	w := newWorld(t)
	w.replies = []reply{says("hello")}
	w.start(w.request())
	w.engine()
	w.finished("done", "done")
	w.is("null", `SELECT trace_s3_key FROM agent_operations WHERE id = 'op'`)
	for _, key := range testredis.Names(t, w.redis, w.dep) {
		w.equal(strings.HasPrefix(key, "agent:trace:"), false)
	}
}

func TestTheTraceOfAMessageThatJoins(t *testing.T) {
	w := newWorld(t)
	trace := w.record()
	w.replies = []reply{says("", `write {}`), says("done")}
	w.tools["write"] = func(ctx context.Context, r *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
		w.signal("more", &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_Steer{Steer: &agentruntimev1.Steer{Id: "more", Text: "and this"}}})
		return gives("written")(ctx, r, receive)
	}
	w.start(w.request())
	w.engine()
	w.finished("done", "done")
	got := trace()
	w.equal(outline(got), strings.Join([]string{
		"0 call_llm user_input llm_result sent=4 said=ua",
		"1 call_tool llm_result tool_result results=1 said=uat",
		"2 call_llm user_input llm_result sent=7 said=uatua",
		"3 call_llm llm_result done said=uatua",
		"done 4 0.5 ready",
	}, "\n"))
	w.equal(at(got, "steps", 2, "context", "payload", "parentMessageId"), at(got, "steps", 2, "messagesDelta", 0, "id"))
}

// interrupted does something just before a wait or the end is saved, once for
// each step.
type interrupted struct {
	Recorder
	Record
	act func(step int)
	at  int
}

func (i *interrupted) Open(start *agentruntimev1.StartRequest) Record {
	return &interrupted{Record: i.Recorder.Open(start), act: i.act, at: -1}
}

func (i *interrupted) Pending(last ...Part) *state.Trace {
	if len(last) > 0 && last[0].Step > i.at {
		i.at = last[0].Step
		i.act(i.at)
	}
	return i.Record.Pending(last...)
}

func TestASignalJustBeforeAStepIsSaved(t *testing.T) {
	w := newWorld(t)
	trace := w.record()
	var steps []int
	w.recorder = &interrupted{Recorder: w.recorder, act: func(step int) {
		steps = append(steps, step)
		id := fmt.Sprint("late", step)
		w.signal(id, &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_Steer{Steer: &agentruntimev1.Steer{Id: id, Text: id}}})
	}}
	w.replies = []reply{says("may I?", `remove {}`), says("done")}
	w.tools["remove"] = gives("removed")
	w.start(w.request())
	w.engine()
	w.approve("approve")
	w.equal(left(w.finished("done", "done")), "late1 late4 ")
	w.equal(outline(trace()), strings.Join([]string{
		"0 call_llm user_input llm_result sent=4 said=ua",
		"1 call_llm llm_result human_approve_required tool_pending said=uat",
		"2 call_tool human_approved_tool tool_result results=1 said=ua",
		"3 call_llm tool_result llm_result sent=6 said=uaa",
		"4 call_llm llm_result done said=uaa",
		"done 5 0.5 ready",
	}, "\n"))
	w.equal(steps, []int{1, 4})
}

// counted tells how many records are in use.
type counted struct {
	Recorder
	Record
	open *atomic.Int64
}

func (c *counted) Open(start *agentruntimev1.StartRequest) Record {
	c.open.Add(1)
	return &counted{Record: c.Recorder.Open(start), open: c.open}
}

func (c *counted) Close() { c.open.Add(-1); c.Record.Close() }

// However a worker parts with a turn, it gives up the record.
func TestARecordIsClosed(t *testing.T) {
	w := newWorld(t)
	w.record()
	open := &atomic.Int64{}
	w.recorder = &counted{Recorder: w.recorder, open: open}
	started := make(chan struct{})
	w.replies = []reply{says("", `remove {}`), func(ctx context.Context, _ *Request) (*modelruntime.Completion, error) {
		close(started)
		<-ctx.Done()
		return nil, ctx.Err()
	}, says("done")}
	w.tools["remove"] = gives("removed")
	closed := func() bool { return open.Load() == 0 }
	w.start(w.request())
	w.engine()
	event(w, (*agentruntimev1.TurnEvent).GetApprovalRequested)
	w.until("closed while it waits", closed)
	w.approve("approve")
	<-started
	w.equal(open.Load(), int64(1))
	// The lease is lost, and the turn goes on with another record.
	w.die()
	w.finished("done", "done")
	w.until("closed after the lease was lost, and at the end", closed)
}

func TestTheTraceOfATurnThatMakesRoom(t *testing.T) {
	w := newWorld(t)
	trace := w.record()
	w.replies = []reply{says("", `write {}`)}
	w.tools["write"] = func(ctx context.Context, r *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
		w.signal("e", &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_FinishEarly{FinishEarly: &agentruntimev1.FinishEarly{EntryId: "entry"}}})
		return gives("written")(ctx, r, receive)
	}
	w.start(w.request())
	w.engine()
	w.finished("done", "done")
	got := trace()
	w.equal(outline(got), strings.Join([]string{
		"0 call_llm user_input llm_result sent=4 said=ua",
		"1 call_tool llm_result tool_result results=1 said=uat",
		"2 call_llm tool_result done said=uat",
		"done 3 0.25 ready",
	}, "\n"))
	last := at(got, "steps", 2)
	w.equal(at(last, "events", 0, "reason"), "queued_message_interrupt")
	w.equal(at(last, "context", "stepContext", "hasQueuedMessages"), true)
	w.equal(at(last, "context", "payload", "data", "content"), "written")
}
