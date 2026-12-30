package engine

import (
	"context"
	"fmt"
	"strings"
	"sync"
	"testing"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

// live is a turn of a host that says what can change without a call.
func (w *world) live(prompt, input string) *agentruntimev1.StartRequest {
	r := w.request()
	r.Context.MaterialsJson = strings.Replace(r.Context.MaterialsJson, `{"input":{`,
		`{"lookup":{},"live":{"always":[],"variables":["topic_title","username"]},"input":{`+input, 1)
	r.Context.MaterialsJson = strings.Replace(r.Context.MaterialsJson, "Be brief.", prompt, 1)
	return r
}

// factsOf are the facts of a question.
func factsOf(question object) string {
	return string(js.Stringify(question.Get("facts")))
}

// Whatever the model does not see is nobody's business before a request.
func TestOnlyWhatTheRequestShowsIsAskedFor(t *testing.T) {
	const quiet = `"additionalVariables":{"topic_title":"Old"},"agentDocuments":[{"id":"d","filename":"a.md","policyLoad":"progressive"}],"agentManagementContext":{"availableAgents":[],"currentAgent":{"id":"a"}},"planTodo":{"todos":{"items":[]}},"workspaceContext":{},`
	for name, one := range map[string]struct {
		prompt, input string
		change        func(*agentruntimev1.StartRequest)
		want          string
	}{
		"nothing":              {"Be brief.", quiet, nil, ""},
		"another placeholder":  {"It is {{date}}.", quiet, nil, ""},
		"a placeholder":        {"About {{topic_title}}.", quiet, nil, `["additionalVariables"]`},
		"the language":         {"Be brief.", `"contextReplay":{"actorId":"u","runtimeContext":{"replyLanguage":"de"}},`, nil, `["additionalVariables"]`},
		"the accounts":         {"Be brief.", `"agentAccountContext":{"accounts":[{"id":"x"}]},`, nil, `["agentAccountContext"]`},
		"an agent being built": {"Be brief.", `"agentBuilderContext":{"meta":{"title":"A"}},`, nil, `["agentBuilderContext"]`},
		"a group being built":  {"Be brief.", `"groupAgentBuilderContext":{"meta":{"title":"G"}},`, nil, `["groupAgentBuilderContext"]`},
		"the other agents":     {"Be brief.", `"agentManagementContext":{"availableAgents":[{"id":"b","title":"B"}]},`, nil, `["agentManagementContext"]`},
		"documents":            {"Be brief.", `"agentDocuments":[{"id":"d","filename":"a.md","content":"text","policyLoad":"always"}],`, nil, `["agentDocuments"]`},
		"the plan":             {"Be brief.", `"planTodo":{"plan":{"goal":"g","description":"d"}},`, nil, `["planTodo"]`},
		"the workspace":        {"Be brief.", `"workspaceContext":{"workspace":{"id":"w","name":"W"}},`, nil, `["workspaceContext"]`},
		"what the host insists on": {"Be brief.", quiet, func(r *agentruntimev1.StartRequest) {
			r.Context.MaterialsJson = strings.Replace(r.Context.MaterialsJson, `"always":[]`, `"always":["additionalContexts"]`, 1)
		}, `["additionalContexts"]`},
		"a host that does not know": {"About {{topic_title}}.", quiet, func(r *agentruntimev1.StartRequest) {
			r.Context.MaterialsJson = strings.Replace(r.Context.MaterialsJson, `"live":`, `"unknown":`, 1)
		}, ""},
	} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			w.facts = func(object) (object, error) { return nil, nil }
			w.replies = []reply{says("done")}
			r := w.live(one.prompt, one.input)
			if one.change != nil {
				one.change(r)
			}
			w.start(r)
			w.engine()
			w.finished("done", "done")
			if one.want == "" {
				w.equal(len(w.looked), 0)
				return
			}
			w.equal(len(w.looked), 1)
			w.equal(factsOf(w.looked[0]), one.want)
		})
	}
}

