package engine

import (
	"testing"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/pkg/js"
)

// The last call that a run may make has no tools, so that it is the answer.
func TestTheLimitOfCalls(t *testing.T) {
	w := newWorld(t)
	w.replies = []reply{says("", `read {}`), says("", `read {"a":1}`), says("so far")}
	w.tools["read"] = gives("x")
	r := w.request()
	r.Limits = &agentruntimev1.TurnLimits{MaxLlmCalls: 3}
	w.start(r)
	w.engine()
	w.finished("done", "done")
	w.equal(len(w.requests), 3)
	for i, request := range w.requests {
		w.equal(js.IsUndefined(request.Payload.Get("tools")), i == 2)
	}
	w.is(`[3,true]`, `SELECT jsonb_build_array(llm_calls, force_finish) FROM agent_operations`)
}
