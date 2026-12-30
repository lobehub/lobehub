package engine

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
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
	for _, kind := range []string{"ProviderStreamInterrupted", "ProviderNetworkError", "InsufficientBudgetForModel"} {
		t.Run(kind, func(t *testing.T) {
			w := newWorld(t)
			w.quick = true
			w.replies = []reply{func(context.Context, *Request) (*completion, error) {
				return nil, &modelruntime.Failure{Type: kind, Message: "no", Detail: js.Obj("errorType", kind, "provider", "lobehub")}
			}}
			w.start(w.billed())
			w.engine()
			w.finished("error", "error")
			w.equal(len(w.requests), 1)
		})
	}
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
