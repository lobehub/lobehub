package engine

import (
	"context"
	"testing"

	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

func TestOwnProviderRetriesStreamInterrupted(t *testing.T) {
	interrupted := func(context.Context, *Request) (*modelruntime.Completion, error) {
		return &modelruntime.Completion{Thinking: "half thought"}, &modelruntime.Failure{
			Type:    "ProviderStreamInterrupted",
			Name:    "Error",
			Message: "LLM stream error: terminated",
			Detail:  js.Obj("errorType", "ProviderStreamInterrupted", "provider", "lobehub", "body", js.Obj("causeName", "SocketError", "causeMessage", "other side closed", "message", "terminated")),
		}
	}

	t.Run("recovers after first-chunk disconnect without keeping partial reasoning", func(t *testing.T) {
		w := newWorld(t)
		w.quick = true
		r := w.request()
		r.Route.Provider = "lobehub"
		w.replies = []reply{interrupted, says("fresh answer")}
		w.start(r)
		w.engine()
		w.finished("done", "done")
		w.equal(len(w.requests), 2)
		w.is(`{"c":"fresh answer","r":null}`, `SELECT jsonb_build_object('c', content, 'r', reasoning) FROM messages WHERE id = 'a1'`)
		w.is(`2`, `SELECT to_jsonb(llm_calls) FROM agent_operations WHERE id = 'op'`)
	})

	t.Run("stops after two retries when every attempt disconnects", func(t *testing.T) {
		w := newWorld(t)
		w.quick = true
		r := w.request()
		r.Route.Provider = "lobehub"
		w.replies = []reply{interrupted, interrupted, interrupted, says("unreachable")}
		w.start(r)
		w.engine()
		w.finished("error", "error")
		w.equal(len(w.requests), 3)
	})
}
