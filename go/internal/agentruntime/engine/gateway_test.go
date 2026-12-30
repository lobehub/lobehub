package engine

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/pkg/agentruntime"
	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

// gatewayLeaves is a request whose model gateway went away, after it had answered this
// much. A gateway that has the request may have asked a vendor.
func gatewayLeaves(sent bool, answer *completion) reply {
	return func(context.Context, *Request) (*completion, error) {
		return answer, GatewayGone(sent, errors.New("broken"))
	}
}

func (w *world) billed() *agentruntimev1.StartRequest {
	r := w.request()
	r.Route.Provider, r.Route.Billed = "lobehub", true
	r.Route.CardJson = `{"id":"m","providerId":"lobehub","contextWindowTokens":100000}`
	return r
}

// llmCalls are the identities of the requests, each of which has its own bill.
func (w *world) llmCalls() (out []string) {
	for _, r := range w.requests {
		out = append(out, r.LLMCall)
	}
	return out
}

func distinct(ids []string) int { return len(slices.Compact(slices.Sorted(slices.Values(ids)))) }

func TestAnotherGatewayAnswers(t *testing.T) {
	call := says("half", `write {"path":"a"}`)
	half, _ := call(t.Context(), nil)
	for name, one := range map[string]struct {
		times int
		left  reply
	}{
		"nobody listens":   {20, gatewayLeaves(false, nil)},
		"before an answer": {5, gatewayLeaves(true, nil)},
		"in a text":        {5, gatewayLeaves(true, &completion{Content: "half"})},
		"in a thought":     {5, gatewayLeaves(true, &completion{Thinking: "hm"})},
		"in a tool call":   {5, gatewayLeaves(true, half)},
	} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			w.quick = true
			w.tools["write"] = gives("written")
			w.replies = append(slices.Repeat([]reply{one.left}, one.times), says("", `write {"path":"b"}`), says("hello"))
			w.start(w.billed())
			w.engine()
			w.finished("done", "done")
			w.equal(distinct(w.llmCalls()), one.times+2)
			for _, r := range w.requests {
				w.equal([]any{r.Attempt, r.Turn}, []any{1, "op"})
			}
			// Only the tools of the answer that was finished run.
			w.equal(len(w.calls), 1)
			w.equal(w.calls[0].GetArgumentsJson(), `{"path":"b"}`)
			w.is(`{"c":"","t":1}`, `SELECT jsonb_build_object('c', content, 't', jsonb_array_length(tools)) FROM messages WHERE id = 'a1'`)
			w.is(`2`, `SELECT to_jsonb(llm_calls) FROM agent_operations WHERE id = 'op'`)
			// The page starts the answer over each time.
			starts := 0
			for _, u := range w.shown {
				if u.Kind == "stream_start" && u.Answer == "a1" {
					starts++
				}
			}
			w.equal(starts, one.times+1)
		})
	}
}

// A request that every gateway breaks off is not sent forever, whichever worker
// counts: it can be what kills them, and it holds an allowance each time.
func TestEveryGatewayBreaksOff(t *testing.T) {
	for _, moves := range []bool{false, true} {
		t.Run(fmt.Sprintf("another worker %t", moves), func(t *testing.T) {
			w := newWorld(t)
			w.quick = true
			gone, asked := gatewayLeaves(true, &completion{Content: "half"}), 6
			w.replies = []reply{gone}
			reached := make(chan struct{})
			if moves {
				asked++
				w.replies = []reply{gone, gone, gone, func(ctx context.Context, _ *Request) (*completion, error) {
					close(reached)
					<-ctx.Done()
					return nil, ctx.Err()
				}, gone}
			}
			w.start(w.billed())
			_, kill := w.engine()
			if moves {
				<-reached
				kill()
				w.engine()
			}
			w.finished("error", "error")
			w.equal(len(w.requests), asked)
			w.is(`{"type":"ProviderNetworkError","message":"The connection to LobeHub's model gateway broke off 6 times in a row"}`,
				`SELECT jsonb_build_object('type', error -> 'type', 'message', error -> 'message') FROM messages WHERE id = 'a1'`)
		})
	}
}

