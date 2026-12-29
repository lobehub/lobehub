package engine

import (
	"context"
	"fmt"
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
