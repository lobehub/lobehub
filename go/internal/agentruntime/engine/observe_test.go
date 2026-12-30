package engine

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentruntime/state"
	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

// number reads one metric as Prometheus would. The label engine is left out.
func (w *world) number(name string, labels ...string) float64 {
	w.t.Helper()
	out := httptest.NewRecorder()
	w.numbers.Handler().ServeHTTP(out, httptest.NewRequest("GET", "/metrics", nil))
	sum, found := 0.0, false
	for _, line := range strings.Split(out.Body.String(), "\n") {
		at := strings.LastIndexByte(line, ' ')
		if at < 0 || !strings.HasPrefix(line, name+"{") {
			continue
		}
		matches := strings.Contains(line, `engine="go-v1"`)
		for _, label := range labels {
			matches = matches && strings.Contains(line[:at], label)
		}
		if matches {
			value, err := strconv.ParseFloat(line[at+1:], 64)
			w.ok(err)
			sum, found = sum+value, true
		}
	}
	if !found {
		return -1
	}
	return sum
}

func (w *world) becomes(want float64, name string, labels ...string) {
	w.t.Helper()
	w.until(name+" "+strings.Join(labels, " ")+" = "+strconv.FormatFloat(want, 'g', -1, 64), func() bool { return w.number(name, labels...) == want })
}

// logged are the lines with this value of the field event or msg.
func (w *world) logged(what string) (out []map[string]any) {
	w.t.Helper()
	w.lines.mu.Lock()
	defer w.lines.mu.Unlock()
	for _, text := range strings.Split(strings.TrimSpace(w.lines.text.String()), "\n") {
		var line map[string]any
		w.ok(json.Unmarshal([]byte(text), &line))
		if line["event"] == what || line["msg"] == what {
			out = append(out, line)
		}
	}
	return out
}

func echoes(context.Context, *Request) (*modelruntime.Completion, error) {
	return nil, &modelruntime.Failure{Type: "ProviderBizError", Message: "you wrote: hi", Status: 529, Detail: js.Obj("errorType", "ProviderBizError", "error", js.Obj("message", "overloaded", "status", 529.0), "provider", "p")}
}

func TestARunIsCountedAsThePreviousEngineDid(t *testing.T) {
	w := newWorld(t)
	w.pieces = []modelruntime.Event{{Type: "text", Data: "a secret answer"}}
	w.replies = []reply{echoes, says("", `write {"path":"a secret path"}`), says("a secret answer")}
	w.tools["write"] = gives("a secret result")
	r := w.request()
	r.Scope.Trigger, r.Route.Provider = "chat", "openai"
	r.Scope.EngineNote = &agentruntimev1.EngineNote{By: "draw_hit", Share: new("new-topics"), Percent: new(0.5)}
	w.start(r)
	w.engine()
	w.finished("done", "done")
	w.becomes(1, "lobehub_agent_runs_stopped_total", `status="done"`, `reason="done"`, `trigger="chat"`, `attribution="none"`)
	w.equal(w.number("lobehub_agent_runs_stopped_total"), 1.0)
	w.equal(w.number("lobehub_agent_run_wall_seconds_count", `status="done"`), 1.0)
	// The database has the same number of steps, and a step that ends the run
	// is one more delivery of the previous engine.
	w.is("3", `SELECT step_count FROM agent_operations WHERE id = 'op'`)
	w.equal(w.number("lobehub_agent_run_steps_sum"), 3.0)
	w.equal(w.number("lobehub_agent_steps_total", `exit="executed"`), 4.0)
	w.equal(w.number("lobehub_agent_run_cost_usd_sum"), 0.5)
	// The attempt that failed belongs to the first of two calls.
	w.equal(w.number("lobehub_agent_llm_calls_total", `outcome="completed"`, `provider="openai"`), 2.0)
	w.equal(w.number("lobehub_agent_llm_retries_total", `provider="openai"`), 1.0)
	w.equal(w.number("lobehub_agent_llm_ttft_seconds_count"), 2.0)
	w.equal(w.number("lobehub_agent_step_phase_seconds_count", `phase="llm.stream"`), 2.0)
	if took := w.number("lobehub_agent_step_phase_seconds_sum", `phase="llm.stream"`); took < 1 {
		t.Errorf("the pause before the second attempt is missing: %v", took)
	}
	w.equal(w.number("agent_runtime_worker_turn_wait_seconds_count", `reason="start"`), 1.0)
	w.becomes(1, "agent_runtime_worker_events_total", `kind="finished"`, `outcome="delivered"`)

	lines := w.logged("agent.run")
	w.equal(len(lines), 1)
	w.equal(lines[0]["operationId"], "op")
	w.equal(lines[0]["steps"], 3.0)
	w.equal(lines[0]["level"], 30.0)
	w.equal([]any{lines[0]["engineBy"], lines[0]["engineShare"], lines[0]["enginePercent"]}, []any{"draw_hit", "new-topics", 0.5})
	w.equal(len(w.logged("agent.step")), 4)
	if text := w.lines.text.String(); strings.Contains(text, "secret") || strings.Contains(text, "you wrote") {
		t.Errorf("a line holds what somebody wrote: %s", text)
	}
}