// Nobody is asked all the time, and not forever.
func TestNoGatewayComesBack(t *testing.T) {
	w := newWorld(t)
	w.outage = time.Second
	w.replies = []reply{gatewayLeaves(false, nil)}
	w.start(w.billed())
	w.engine()
	w.finished("error", "error")
	if n := len(w.requests); n < 4 || n > 6 {
		t.Errorf("asked %d times", n)
	}
	w.is(`{"type":"ProviderNetworkError","message":"LobeHub's model gateway could not be reached"}`,
		`SELECT jsonb_build_object('type', error -> 'type', 'message', error -> 'message') FROM messages WHERE id = 'a1'`)
}

// The time counts from when the gateway was last there.
func TestAGatewayThatComesAndGoes(t *testing.T) {
	w := newWorld(t)
	w.outage = 2 * time.Second
	w.replies = []reply{gatewayLeaves(false, nil), gatewayLeaves(false, nil), gatewayLeaves(true, nil), gatewayLeaves(false, nil), gatewayLeaves(false, nil), gatewayLeaves(true, nil), says("hello")}
	w.start(w.billed())
	w.engine()
	w.finished("done", "done")
}

func TestTheGatewaysOwnWordIsFinal(t *testing.T) {
	cases := []struct {
		name       string
		kind       string
		completion *completion
		wantCalls  int
	}{
		// A stream that dropped before any output or billing gets up to 3 controlled
		// retries (4 attempts total), matching zero-cost network empty completions.
		{name: "ProviderStreamInterrupted/zero_cost", kind: "ProviderStreamInterrupted", wantCalls: 4},
		// Once any output or billing is observed, an interrupted stream is final and never retries.
		{name: "ProviderStreamInterrupted/partial_output", kind: "ProviderStreamInterrupted", completion: &completion{Content: "half"}, wantCalls: 1},
		{name: "ProviderStreamInterrupted/provider_reported_cost", kind: "ProviderStreamInterrupted", completion: &completion{ReportedCost: 0.0012}, wantCalls: 1},
		{name: "ProviderNetworkError", kind: "ProviderNetworkError", wantCalls: 1},
		{name: "InsufficientBudgetForModel", kind: "InsufficientBudgetForModel", wantCalls: 1},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			w := newWorld(t)
			w.quick = true
			w.replies = []reply{func(context.Context, *Request) (*completion, error) {
				return tc.completion, &modelruntime.Failure{Type: tc.kind, Message: "no", Detail: js.Obj("errorType", tc.kind, "provider", "lobehub")}
			}}
			w.start(w.billed())
			w.engine()
			w.finished("error", "error")
			w.equal(len(w.requests), tc.wantCalls)
		})
	}
}

