package engine

import (
	"strings"
	"testing"
	"time"

	"github.com/lobehub/lobehub/go/internal/agentruntime/state"
)

// answered says how many requests for a reply were counted, and how many
// attempts they took after the first one. Nothing counted is -1.
func (w *world) answered(completed, incomplete, retries, first float64) {
	w.t.Helper()
	w.equal([]float64{
		w.number("lobehub_agent_llm_calls_total", `outcome="completed"`), w.number("lobehub_agent_llm_calls_total", `outcome="incomplete"`),
		w.number("lobehub_agent_llm_retries_total"), w.number("lobehub_agent_llm_ttft_seconds_count"),
	}, []float64{completed, incomplete, retries, first})
}

func TestTheAttemptsOfADeviceAreCounted(t *testing.T) {
	w := newWorld(t)
	w.quick = true
	w.devices = []relayed{device(chunks("text", `"half"`), relayFailed("ClientLlmExecutorLost", `{"reason":"idle"}`, nil)), deviceSays("hello")}
	w.start(w.relaying())
	w.engine()
	w.finished("done", "done")
	w.becomes(1, "lobehub_agent_runs_stopped_total", `status="done"`)
	w.answered(1, -1, 1, 1)
}

func TestACallThatWaitsForAClientIsNoAttempt(t *testing.T) {
	w := newWorld(t)
	w.devices = []relayed{device(noClient(time.Minute)), deviceSays("hello")}
	w.start(w.relaying())
	w.engine()
	w.waitsForClient()
	w.becomes(1, "lobehub_agent_runs_stopped_total", `status="waiting_for_client"`, `reason="waiting_for_client"`)
	w.answered(-1, -1, -1, -1)
	w.equal(w.ready(w.relays[0].GetCallId()), state.Accepted)
	w.finished("done", "done")
	w.becomes(1, "lobehub_agent_runs_stopped_total", `status="done"`)
	w.equal(w.number("lobehub_agent_runs_stopped_total"), 2.0)
	w.answered(1, -1, -1, 1)
}

// What was tried before the wait belongs to the step that ends with it.
func TestAnAttemptBeforeTheWaitCounts(t *testing.T) {
	w := newWorld(t)
	w.quick = true
	w.devices = []relayed{device(chunks("text", `"half"`), relayFailed("ClientLlmExecutorLost", `{"reason":"idle"}`, nil)), device(noClient(time.Minute))}
	w.start(w.relaying())
	w.engine()
	w.waitsForClient()
	w.becomes(1, "lobehub_agent_runs_stopped_total", `status="waiting_for_client"`)
	w.answered(-1, 1, -1, 1)
	steps := w.logged("agent.step")
	replies, _ := steps[len(steps)-1]["llm"].([]any)
	w.equal(len(replies), 1)
}

// The model did not fail when the host is replaced, and what broke off can
// quote the answer.
func TestACallTheHostLeftIsNoAttempt(t *testing.T) {
	w := newWorld(t)
	w.quick = true
	w.devices = []relayed{away(errGone, chunks("text", `"half"`)), away(nil), device(chunks("text", `a secret answer`)), deviceSays("hello")}
	w.start(w.relaying())
	w.engine()
	w.finished("done", "done")
	w.becomes(1, "lobehub_agent_runs_stopped_total", `status="done"`)
	w.answered(1, -1, -1, 1)
	var reasons []string
	for _, line := range w.logged("a relayed model call goes out again") {
		reasons = append(reasons, line["error"].(string))
	}
	w.equal(reasons, []string{"unavailable", "no outcome", "unknown"})
	if text := w.lines.text.String(); strings.Contains(text, "secret") {
		t.Errorf("a line quotes the answer: %s", text)
	}
}