func TestAFailedRunNamesWhoseFaultItIs(t *testing.T) {
	w := newWorld(t)
	w.replies = []reply{func(context.Context, *Request) (*modelruntime.Completion, error) {
		return nil, &modelruntime.Failure{Type: "InvalidProviderAPIKey", Message: "no key for hi", Detail: js.Obj("errorType", "InvalidProviderAPIKey", "error", js.Obj("message", "no key"), "provider", "p")}
	}}
	r := w.request()
	r.Scope.Trigger = "made up by somebody"
	w.start(r)
	w.engine()
	w.finished("error", "error")
	w.becomes(1, "lobehub_agent_runs_stopped_total", `status="error"`, `trigger="other"`, `attribution="user"`)
	w.equal(w.number("lobehub_agent_llm_calls_total", `outcome="incomplete"`, `provider="other"`), 1.0)
	w.equal(w.number("lobehub_agent_llm_ttft_seconds_count"), -1.0)
	line := w.logged("agent.run")[0]
	w.equal(line["errorType"], "InvalidProviderAPIKey")
	if _, noted := line["engineBy"]; noted {
		t.Errorf("nobody said why this engine has the run: %v", line)
	}
	if text := w.lines.text.String(); strings.Contains(text, "no key for hi") {
		t.Errorf("a line holds the message of a provider: %s", text)
	}
}

func TestAWaitAndTheEndAreTwoStops(t *testing.T) {
	w := newWorld(t)
	w.replies = []reply{says("", `remove {}`), says("done")}
	w.tools["remove"] = gives("removed")
	w.start(w.request())
	w.engine()
	w.becomes(1, "lobehub_agent_runs_stopped_total", `status="waiting_for_human"`, `reason="waiting_for_human"`)
	w.equal(w.number("lobehub_agent_run_wall_seconds_count"), -1.0)
	card := ""
	w.until("the question", func() bool {
		for _, event := range w.events {
			if asked := event.GetApprovalRequested(); asked != nil {
				card = asked.GetToolMessageIds()[0]
			}
		}
		return card != ""
	})
	w.signal("s1", &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_Decision{Decision: &agentruntimev1.Decision{Kind: "approve", ToolMessageId: card, ResolutionId: "r1"}}})
	w.finished("done", "done")
	w.becomes(1, "lobehub_agent_runs_stopped_total", `status="done"`)
	w.equal(w.number("lobehub_agent_runs_stopped_total"), 2.0)
	w.equal(w.number("agent_runtime_worker_turn_wait_seconds_count", `reason="wake"`), 1.0)
}