func TestAnthropicMidStreamUpstreamFailureRetryGate(t *testing.T) {
	req, err := modelruntime.Convert(&modelruntime.Call{
		Version: "1",
		Env:     func(string) (*string, bool) { return nil, true },
		Route:   modelruntime.Route{Provider: "anthropic", APIType: "anthropic", APIKey: "k"},
		Payload: js.Obj(
			"messages", []any{js.Obj("content", "hi", "role", "user")},
			"model", "claude-sonnet-4-6",
			"stream", true,
		),
	})
	if err != nil {
		t.Fatal(err)
	}

	readSSE := func(sse string) (*modelruntime.Completion, *modelruntime.Failure) {
		t.Helper()
		resp := &http.Response{
			StatusCode: 200,
			Status:     "200 OK",
			Header:     http.Header{"Content-Type": []string{"text/event-stream"}},
			Body:       io.NopCloser(strings.NewReader(sse)),
		}
		completion, readErr := req.Read(t.Context(), resp, modelruntime.ReadOptions{}, func(modelruntime.Event) error { return nil })
		var failed *modelruntime.Failure
		if !errors.As(readErr, &failed) {
			t.Fatalf("expected *modelruntime.Failure, got %v", readErr)
		}
		if failed.Type != "ProviderStreamInterrupted" {
			t.Fatalf("expected ProviderStreamInterrupted, got %q", failed.Type)
		}
		return completion, failed
	}

	t.Run("partial text output blocks retry on BYOK anthropic", func(t *testing.T) {
		completion, failed := readSSE(strings.Join([]string{
			`event: message_start`,
			`data: {"type":"message_start","message":{"id":"msg_1","model":"claude-sonnet-4-6","usage":{"input_tokens":10,"output_tokens":0}}}`,
			``,
			`event: content_block_delta`,
			`data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"partial"}}`,
			``,
			`event: error`,
			`data: {"type":"error","error":{"type":"api_error","message":"Upstream request failed"}}`,
			``,
			``,
		}, "\n"))
		zeroCost := completion.HasZeroOutputAndZeroBilling()
		if zeroCost {
			t.Fatal("partial text completion must not be zero-cost")
		}
		if _, ok := agentruntime.ModelRetryDelayWithStreamState("anthropic", agentruntime.FailureValue(failed, true), 1, &zeroCost); ok {
			t.Fatal("expected NO retry when partial output was emitted before Upstream request failed")
		}
	})

	t.Run("providerReportedCost blocks retry on BYOK anthropic", func(t *testing.T) {
		completion, failed := readSSE(strings.Join([]string{
			`event: message_start`,
			`data: {"type":"message_start","message":{"id":"msg_2","model":"claude-sonnet-4-6","usage":{"input_tokens":10,"output_tokens":0,"cost":0.0012}}}`,
			``,
			`event: error`,
			`data: {"type":"error","error":{"type":"api_error","message":"Upstream request failed"}}`,
			``,
			``,
		}, "\n"))
		zeroCost := completion.HasZeroOutputAndZeroBilling()
		if zeroCost {
			t.Fatal("billed completion must not be zero-cost")
		}
		if _, ok := agentruntime.ModelRetryDelayWithStreamState("anthropic", agentruntime.FailureValue(failed, true), 1, &zeroCost); ok {
			t.Fatal("expected NO retry when providerReportedCost was observed before Upstream request failed")
		}
	})

	t.Run("zero output and zero billing retries up to 3 times", func(t *testing.T) {
		completion, failed := readSSE(strings.Join([]string{
			`event: message_start`,
			`data: {"type":"message_start","message":{"id":"msg_3","model":"claude-sonnet-4-6","usage":{"input_tokens":10,"output_tokens":0}}}`,
			``,
			`event: error`,
			`data: {"type":"error","error":{"type":"api_error","message":"Upstream request failed"}}`,
			``,
			``,
		}, "\n"))
		zeroCost := completion.HasZeroOutputAndZeroBilling()
		if !zeroCost {
			t.Fatal("zero output and zero billing completion should allow controlled retry")
		}
		value := agentruntime.FailureValue(failed, true)
		for attempt := 1; attempt <= 3; attempt++ {
			if _, ok := agentruntime.ModelRetryDelayWithStreamState("anthropic", value, attempt, &zeroCost); !ok {
				t.Fatalf("expected retry on attempt %d for zero-cost Upstream request failed", attempt)
			}
		}
		if _, ok := agentruntime.ModelRetryDelayWithStreamState("anthropic", value, 4, &zeroCost); ok {
			t.Fatal("expected retry budget cap at 3 attempts")
		}
	})
}

