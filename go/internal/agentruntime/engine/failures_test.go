package engine

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"sync/atomic"
	"testing"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/pkg/agentruntime"
	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

// failureLimit is how often a tool may fail in the same way before the turn ends.
const failureLimit = 20

// failsAgain fails with a number in the error that is never the same.
func failsAgain() tool {
	var version atomic.Int64
	return func(ctx context.Context, r *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
		return fails(fmt.Sprintf("changed since version %d", version.Add(1)))(ctx, r, receive)
	}
}

// told lists, for each tool row in the order of the calls, how often the API
// is said to have failed, or 0.
func (w *world) told() (out []int) {
	w.t.Helper()
	w.mu.Lock()
	calls := slices.Clone(w.calls)
	w.mu.Unlock()
	for _, call := range calls {
		content := must(js.Parse(w.read(`SELECT content FROM messages WHERE id = $1`, call.GetToolMessageId()))).(string)
		_, note, _ := strings.Cut(content, "\n\n[Repeated failure] "+call.GetApiName()+" has now failed ")
		times := 0
		_, _ = fmt.Sscanf(note, "%d times in a row with this same error.", &times)
		out = append(out, times)
	}
	return out
}

func upTo(n int) []int {
	out := []int{0, 0}
	for i := 3; i <= n; i++ {
		out = append(out, i)
	}
	return out
}

func (w *world) stoppedFailing(api string) {
	w.t.Helper()
	w.finished("done", "tool_call_repeat_limit")
	w.is(fmt.Sprintf(`{"content":"Stopped after %s failed 20 times in a row with the same error.","finishType":"tool_call_repeat_limit","tools":null}`, api),
		`SELECT jsonb_build_object('content', content, 'finishType', metadata -> 'finishType', 'tools', tools) FROM messages WHERE role = 'assistant' ORDER BY created_at DESC, id DESC LIMIT 1`)
}

// asks is a reply with other arguments each time.
func asks(w *world, count int, calls ...string) {
	for i := range count {
		var own []string
		for _, call := range calls {
			own = append(own, fmt.Sprintf(`%s {"path":"%d"}`, call, len(w.replies)*100+i))
		}
		w.replies = append(w.replies, says("", own...))
	}
}

// The arguments differ each time, so no other limit sees it.
func TestAToolThatKeepsFailingEndsTheTurn(t *testing.T) {
	for _, executor := range []string{"server", "device", "client"} {
		t.Run(executor, func(t *testing.T) {
			w := newWorld(t)
			asks(w, failureLimit+4, "write")
			w.tools["write"] = failsAgain()
			r := w.request()
			r.Toolset.Tools[0].Executor = executor
			if executor == "client" {
				w.look = func(u Update) {
					if u.Kind != "tool_execute" {
						return
					}
					data := obj(u.Data)
					id := str(data.Get("dispatchId"))
					w.calls = append(w.calls, &agentruntimev1.ExecuteToolRequest{ApiName: "write", ToolMessageId: str(data.Get("toolMessageId"))})
					go w.signal(id, &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_ToolResult{ToolResult: &agentruntimev1.ToolResult{
						DispatchId: id, Content: "no room", ErrorJson: `{"message":"no room"}`,
					}}})
				}
			}
			w.start(r)
			w.engine()
			w.stoppedFailing("write")
			w.equal(len(w.requests), failureLimit+1)
			w.equal(w.told(), upTo(failureLimit))
			// The model reads what is stored.
			w.equal(strings.Contains(w.sent(2), "[Repeated failure]"), false)
			w.equal(strings.Contains(w.sent(3), "[Repeated failure] write has now failed 3 times in a row"), true)
		})
	}
}

// The count is part of the turn, not of the worker, and a step that is taken
// up again counts once.
func TestFailuresAreCountedAcrossWorkers(t *testing.T) {
	w := newWorld(t)
	started := make(chan struct{})
	hold := func(ctx context.Context) error {
		started <- struct{}{}
		<-ctx.Done()
		return ctx.Err()
	}
	for i := range failureLimit + 1 {
		if i == 6 {
			w.replies = append(w.replies, func(ctx context.Context, _ *Request) (*modelruntime.Completion, error) { return nil, hold(ctx) })
		}
		asks(w, 1, "write", "read")
	}
	again := failsAgain()
	var reads atomic.Int64
	w.tools["write"] = again
	w.tools["read"] = func(ctx context.Context, r *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
		if reads.Add(1) == 10 {
			w.until("the other result", func() bool { return w.failed("write") >= 10 })
			return hold(ctx)
		}
		return again(ctx, r, receive)
	}
	w.start(w.request())
	for range 2 {
		_, kill := w.engine()
		<-started
		kill()
	}
	w.engine()
	w.stoppedFailing("write")
	w.is(fmt.Sprint(2*failureLimit), `SELECT count(*) FROM messages WHERE role = 'tool'`)
	for _, api := range []string{"read", "write"} {
		w.is(fmt.Sprintf(`[%d, "%[1]d"]`, failureLimit), `SELECT jsonb_build_array(count(*), max(substring(content from 'has now failed (\d+) times')::int)::text) FROM messages JOIN message_plugins USING (id) WHERE api_name = $1`, api)
	}
}

// failed is how many calls of an API have their error in the database.
func (w *world) failed(api string) (n int) {
	_ = w.sql.QueryRow(context.Background(), `SELECT count(*) FROM message_plugins WHERE api_name = $1 AND error IS NOT NULL`, api).Scan(&n)
	return n
}