// A worker looks after a command on a device again and again. That is one wait.
func TestAWaitThatIsLookedAfterIsOneStop(t *testing.T) {
	w := newWorld(t)
	r := w.request()
	r.Toolset.Tools[0].Executor = "device"
	w.replies = []reply{says("", `write {}`), says("done")}
	var looks atomic.Int32
	w.tools["write"] = func(ctx context.Context, r *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
		if looks.Add(1) > 3 {
			return gives("written")(ctx, r, receive)
		}
		return receive(&agentruntimev1.ExecuteToolEvent{Kind: &agentruntimev1.ExecuteToolEvent_Deferred{Deferred: &agentruntimev1.Deferred{
			Reason: "remote", Continuation: []byte("more"), NextCheckMs: time.Now().Add(50 * time.Millisecond).UnixMilli(),
		}}})
	}
	w.start(r)
	w.engine()
	w.finished("done", "done")
	w.equal(looks.Load(), int32(4))
	w.becomes(1, "lobehub_agent_runs_stopped_total", `status="done"`)
	w.equal(w.number("lobehub_agent_runs_stopped_total", `status="waiting_for_async_tool"`), 1.0)
	w.equal(len(w.logged("agent.run")), 2)
}

func TestALostWorkerIsATakeoverAndOneEnd(t *testing.T) {
	w := newWorld(t)
	started := make(chan struct{}, 2)
	w.replies = []reply{func(ctx context.Context, _ *Request) (*modelruntime.Completion, error) {
		started <- struct{}{}
		<-ctx.Done()
		return nil, ctx.Err()
	}, says("done")}
	w.start(w.request())
	_, kill := w.engine()
	<-started
	kill()
	w.equal(w.number("agent_runtime_worker_break_offs_total", `cause="shutdown"`), 1.0)
	// A real power cut leaves the lease behind.
	w.ok(w.redis.HSet(context.Background(), state.HeadKey(w.dep, "op"), "token", "gone").Err())
	w.die()
	w.engine()
	w.finished("done", "done")
	w.becomes(1, "lobehub_agent_runs_stopped_total", `status="done"`)
	w.equal(w.number("lobehub_agent_runs_stopped_total"), 1.0)
	w.equal(w.number("agent_runtime_worker_turn_wait_seconds_count", `reason="takeover"`), 1.0)
}

// Why a summary failed is said without the words of the provider or of a
// failure of our own, which can repeat the conversation.
func TestAFailedSummaryQuotesNothing(t *testing.T) {
	for name, refusal := range map[string]error{
		"provider": &modelruntime.Failure{Type: "ProviderBizError", Status: 400, Message: "cannot read: words and words"},
		"ours":     &failure{js.Obj("type", "ProviderBizError", "message", "cannot read: words and words")},
	} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			w.start(w.long(func(ctx context.Context, r *Request) (*modelruntime.Completion, error) {
				if r.Summary {
					return nil, refusal
				}
				return says("done")(ctx, r)
			}))
			w.engine()
			w.finished("done", "done")
			text := w.lines.text.String()
			if !strings.Contains(text, "a summary failed") || !strings.Contains(text, "ProviderBizError") || strings.Contains(text, "words and words") {
				t.Fatal(text)
			}
		})
	}
}

// A reply that the user cut off is no complete one, although it is stored.
func TestAStoppedReplyIsIncomplete(t *testing.T) {
	w := newWorld(t)
	w.replies = []reply{func(ctx context.Context, _ *Request) (*modelruntime.Completion, error) {
		w.stop()
		<-ctx.Done()
		return &modelruntime.Completion{Content: "half"}, ctx.Err()
	}}
	r := w.request()
	r.Route.Provider = "openai"
	w.start(r)
	w.engine()
	w.finished("interrupted", "interrupted")
	w.becomes(1, "lobehub_agent_llm_calls_total", `outcome="incomplete"`, `provider="openai"`)
	w.equal(w.number("lobehub_agent_llm_calls_total"), 1.0)
}
