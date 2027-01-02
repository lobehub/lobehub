package engine

import (
	"context"
	"encoding/json"
	"reflect"
	"testing"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/pkg/agentruntime"
	"github.com/lobehub/lobehub/go/pkg/conversationflow"
	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

func TestImagesOfAReplyBecomeFiles(t *testing.T) {
	for name, stored := range map[string]bool{"stored": true, "no storage": false} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			w.noFiles = !stored
			w.replies = []reply{func(ctx context.Context, r *Request) (*modelruntime.Completion, error) {
				out, err := says("look")(ctx, r)
				out.ContentParts = []modelruntime.Part{{Text: "look"}, {Image: "data:image/webp;base64,QUJD"}, {Image: "https://elsewhere/x.png"}}
				return out, err
			}}
			w.start(w.request())
			w.engine()
			w.finished("done", "done")
			image := `https://files/QUJD`
			if stored {
				w.equal(len(w.images), 1)
				w.equal(w.images[0], "image/webp QUJD")
			} else {
				image = `data:image/webp;base64,QUJD`
			}
			w.is(`true`, `SELECT content LIKE '%"image":"`+image+`"%' AND content LIKE '%elsewhere/x.png%' FROM messages WHERE id = 'a1'`)
		})
	}
}

// A reply waits in the state while its images are stored. What another worker
// finds there has to be the whole reply.
func TestASavedReplyIsWhole(t *testing.T) {
	want := &modelruntime.Completion{
		Content: "a", Thinking: "b", ContentParts: []modelruntime.Part{{Text: "c"}, {Image: "d"}}, ReasoningParts: []modelruntime.Part{{Text: "e"}},
		ToolCalls: []*js.Object{js.Obj("id", "f")}, Usage: js.Obj("totalTokens", 1.0), UsageEstimated: true, Speed: js.Obj("tps", 2.0),
		Grounding: js.Obj("g", "h"), FinishReason: "stop", Reasoning: js.Obj("content", "b"), CacheSeconds: 300, AnswerFromThinking: true,
	}
	data, err := json.Marshal((*savedCompletion)(want))
	if err != nil {
		t.Fatal(err)
	}
	got := &savedCompletion{}
	if err = json.Unmarshal(data, got); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual((*modelruntime.Completion)(got), want) {
		t.Fatalf("got %+v\nwant %+v", got, want)
	}
}

// Whether a call leaves the directory of the agent is judged by the directory
// that is set for the agent. The device can work somewhere else.
func TestTheAgentsOwnDirectoryCounts(t *testing.T) {
	for materials, want := range map[string]string{`{}`: "", `{"policy":{"workingDirectory":"/set"}}`: "/set"} {
		p, err := newPlan(&agentruntimev1.StartRequest{
			Approval: &agentruntimev1.Approval{}, Context: &agentruntimev1.TurnContext{MaterialsJson: materials}, Toolset: &agentruntimev1.Toolset{Device: &agentruntimev1.Device{Id: "laptop", WorkingDirectory: "/work"}},
		}, nil, &amendment{})
		if err != nil {
			t.Fatal(err)
		}
		if got := p.policy().WorkingDirectory; got != want {
			t.Fatalf("%s: %q, want %q", materials, got, want)
		}
	}
}

func TestAnApprovalOutlivesTheNameOfATool(t *testing.T) {
	p, err := newPlan(&agentruntimev1.StartRequest{
		Approval: &agentruntimev1.Approval{Mode: "manual", AllowList: []string{"lobe-webhook/create"}},
		Context:  &agentruntimev1.TurnContext{MaterialsJson: `{"input":{"renamedTools":{"lobe-webhook":"builtin-webhook"}}}`},
		Toolset:  &agentruntimev1.Toolset{},
	}, nil, &amendment{})
	if err != nil {
		t.Fatal(err)
	}
	call := js.Obj("identifier", "builtin-webhook", "apiName", "create", "arguments", "{}")
	manifests := js.Obj("builtin-webhook", js.Obj("humanIntervention", "required"))
	if got, err := agentruntime.CheckApproval(call, manifests, p.policy()); err != nil || got.Verdict != agentruntime.Run {
		t.Fatalf("%+v, %v", got, err)
	}
}

// A row of an earlier turn changes in the history LobeHub sent.
func TestAnEarlierRowHasTheOrderOfTheDatabase(t *testing.T) {
	turn := &turn{talk: conversationflow.Transcript{Base: []any{js.Obj("id", "t0", "role", "tool", "content", "")}}}
	turn.freshChange()
	turn.settleRow("t0", js.Obj("content", "a\x00b", "pluginState", js.Obj("value", 1.0, "id", js.Obj("bb", 1.0, "a", 2.0))))
	want := `{"id":"t0","role":"tool","content":"ab","pluginState":{"id":{"a":2,"bb":1},"value":1}}`
	if got := string(js.Stringify(turn.talk.Base[0])); got != want {
		t.Fatalf("got  %s\nwant %s", got, want)
	}
	if saved := string(turn.change.Set[fixPrefix+"00000000"]); saved != `{"id":"t0","change":{"content":"ab","pluginState":{"id":{"a":2,"bb":1},"value":1}}}` {
		t.Fatal(saved)
	}
}
