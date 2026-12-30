package engine

import (
	"context"
	"testing"
	"time"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentruntime/store"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

func (w *world) deny(d *store.Denied) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.denied = d
}

// A share or an account that is closed while a turn runs ends the turn at its next
// step, the way a stop does: nobody is shown an error.
func TestAClosedShareStopsTheTurn(t *testing.T) {
	closed := &store.Denied{Reason: "The agent is no longer shared", Quiet: true}
	for name, c := range map[string]struct {
		during          string
		requests, calls int
		answers, result string
	}{
		"before it begins": {"", 0, 0, `[{"id":"a1","content":"...","stopped":true,"error":null}]`, `null`},
		"while the model asks for a tool": {"model", 1, 0, `[{"id":"a1","content":"Let me look.","stopped":true,"error":null}]`,
			`"Tool execution was aborted by user."`},
		"while a tool runs": {"tool", 1, 1, `[{"id":"a1","content":"Let me look.","stopped":true,"error":null}]`, `"found"`},
	} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			if c.during == "" {
				w.denied = closed
			}
			w.replies = []reply{func(ctx context.Context, r *Request) (*modelruntime.Completion, error) {
				if c.during == "model" {
					w.deny(closed)
				}
				return says("Let me look.", `read {}`)(ctx, r)
			}, says("never")}
			w.tools["read"] = func(ctx context.Context, r *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
				if c.during == "tool" {
					w.deny(closed)
				}
				return gives("found")(ctx, r, receive)
			}
			w.start(w.request())
			w.engine()
			if f := w.finished("interrupted", "interrupted"); f.GetErrorJson() != "" {
				t.Errorf("the end reports %s", f.GetErrorJson())
			}
			w.equal(len(w.requests), c.requests)
			w.equal(len(w.calls), c.calls)
			w.is(c.answers, `SELECT jsonb_agg(jsonb_build_object('id', id, 'content', content, 'stopped', metadata -> 'interruptedMidStream', 'error', error) ORDER BY created_at) FROM messages WHERE role = 'assistant'`)
			w.is(c.result, `SELECT to_jsonb(max(content)) FROM messages WHERE role = 'tool'`)
			w.is(`null`, `SELECT error FROM agent_operations WHERE id = 'op'`)
			for _, u := range w.shown {
				if u.Kind == "error" {
					t.Errorf("people are shown %v", u.Data)
				}
			}
		})
	}
}

// Every other loss of rights is an error, and is noticed before the next request too.
func TestRightsAreReadBeforeEveryRequest(t *testing.T) {
	w := newWorld(t)
	w.replies = []reply{says("", `read {}`), says("never")}
	w.tools["read"] = func(ctx context.Context, r *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
		w.deny(&store.Denied{Reason: "not a member"})
		return gives("x")(ctx, r, receive)
	}
	w.start(w.request())
	w.engine()
	w.finished("error", "error")
	w.equal(len(w.requests), 1)
}

// A long reply is cut, and what was written stays.
func TestAClosedShareCutsALongReply(t *testing.T) {
	before := accessTime
	accessTime = 20 * time.Millisecond
	t.Cleanup(func() { accessTime = before })
	w := newWorld(t)
	w.replies = []reply{func(ctx context.Context, _ *Request) (*modelruntime.Completion, error) {
		w.deny(&store.Denied{Reason: "The agent is no longer shared", Quiet: true})
		<-ctx.Done()
		return &modelruntime.Completion{Content: "half an ans"}, ctx.Err()
	}}
	w.start(w.request())
	w.engine()
	w.finished("interrupted", "interrupted")
	w.is(`{"c":"half an ans","i":true}`, `SELECT jsonb_build_object('c', content, 'i', metadata -> 'interruptedMidStream') FROM messages WHERE id = 'a1'`)
}