// The question has what the host would otherwise read the conversation for.
func TestTheQuestionNamesWhatTheConversationRefersTo(t *testing.T) {
	const read = `{"id":"r","role":"tool","content":"text","agentId":"a","plugin":{"identifier":"lobe-agent-documents","apiName":"readDocument","arguments":"{\"id\":\"d1\"}"},"pluginState":{"id":"d1"},"tool_call_id":"c"},`
	for name, one := range map[string]struct {
		earlier, last, input, want string
	}{
		"a topic":            {"", `see <refer_topic name=\"T\" id=\"t1\" />`, "", `["topicReferences"] [{"content":"see <refer_topic name=\"T\" id=\"t1\" />","role":"user"}]`},
		"an escaped name":    {"", `see <refer\\_document id=\"d2\" />`, "", `["documentReferences"] [{"content":"see <refer\\_document id=\"d2\" />","role":"user"}]`},
		"an earlier message": {`{"id":"p","role":"user","content":"<refer_topic id=\"t1\" />"},`, "hi", "", `["topicReferences"] [{"content":"<refer_topic id=\"t1\" />","role":"user"},{"content":"hi","role":"user"}]`},
		"an earlier message that is replayed": {`{"id":"p","role":"user","content":"<refer_topic id=\"t1\" />"},`, "hi",
			`"contextReplay":{"actorId":"u"},`, ""},
		"a document that was read": {read, "hi", "", `["revokedDocumentReads"] [{"documentId":"d1","agentId":"a"}]`},
	} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			w.facts = func(object) (object, error) { return nil, nil }
			w.replies = []reply{says("done")}
			r := w.live("Be brief.", one.input)
			r.Context.MaterialsJson = strings.Replace(r.Context.MaterialsJson, `"messages":[`, `"messages":[`+one.earlier, 1)
			r.Context.MaterialsJson = strings.Replace(r.Context.MaterialsJson, `"content":"hi","createdAt"`, `"content":"`+one.last+`","createdAt"`, 1)
			w.start(r)
			w.engine()
			w.finished("done", "done")
			if one.want == "" {
				w.equal(len(w.looked), 0)
				return
			}
			w.equal(len(w.looked), 1)
			more := w.looked[0].Get("referring")
			if w.looked[0].Has("documentReads") {
				more = w.looked[0].Get("documentReads")
			}
			w.equal(factsOf(w.looked[0])+" "+string(js.Stringify(more)), one.want)
		})
	}
}

// Such as a title that the user changes while the turn runs.
func TestWhatTheRequestShowsIsUpToDate(t *testing.T) {
	w := newWorld(t)
	w.facts = func(object) (object, error) {
		return js.Obj("input", js.Obj("additionalVariables", js.Obj("topic_title", fmt.Sprint("Title ", len(w.looked))))), nil
	}
	w.replies = []reply{says("", `nothing {}`), says("done")}
	w.start(w.live("About {{topic_title}}.", `"additionalVariables":{"topic_title":"Old"},`))
	w.engine()
	w.finished("done", "done")
	// The first one asks once it found the placeholder, the next one before.
	w.equal(len(w.looked), 2)
	for i := range 2 {
		if text := fmt.Sprint("About Title ", i+1); !strings.Contains(w.whole(i), text) {
			t.Fatalf("request %d lacks %q: %s", i, text, w.whole(i))
		}
	}
}

// The instructions of a skill can be the first to have a placeholder.
func TestAPlaceholderThatComesWithAResult(t *testing.T) {
	w := newWorld(t)
	w.facts = func(object) (object, error) {
		return js.Obj("input", js.Obj("additionalVariables", js.Obj("topic_title", "New"))), nil
	}
	w.tools["activateSkill"] = gives("This is {{topic_title}}.")
	activates := func(ctx context.Context, r *Request) (*modelruntime.Completion, error) {
		c, err := says("", `activateSkill {"name":"a"}`)(ctx, r)
		obj(obj(c.ToolCalls[0]).Get("function")).Set("name", "lobe-skills____activateSkill____builtin")
		return c, err
	}
	w.replies = []reply{activates, says("", `nothing {}`), says("done")}
	r := w.live("Be brief.", `"additionalVariables":{"topic_title":"Old"},`)
	rename := strings.NewReplacer("files", "lobe-skills", "read", "activateSkill")
	r.Toolset.Tools[0].Identifier, r.Toolset.EnabledIds[0] = "lobe-skills", "lobe-skills"
	r.Toolset.Tools[0].ManifestJson = rename.Replace(r.Toolset.Tools[0].ManifestJson)
	r.Toolset.DefinitionsJson = rename.Replace(r.Toolset.DefinitionsJson)
	w.start(r)
	w.engine()
	w.finished("done", "done")
	w.equal(len(w.looked), 2)
	w.equal(strings.Contains(w.whole(1), "This is New."), true)
	w.equal(strings.Contains(w.whole(2), "This is New."), true)
}

// What is gone, or was not found once, can come back. Another worker knows that.
func TestAFactThatWasShownIsAskedForAgain(t *testing.T) {
	w := newWorld(t)
	w.facts = func(object) (object, error) {
		if len(w.looked) == 1 {
			return js.Obj("input", js.Obj("workspaceContext", nil)), nil
		}
		return js.Obj("input", js.Obj("workspaceContext", js.Obj("workspace", js.Obj("id", "w", "slug", "renamed")))), nil
	}
	started := make(chan struct{}, 2)
	var once sync.Once
	w.tools["read"] = func(ctx context.Context, r *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
		wait := false
		once.Do(func() { wait = true })
		if wait {
			started <- struct{}{}
			<-ctx.Done()
			return ctx.Err()
		}
		return gives("x")(ctx, r, receive)
	}
	w.replies = []reply{says("", `read {}`), says("done")}
	w.start(w.live("Be brief.", `"workspaceContext":{"workspace":{"id":"w","slug":"team"}},`))
	_, kill := w.engine()
	<-started
	kill()
	w.engine()
	w.finished("done", "done")
	w.equal(len(w.looked), 2)
	w.equal(strings.Contains(w.whole(0), "renamed"), false)
	w.equal(strings.Contains(w.whole(1), "/renamed/"), true)
}
