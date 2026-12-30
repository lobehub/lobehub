package agentruntime

import (
	"testing"

	"github.com/lobehub/lobehub/go/pkg/js"
)

func orNull(o *js.Object) any {
	if o == nil {
		return nil
	}
	return o
}

func TestMessages(t *testing.T) {
	compare(t, "messages", map[string]answer{
		"todos":          func(in *js.Object) (any, error) { return orNull(LatestTodos(messagesOf(in), testNow)), nil },
		"normalizeTodos": func(in *js.Object) (any, error) { return orNull(NormalizeTodos(in.Get("value"), testNow)), nil },
		"activations": func(in *js.Object) (any, error) {
			return list(ActivatedSkills(messagesOf(in))), nil
		},
		"streaks": func(in *js.Object) (any, error) {
			calls, out := array(in.Get("calls")), []any{}
			streaks := TodoStreaks(calls, messagesOf(in))
			for _, call := range calls {
				if streak, ok := streaks[js.String(get(call, "id"))]; ok {
					out = append(out, float64(streak))
				} else {
					out = append(out, nil)
				}
			}
			return out, nil
		},
		"discovery": func(in *js.Object) (any, error) {
			shown, seen := []any{}, new(Discoveries)
			for _, result := range array(in.Get("results")) {
				shown = append(shown, seen.Show(js.AsObject(result), in.Get("blocked") == true, in.Get("skillsTool") == true))
			}
			return shown, nil
		},
		"unlock": func(in *js.Object) (any, error) {
			var results []ToolDone
			for _, item := range array(in.Get("results")) {
				results = append(results, ToolDone{js.AsObject(get(item, "call")), js.AsObject(get(item, "result"))})
			}
			activated, discovered := Unlock(js.AsObject(in.Get("state")), results, 7)
			return js.Obj("activated", list(activated), "discovered", orNull(discovered)), nil
		},
		"row": func(in *js.Object) (any, error) {
			return ToolRow(js.AsObject(in.Get("call")), js.AsObject(in.Get("result")), in.Get("refused") == true), nil
		},
		"event": func(in *js.Object) (any, error) { return EventResult(in), nil },
		"refused": func(in *js.Object) (any, error) {
			step := Step{Reason: "why", Text: js.AsString(in.Get("text")), TextByCall: map[string]string{}}
			for id, own := range js.AsObject(in.Get("own")).All() {
				step.TextByCall[id] = js.AsString(own)
			}
			var note any
			if content, ok := NotedReply(js.AsObject(in.Get("reply")), js.AsString(in.Get("note"))); ok {
				note = content
			}
			result, row := RefusedResult(step, js.AsObject(in.Get("call")))
			return js.Obj("note", note, "result", result, "row", row), nil
		},
		"aborted": func(in *js.Object) (any, error) { return AbortedRow(in), nil },
	})
}
