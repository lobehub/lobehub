package engine

import (
	"context"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

type way struct {
	begin  func(w *world) *agentruntimev1.StartRequest
	act    func(w *world)
	status string
	// beside says that calls run beside others. One that is under way when the
	// worker dies is asked for again, which hands out the result of the same run.
	beside bool
	// events are the kinds a page is shown when nobody dies.
	events string
}

// once runs a turn whose worker dies in the given moment: around a change of the
// database, or while it asks somebody else. No model request is ever under way
// then, and no call unless it runs beside another, so nothing may be sent twice.
func (w *world) once(t *testing.T, cut int, one way) (left string, moments int) {
	t.Helper()
	trace := w.record()
	w.everywhere, w.cut, w.revive = true, cut, true
	w.start(one.begin(w))
	w.engine()
	one.act(w)
	w.finished(one.status, one.status)
	if events := w.kinds(); cut == 0 && events != one.events {
		t.Errorf("a page was shown\n%s\nwant\n%s", events, one.events)
	}
	steps := outline(trace())
	w.mu.Lock()
	defer w.mu.Unlock()
	var sent, called, ended []string
	for _, r := range w.requests {
		sent = append(sent, string(js.Stringify(r.Payload)))
	}
	for _, r := range w.calls {
		called = append(called, r.GetDispatchId())
	}
	slices.Sort(called)
	if one.beside {
		called = slices.Compact(called)
	}
	// Told a second time a page reads its messages once more. Never told, it goes
	// on showing a call that runs.
	callID := func(data any) string { return str(obj(obj(data).Get("toolCalling")).Get("id")) }
	for _, u := range w.shown {
		if u.Kind == "tool_end" {
			ended = append(ended, callID(obj(u.Data).Get("payload")))
		}
	}
	for _, u := range w.shown {
		if u.Kind == "tool_start" && !slices.Contains(ended, callID(u.Data)) {
			t.Errorf("a page never heard that %s ended", callID(u.Data))
		}
	}
	return fmt.Sprintf("%s\n%s\n%s\n%s", called, strings.Join(sent, "\n"), millis.ReplaceAllString(w.rowsAndCounts(), ""), steps), w.changes
}

var millis = regexp.MustCompile(`"[a-zA-Z]*TimeMs": \d+`)

// inTurn answers the calls of a reply one after the other, and only a call that
// has no result yet.
func (w *world) inTurn(content string) tool {
	return func(ctx context.Context, r *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
		_, at, _ := strings.Cut(r.GetDispatchId(), "/")
		for ctx.Err() == nil {
			var done string
			if err := w.sql.QueryRow(ctx, `SELECT coalesce(string_agg(split_part(metadata #>> '{turnAction,actionId}', '/', 2), ''), '') FROM messages
				WHERE role = 'tool' AND content <> '' AND parent_id = $1`, r.GetAssistantMessageId()).Scan(&done); err != nil {
				return err
			}
			if strings.Contains(done, at) {
				w.t.Errorf("%s was made again after its result", r.GetDispatchId())
			}
			if fmt.Sprint(len(done)) == at {
				return gives(content)(ctx, r, receive)
			}
			time.Sleep(5 * time.Millisecond)
		}
		return ctx.Err()
	}
}

// rowsAndCounts are the rows with what the operation says of its use.
func (w *world) rowsAndCounts() string {
	return w.rows() + w.read(`SELECT jsonb_build_object('usage', usage, 'in', total_input_tokens, 'out', total_output_tokens) FROM agent_operations WHERE id = 'op'`)
}

// What a model or a tool answered is paid for, or happened. Whoever dies before
// the next thing the turn does leaves it to the next worker, which asks for
// nothing a second time.
func TestAnAnswerIsSavedBeforeAnythingElse(t *testing.T) {
	nothing := func(*world) {}
	// Whoever goes on asks again, and hears the same.
	still := func(object) (object, error) {
		return js.Obj("sandbox", js.Obj("variables", js.Obj("sandbox_uploaded_files", "a list"), "snapshot", "a list")), nil
	}
	image := func(text string) reply {
		return func(ctx context.Context, r *Request) (*modelruntime.Completion, error) {
			out, err := says(text)(ctx, r)
			out.ContentParts = []modelruntime.Part{{Text: text}, {Image: "data:image/webp;base64,QUJD"}}
			return out, err
		}
	}
	for name, one := range map[string]way{
		"one tool at a time": {func(w *world) *agentruntimev1.StartRequest {
			w.facts = still
			w.replies = []reply{byHistory(says("first", `read {}`), says("", `write {}`), says("done"))}
			w.tools["read"], w.tools["write"] = w.inTurn("x"), w.inTurn("y")
			return w.sandboxed(cloudSandbox)
		}, nothing, "done", false, "claimed step_start stream_start stream_end step_complete " +
			"step_start tool_start tool_end step_complete " +
			"step_start stream_start stream_end step_complete " +
			"step_start tool_start tool_end step_complete " +
			"step_start stream_start stream_end visible_output_end step_complete step_complete ended left"},
		"several tools at once": {func(w *world) *agentruntimev1.StartRequest {
			w.facts = still
			w.replies = []reply{byHistory(says("", `write {}`, `read {}`, `write {"path":"b"}`), says("done"))}
			w.tools["read"], w.tools["write"] = w.inTurn("x"), w.inTurn("y")
			return w.sandboxed(cloudSandbox)
		}, nothing, "done", true, "claimed step_start stream_start stream_end step_complete " +
			"step_start tool_start tool_start tool_start tool_end tool_end tool_end step_complete " +
			"step_start stream_start stream_end visible_output_end step_complete step_complete ended left"},
		"calls that are refused": {func(w *world) *agentruntimev1.StartRequest {
			w.replies = []reply{byHistory(says("", `nothing {}`, `read {}`), says("", `nothing {}`), says("done"))}
			w.tools["read"] = gives("x")
			return w.request()
		}, nothing, "done", false, "claimed step_start stream_start stream_end step_complete " +
			"step_start tool_start tool_end step_complete " +
			"step_start stream_start stream_end step_complete " +
			"step_start tool_end step_complete " +
			"step_start stream_start stream_end visible_output_end step_complete step_complete ended left"},
		"another turn": {func(w *world) *agentruntimev1.StartRequest {
			w.facts = still
			w.replies = []reply{byHistory(says("", `write {}`), says("done"))}
			w.tools["write"] = child(`{"threadId":"thd"}`)
			return w.sandboxed(cloudSandbox)
		}, func(w *world) {
			event(w, (*agentruntimev1.TurnEvent).GetParked)
			w.childSays(`{"status":"completed"}`)
		}, "done", false, "claimed step_start stream_start stream_end step_complete " +
			"step_start tool_start parked left claimed resumed tool_end step_complete " +
			"step_start stream_start stream_end visible_output_end step_complete step_complete ended left"},
		"a summary": {func(w *world) *agentruntimev1.StartRequest {
			r := w.long(byHistory(says("done")))
			// Something in the history can be withdrawn, so the host is asked.
			r.Context.MaterialsJson = strings.Replace(r.Context.MaterialsJson, `"messages":[`, `"messages":[`+
				`{"id":"r0","role":"assistant","content":"","createdAt":1767322000000,"updatedAt":1767322000000,"tools":[{"id":"c","identifier":"lobe-agent-documents","apiName":"readDocument","arguments":"{}","type":"builtin"}]},`+
				`{"id":"r1","role":"tool","content":"text","agentId":"a","parentId":"r0","createdAt":1767322000001,"updatedAt":1767322000001,"plugin":{"identifier":"lobe-agent-documents","apiName":"readDocument","arguments":"{\"id\":\"d1\"}"},"pluginState":{"id":"d1"},"tool_call_id":"c"},`, 1)
			w.exec(`INSERT INTO messages (id, role, content, user_id, topic_id, created_at) VALUES ('r0', 'assistant', '', 'u', 'tpc', now() - interval '2 hours'), ('r1', 'tool', 'text', 'u', 'tpc', now() - interval '2 hours')`)
			return r
		}, nothing, "done", false, "claimed step_start step_start compression_start compression_complete step_start stream_start stream_end visible_output_end step_complete step_complete ended left"},
		"images": {func(w *world) *agentruntimev1.StartRequest {
			w.replies = []reply{image("look")}
			return w.request()
		}, nothing, "done", false, "claimed step_start stream_start stream_end visible_output_end step_complete step_complete ended left"},
		"images of a reply that was stopped": {func(w *world) *agentruntimev1.StartRequest {
			w.replies = []reply{func(ctx context.Context, r *Request) (*modelruntime.Completion, error) {
				out, _ := image("loo")(ctx, r)
				w.stop()
				<-ctx.Done()
				return out, context.Cause(ctx)
			}}
			return w.request()
		}, nothing, "interrupted", false, "claimed step_start stream_start interrupted step_complete ended left"},
	} {
		t.Run(name, func(t *testing.T) {
			want, moments := newWorld(t).once(t, 0, one)
			t.Log(moments, "moments:", want)
			for cut := 1; cut <= moments; cut++ {
				t.Run(fmt.Sprint(cut), func(t *testing.T) {
					if got, _ := newWorld(t).once(t, cut, one); got != want {
						t.Fatalf("got  %s\nwant %s", got, want)
					}
				})
			}
		})
	}
}
