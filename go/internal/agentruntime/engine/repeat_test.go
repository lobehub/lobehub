package engine

import (
	"context"
	"fmt"
	"strings"
	"testing"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

// repeatLimit is the request for the same call that ends a turn.
const repeatLimit = 20

func fails(content string) tool {
	return func(_ context.Context, _ *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
		return receive(&agentruntimev1.ExecuteToolEvent{Kind: &agentruntimev1.ExecuteToolEvent_Result{Result: &agentruntimev1.ToolResult{
			Content: content, ErrorJson: string(js.Stringify(js.Obj("message", content))),
		}}})
	}
}

// ran is how often the host was asked to run an API.
func (w *world) ran(api string) (n int) {
	w.mu.Lock()
	defer w.mu.Unlock()
	for _, call := range w.calls {
		if call.GetApiName() == api {
			n++
		}
	}
	return n
}

// stoppedRepeating waits for a turn that ended because it kept making one
// call. Its last answer says so and keeps no calls, and every call that is
// stored has a result.
func (w *world) stoppedRepeating() {
	w.t.Helper()
	w.finished("done", "tool_call_repeat_limit")
	w.is(`{"content":"Stopped after the same tool call was requested 20 consecutive times.","finishType":"tool_call_repeat_limit","tools":null}`,
		`SELECT jsonb_build_object('content', content, 'finishType', metadata -> 'finishType', 'tools', tools) FROM messages WHERE role = 'assistant' ORDER BY created_at DESC, id DESC LIMIT 1`)
	w.is(`0`, `SELECT count(*) FROM messages WHERE role = 'tool' AND coalesce(content, '') = ''`)
	w.is(fmt.Sprint(len(w.calls)), `SELECT count(*) FROM messages WHERE role = 'tool'`)
}

// The order of the arguments, the space between them, an error as the result
// and other calls next to it do not make it another call.
func TestTheSameCallAgainAndAgainEndsTheTurn(t *testing.T) {
	w := newWorld(t)
	for i := range repeatLimit {
		calls := []string{`read {"path":"a","range":{"from":1,"to":2}}`}
		if i%2 == 1 {
			calls[0] = "read { \"range\": {\"to\": 2, \"from\": 1},\n  \"path\": \"a\" }"
		}
		if i%6 == 5 {
			calls = append(calls, fmt.Sprintf(`write {"path":"%d"}`, i))
		}
		w.replies = append(w.replies, says("once more", calls...))
	}
	w.tools["read"], w.tools["write"] = fails("no such file"), gives("written")
	w.start(w.request())
	w.engine()
	w.stoppedRepeating()
	w.equal(len(w.requests), repeatLimit)
	w.equal(w.ran("read"), repeatLimit-1)
	w.equal(w.ran("write"), 3)
}

// The count is part of the turn, not of the worker.
func TestRepeatedCallsAreCountedAcrossWorkers(t *testing.T) {
	w := newWorld(t)
	started := make(chan struct{})
	for i := range repeatLimit {
		if i == 7 || i == 14 {
			w.replies = append(w.replies, func(ctx context.Context, _ *Request) (*modelruntime.Completion, error) {
				started <- struct{}{}
				<-ctx.Done()
				return nil, ctx.Err()
			})
		}
		w.replies = append(w.replies, says("", `read {}`))
	}
	w.tools["read"] = gives("x")
	w.start(w.request())
	for range 2 {
		_, kill := w.engine()
		<-started
		kill()
	}
	w.engine()
	w.stoppedRepeating()
	w.equal(len(w.requests), repeatLimit+2)
	w.equal(w.ran("read"), repeatLimit-1)
}

func TestAnotherCallRenewsTheCount(t *testing.T) {
	w := newWorld(t)
	for range repeatLimit - 1 {
		w.replies = append(w.replies, says("", `read {}`))
	}
	w.replies = append(w.replies, says("", `write {}`), says("", `read {}`))
	w.tools["read"], w.tools["write"] = gives("x"), gives("written")
	w.start(w.request())
	w.engine()
	w.stoppedRepeating()
	w.equal(w.ran("read"), 2*(repeatLimit-1))
	w.equal(w.ran("write"), 1)
}

func TestTheSameCallsInOneReplyDoNotRun(t *testing.T) {
	w := newWorld(t)
	calls := make([]string, repeatLimit)
	for i := range calls {
		calls[i] = `read {}`
	}
	w.replies = []reply{says("all at once", calls...)}
	w.tools["read"] = gives("x")
	w.start(w.request())
	w.engine()
	w.stoppedRepeating()
	w.equal(len(w.requests), 1)
	w.equal(w.ran("read"), 0)
}

// The previous engine went on after an approval with an operation of its own.
func TestAnApprovalRenewsTheCount(t *testing.T) {
	const before = 13
	w := newWorld(t)
	for range before - 1 {
		w.replies = append(w.replies, says("", `read {}`))
	}
	w.replies = append(w.replies, says("", `read {}`, `remove {}`), says("", `read {}`))
	w.tools["read"], w.tools["remove"] = gives("x"), gives("removed")
	w.start(w.request())
	w.engine()
	w.approve("approve")
	w.stoppedRepeating()
	w.equal(w.ran("read"), before+repeatLimit-1)
	w.equal(w.ran("remove"), 1)
	w.equal(len(w.requests), before+repeatLimit)
}

func (w *world) requestHasText(n int, needle string) bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	if len(w.requests) <= n {
		return false
	}
	for _, m := range list(w.requests[n].Payload.Get("messages")) {
		if strings.Contains(js.ToString(obj(m).Get("content")), needle) {
			return true
		}
	}
	return false
}