func TestWhatCountsAsTheSameFailure(t *testing.T) {
	blocked := func(state, metadata string) tool {
		return func(_ context.Context, _ *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
			return receive(&agentruntimev1.ExecuteToolEvent{Kind: &agentruntimev1.ExecuteToolEvent_Result{Result: &agentruntimev1.ToolResult{Content: "not allowed", ErrorJson: `"policy"`, StateJson: state, MetadataJson: metadata}}})
		}
	}
	turns := func(errors ...string) func() tool {
		return func() tool {
			var n atomic.Int64
			return func(ctx context.Context, r *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
				text := errors[min(int(n.Add(1)), len(errors))-1]
				if text == "" {
					return gives("fine")(ctx, r, receive)
				}
				return fails(text)(ctx, r, receive)
			}
		}
	}
	for name, one := range map[string]struct {
		calls []string
		write func() tool
		read  tool
		want  []int
	}{
		"refused before it ran":      {[]string{"write"}, func() tool { return blocked(`{"type":"blocked","reason":"policy"}`, "") }, nil, []int{0, 0, 0, 0, 0}},
		"withheld after it ran":      {[]string{"write"}, func() tool { return blocked(`{}`, `{"resultBlocked":true}`) }, nil, []int{0, 0, 0, 0, 0}},
		"another error in between":   {[]string{"write"}, turns("a", "a", "b", "a", "a"), nil, []int{0, 0, 0, 0, 0}},
		"a success in between":       {[]string{"write"}, turns("a", "a", "", "a", "a"), nil, []int{0, 0, 0, 0, 0}},
		"several calls of one step":  {[]string{"write", "write"}, turns("a"), nil, []int{0, 0, 0, 0, 3, 3, 4, 4, 5, 5}},
		"another tool that succeeds": {[]string{"write", "read"}, turns("a"), gives("text"), []int{0, 0, 0, 0, 0, 3, 0, 4, 0, 5}},
	} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			asks(w, 5, one.calls...)
			w.replies = append(w.replies, says("done"))
			w.tools["write"], w.tools["read"] = one.write(), one.read
			w.start(w.request())
			w.engine()
			w.finished("done", "done")
			got := w.told()
			slices.Sort(got)
			slices.Sort(one.want)
			w.equal(got, one.want)
		})
	}
}

// The previous engine parked the run for such a call and never saw its result.
func TestFailuresOfAChildAreNotCounted(t *testing.T) {
	w := newWorld(t)
	asks(w, 4, "write")
	w.replies = append(w.replies, says("done"))
	w.tools["write"] = func(ctx context.Context, r *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
		w.signal(r.GetDispatchId(), &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_ToolResult{ToolResult: &agentruntimev1.ToolResult{
			DispatchId: r.GetDispatchId(), Content: "it failed", ErrorJson: `{"message":"it failed"}`, MetadataJson: `{"mergeState":true}`,
		}}})
		return child(`{"threadId":"thd"}`)(ctx, r, receive)
	}
	w.start(w.request())
	w.engine()
	w.finished("done", "done")
	w.equal(w.told(), []int{0, 0, 0, 0})
}

// The start of an error can end in the middle of a character.
func TestAnErrorKeepsHalfACharacter(t *testing.T) {
	cut := agentruntime.ErrorOf(js.Obj("error", js.Obj("message", strings.Repeat("x", 199)+"😀 and more")))
	saved, err := json.Marshal(run{Error: rawText(cut)})
	if err != nil {
		t.Fatal(err)
	}
	var read run
	if err := json.Unmarshal(saved, &read); err != nil || string(read.Error) != cut {
		t.Fatalf("%q, want %q (%v)", read.Error, cut, err)
	}
}

// Other words in the rest of a call do not make a tool take arguments together
// that it refused together.
func TestArgumentsRefusedTogetherAreNotTriedAgain(t *testing.T) {
	refuse := func(ctx context.Context, r *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
		args := obj(must(js.Parse(r.GetArgumentsJson())))
		if args.Get("progress") == nil || js.Nullish(args.Get("progress")) || js.Nullish(args.Get("channelId")) {
			return gives("posted")(ctx, r, receive)
		}
		return receive(&agentruntimev1.ExecuteToolEvent{Kind: &agentruntimev1.ExecuteToolEvent_Result{Result: &agentruntimev1.ToolResult{
			Content: "leave progress out", ErrorJson: `{"message":"leave progress out","conflictingArguments":["progress","channelId"]}`,
		}}})
	}
	const wrong = `write {"channelId":"c","progress":"update","path":"%d"}`

	t.Run("a call without one of them runs", func(t *testing.T) {
		w := newWorld(t)
		w.replies = []reply{
			says("", fmt.Sprintf(wrong, 1)), says("", fmt.Sprintf(wrong, 2)),
			says("", `write {"channelId":"c","path":"3"}`), says("", `write {"progress":"update","path":"4"}`), says("done"),
		}
		w.tools["write"] = refuse
		w.start(w.request())
		w.engine()
		w.finished("done", "done")
		w.equal(len(w.calls), 3)
		w.equal(strings.Contains(w.sent(2), "tool: Tool call not executed: write already refused progress and channelId together"), true)
		w.equal(strings.Count(w.sent(4), "tool: posted"), 2)
	})

	t.Run("a model that does not listen ends the turn", func(t *testing.T) {
		w := newWorld(t)
		for i := range 6 {
			w.replies = append(w.replies, says("", fmt.Sprintf(wrong, i)))
		}
		w.tools["write"] = refuse
		w.start(w.request())
		w.engine()
		w.finished("done", "tool_call_repeat_limit")
		w.equal(len(w.calls), 1)
		w.equal(len(w.requests), 4)
	})
}