func TestStoppingWithoutAGateway(t *testing.T) {
	stop := &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_Stop{Stop: &agentruntimev1.Stop{Reason: "user"}}}
	t.Run("in the pause", func(t *testing.T) {
		w := newWorld(t)
		w.replies = []reply{gatewayLeaves(false, nil), gatewayLeaves(false, nil), gatewayLeaves(false, nil), gatewayLeaves(false, nil), gatewayLeaves(false, nil), func(context.Context, *Request) (*completion, error) {
			w.signal("stop", stop)
			return nil, GatewayGone(false, errors.New("broken"))
		}}
		w.start(w.billed())
		w.engine()
		w.until("the sixth request", func() bool { return len(w.requests) == 6 })
		began := time.Now()
		w.finished("interrupted", "interrupted")
		// The pause alone is 3.2 seconds.
		if took := time.Since(began); took > 2*time.Second {
			t.Errorf("stopping took %s", took)
		}
		w.equal(len(w.requests), 6)
	})
	t.Run("in the next request", func(t *testing.T) {
		w := newWorld(t)
		w.quick = true
		w.replies = []reply{gatewayLeaves(true, &completion{Content: "half"}), func(ctx context.Context, _ *Request) (*completion, error) {
			w.signal("stop", stop)
			<-ctx.Done()
			return &completion{Content: "again"}, ctx.Err()
		}}
		w.start(w.billed())
		w.engine()
		w.finished("interrupted", "interrupted")
		w.is(`"again"`, `SELECT content FROM messages WHERE id = 'a1'`)
	})
}

func TestASummaryLosesItsGateway(t *testing.T) {
	summary := `"the summary"`
	for name, one := range map[string]struct {
		left  reply
		times int
		kept  bool
	}{
		"nobody listens":  {gatewayLeaves(false, nil), 20, true},
		"it comes back":   {gatewayLeaves(true, &completion{Content: "half"}), 5, true},
		"it breaks again": {gatewayLeaves(true, &completion{Content: "half"}), 100, false},
	} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			w.quick = true
			r, asked := w.long(nil), 0
			w.replies = []reply{func(ctx context.Context, r *Request) (*completion, error) {
				if !r.Summary {
					return says("hello")(ctx, r)
				}
				if asked++; asked <= one.times {
					return one.left(ctx, r)
				}
				return says("the summary")(ctx, r)
			}}
			w.start(r)
			w.engine()
			w.finished("done", "done")
			w.equal(distinct(w.llmCalls()), len(w.requests))
			w.is(`"hello"`, `SELECT content FROM messages WHERE id = 'a1'`)
			if one.kept {
				w.equal(asked, one.times+1)
				w.is(summary, `SELECT to_jsonb(content) FROM message_groups`)
			} else {
				w.is(`0`, `SELECT to_jsonb(count(*)) FROM message_groups`)
			}
		})
	}
}

func TestALogSaysHowTheGatewayWent(t *testing.T) {
	w := newWorld(t)
	w.quick = true
	w.replies = []reply{gatewayLeaves(false, nil), gatewayLeaves(true, &completion{Content: "a secret answer"}), says("hello")}
	w.start(w.billed())
	w.engine()
	w.finished("done", "done")
	w.answered(1, -1, -1, -1)
	var reasons []string
	for _, line := range w.logged("a model call goes out again") {
		reasons = append(reasons, line["error"].(string))
	}
	w.equal(reasons, []string{"model gateway not reached: broken", "model gateway gone: broken"})
	if text := w.lines.text.String(); strings.Contains(text, "secret") {
		t.Errorf("a line quotes the answer: %s", text)
	}
}

// withSources makes a request read something that can be closed to the user.
func withSources(w *world, r *agentruntimev1.StartRequest) *agentruntimev1.StartRequest {
	r.Context.MaterialsJson = strings.Replace(strings.Replace(r.Context.MaterialsJson, `"input":{`,
		contextReplay+`"agentDocuments":[{"id":"bound","filename":"plan.md","content":"the plan","policyLoad":"always"}],`, 1), `"messages":[`,
		`"messages":[{"id":"before","role":"user","content":"first","createdAt":1,"updatedAt":1},{"id":"old","role":"assistant","content":"yes","parentId":"before","createdAt":2,"updatedAt":2},`, 1)
	w.snapshots["old"] = ofLibrary("old")
	return r
}