func TestExplicitNoopStreakInjectsGuidanceAndStops(t *testing.T) {
	w := newWorld(t)
	r := w.request()
	r.Toolset.Tools = append(r.Toolset.Tools, &agentruntimev1.Tool{
		Identifier:   "lobe-activator",
		ManifestJson: `{"identifier":"lobe-activator","meta":{"title":"Activator"},"type":"builtin","api":[{"name":"activateTools","description":"Activates tools","parameters":{"type":"object","properties":{"identifiers":{"type":"array"}}}}]}`,
		Source:       "builtin",
		Executor:     "server",
	})
	r.Toolset.EnabledIds = append(r.Toolset.EnabledIds, "lobe-activator")
	defs, err := js.Parse(r.Toolset.DefinitionsJson)
	w.ok(err)
	defsList := append(list(defs), js.Obj("function", js.Obj("description", "activateTools", "name", "lobe-activator____activateTools____builtin", "parameters", js.Obj("type", "object", "properties", js.Obj())), "type", "function"))
	r.Toolset.DefinitionsJson = string(js.Stringify(defsList))

	for i := range 8 {
		args := fmt.Sprintf(`{"identifiers":["t%d"]}`, i)
		w.replies = append(w.replies, func(_ context.Context, _ *Request) (*modelruntime.Completion, error) {
			return &modelruntime.Completion{
				FinishReason: "tool_calls",
				ToolCalls: []*js.Object{js.Obj(
					"function", js.Obj("arguments", args, "name", "lobe-activator____activateTools____builtin"),
					"id", fmt.Sprintf("call_act_%d", i),
					"type", "function",
				)},
			}, nil
		})
	}
	w.tools["activateTools"] = func(_ context.Context, _ *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
		return receive(&agentruntimev1.ExecuteToolEvent{Kind: &agentruntimev1.ExecuteToolEvent_Result{Result: &agentruntimev1.ToolResult{
			Content:   "Already active: foo",
			StateJson: string(js.Stringify(js.Obj("activatedTools", []any{}, "alreadyActive", []any{"foo"}))),
			Success:   true,
		}}})
	}
	w.start(r)
	w.engine()
	w.finished("done", "tool_call_repeat_limit")
	w.equal(w.ran("activateTools"), 6)
	w.equal(len(w.requests), 7)
	// After the 3rd no-op (index 2), request index 3 carries the virtual_tail guidance.
	if !w.requestHasText(3, `<tool_loop_guard kind="noop_loop" tool="activateTools">`) {
		t.Fatalf("expected virtual_tail guidance in 4th request, got:\n%s", js.Stringify(w.requests[3].Payload.Get("messages")))
	}
	w.is(`{"content":"Stopped after activateTools repeated a no-op (already_active) 6 times in a row with no new progress.","finishType":"tool_call_repeat_limit","tools":null}`,
		`SELECT jsonb_build_object('content', content, 'finishType', metadata -> 'finishType', 'tools', tools) FROM messages WHERE role = 'assistant' ORDER BY created_at DESC, id DESC LIMIT 1`)
}

func TestInterleavedStaleReadDoesNotResetErrorStreak(t *testing.T) {
	w := newWorld(t)
	// Initial read seeds the file snapshot; then alternate failing write and unchanged read.
	w.replies = append(w.replies, says("", `read {"path":"a.ts"}`))
	for i := range 22 {
		w.replies = append(w.replies,
			says("", fmt.Sprintf(`write {"path":"a.ts","n":%d}`, i)),
			says("", `read {"path":"a.ts"}`),
		)
	}
	w.tools["read"] = gives("same file content")
	w.tools["write"] = fails("invalid edit payload")
	w.start(w.request())
	w.engine()
	w.finished("done", "tool_call_repeat_limit")
	w.equal(w.ran("write"), 20)
	if !w.requestHasText(6, `<tool_loop_guard kind="error_streak" tool="write">`) {
		t.Fatalf("expected error_streak guidance injected after 3rd failure, got:\n%s", js.Stringify(w.requests[6].Payload.Get("messages")))
	}
	w.is(`{"content":"Stopped after write failed 20 times in a row with the same error.","finishType":"tool_call_repeat_limit","tools":null}`,
		`SELECT jsonb_build_object('content', content, 'finishType', metadata -> 'finishType', 'tools', tools) FROM messages WHERE role = 'assistant' ORDER BY created_at DESC, id DESC LIMIT 1`)
}