// The instance that answered the model answers these questions too, so they
// wait for the next one when it is gone.
func TestStoppingWhileNoHostAnswersAQuestion(t *testing.T) {
	const check = "check_context_sources"
	for name, one := range map[string]struct {
		api string
		// begin prepares the turn. The host is gone once it says so.
		begin func(w *world, gone func()) *agentruntimev1.StartRequest
	}{
		"before the first request": {check, func(w *world, gone func()) *agentruntimev1.StartRequest {
			gone()
			return withSources(w, w.billed())
		}},
		"before a request goes again": {check, func(w *world, gone func()) *agentruntimev1.StartRequest {
			w.replies = []reply{func(ctx context.Context, r *Request) (*completion, error) {
				gone()
				return gatewayLeaves(true, &completion{Content: "half"})(ctx, r)
			}}
			return withSources(w, w.billed())
		}},
		"after a summary": {check, func(w *world, gone func()) *agentruntimev1.StartRequest {
			r := w.long(func(ctx context.Context, r *Request) (*completion, error) {
				gone()
				return says("they talked")(ctx, r)
			})
			r.Context.MaterialsJson = strings.Replace(r.Context.MaterialsJson, `"input":{`, contextReplay, 1)
			w.deleted = []string{"knowledgeBase:tea"}
			w.snapshots["h01"] = ofLibrary("h01")
			w.snapshots["h01"].Set("sourceIds", []any{"document:plan"})
			return r
		}},
		"between calls and the next request": {"refresh_materials", func(w *world, gone func()) *agentruntimev1.StartRequest {
			w.tools["read"] = func(_ context.Context, _ *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
				gone()
				return receive(&agentruntimev1.ExecuteToolEvent{Kind: &agentruntimev1.ExecuteToolEvent_Result{Result: &agentruntimev1.ToolResult{
					Content: "text", Success: true, MaterialsPatchJson: `{"toolRun":"a"}`,
				}}})
			}
			w.replies = []reply{says("", `read {"path":"a"}`, `read {"path":"b"}`), says("done")}
			return w.billed()
		}},
		"when a message joins": {"anchor_user_message", func(w *world, gone func()) *agentruntimev1.StartRequest {
			w.tools["read"] = func(ctx context.Context, r *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
				w.steer("more")
				gone()
				return gives("text")(ctx, r, receive)
			}
			w.replies = []reply{says("", `read {}`), says("done")}
			return w.billed()
		}},
	} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			var gone atomic.Bool
			var once sync.Once
			var began time.Time
			w.absent = func(api string) bool {
				if gone.Load() && api == one.api {
					once.Do(func() { began = time.Now(); w.stop() })
				}
				return gone.Load()
			}
			w.start(one.begin(w, func() { gone.Store(true) }))
			w.engine()
			w.finished("interrupted", "interrupted")
			if took := time.Since(began); took > 3*time.Second {
				t.Errorf("stopping took %s", took)
			}
			w.is(`0`, `SELECT count(*) FROM message_groups`)
		})
	}
}

// What the turn asks before it sends the request again waits no longer than the
// request itself.
func TestNoHostComesBack(t *testing.T) {
	for _, sent := range []bool{false, true} {
		t.Run(fmt.Sprintf("sent %t", sent), func(t *testing.T) {
			w := newWorld(t)
			w.outage = time.Second
			var gone atomic.Bool
			w.absent = func(string) bool { return gone.Load() }
			w.replies = []reply{func(ctx context.Context, r *Request) (*completion, error) {
				gone.Store(true)
				return gatewayLeaves(sent, nil)(ctx, r)
			}}
			w.start(withSources(w, w.billed()))
			w.engine()
			w.finished("error", "error")
			w.equal(len(w.requests), 1)
			w.is(`{"type":"ProviderNetworkError","message":"LobeHub's model gateway could not be reached"}`,
				`SELECT jsonb_build_object('type', error -> 'type', 'message', error -> 'message') FROM messages WHERE id = 'a1'`)
		})
	}
}

// A turn that has not lost a request waits for its host as long as it takes.
func TestAQuestionWaitsForItsHost(t *testing.T) {
	w := newWorld(t)
	w.outage = 300 * time.Millisecond
	began := time.Now()
	w.absent = func(string) bool { return time.Since(began) < 2*time.Second }
	w.replies = []reply{says("hello")}
	w.start(withSources(w, w.billed()))
	w.engine()
	w.finished("done", "done")
}
