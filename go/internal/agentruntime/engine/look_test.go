package engine

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

const lookup = `{"lookup":{},"sandbox":{"variables":{"sandbox_enabled":"true","sandbox_uploaded_files":"none"},"snapshot":"first"},`

// sandboxed is a turn whose tools are the ones named and work in the sandbox.
// The instructions show what the request tells of it.
func (w *world) sandboxed(tool string) *agentruntimev1.StartRequest {
	r := w.request()
	r.Toolset.Tools = append(r.Toolset.Tools, &agentruntimev1.Tool{Identifier: tool, Source: "builtin", Executor: "server",
		ManifestJson: `{"identifier":"` + tool + `","meta":{},"type":"builtin","api":[{"name":"run","description":"Runs","parameters":{"type":"object","properties":{}}}]}`})
	r.Toolset.EnabledIds = append(r.Toolset.EnabledIds, tool)
	r.Toolset.DefinitionsJson = strings.Replace(r.Toolset.DefinitionsJson, "[", `[{"type":"function","function":{"name":"`+tool+`____run____builtin","description":"Runs","parameters":{"type":"object","properties":{}}}},`, 1)
	r.Context.MaterialsJson = strings.Replace(r.Context.MaterialsJson, "{", lookup, 1)
	r.Context.MaterialsJson = strings.Replace(r.Context.MaterialsJson, "Be brief.", "Files: {{sandbox_uploaded_files}}, {{sandbox_enabled}}.", 1)
	return r
}

// whole is a request with everything that was added to its messages.
func (w *world) whole(n int) string {
	return string(js.Stringify(w.requests[n].Payload.Get("messages")))
}

// counts answers each question with another list of files.
func (w *world) counts(question object) (object, error) {
	text := fmt.Sprint("list ", len(w.looked))
	return js.Obj("sandbox", js.Obj(
		"variables", js.Obj("sandbox_uploaded_files", text), "snapshot", text, "changes", js.Obj("q", "since "+text),
		"tail", js.Obj("content", js.Obj("text", "now "+text, "type", "text"), "placement", "virtual_tail", "wrapper", js.Obj("tag", "sandbox_changes")),
	)), nil
}

// The sandbox changes without a call of the turn, so each request asks for it.
func TestTheSandboxIsLookedAtBeforeEveryRequest(t *testing.T) {
	for _, tool := range []string{cloudSandbox, skillsTool} {
		t.Run(tool, func(t *testing.T) {
			w := newWorld(t)
			w.facts = w.counts
			// The host never sees this call.
			w.replies = []reply{says("", `nothing {}`), says("done")}
			w.start(w.sandboxed(tool))
			w.engine()
			w.finished("done", "done")
			w.equal(len(w.looked), 2)
			w.equal(obj(w.looked[0].Get("sandbox")).Get("snapshot"), "first")
			w.equal(obj(w.looked[1].Get("sandbox")).Get("snapshot"), "list 1")
			w.equal(string(js.Stringify(w.looked[0].Without("sandbox"))),
				`{"enabledToolIds":["files","`+tool+`"],"messages":[{"id":"q","role":"user","createdAt":1767323045000}],"visibleMessageIds":["q"]}`)
			for i := range 2 {
				asked, text := w.whole(i), fmt.Sprint("list ", i+1)
				for _, told := range []string{fmt.Sprintf("Files: %s, %t.", text, tool == cloudSandbox), "since " + text, "now " + text} {
					if !strings.Contains(asked, told) {
						t.Fatalf("request %d lacks %q: %s", i, told, asked)
					}
				}
			}
		})
	}
}

// A message that is not stored has no ID to ask with.
func TestTheSandboxIsLookedAtBesidesAnInstructionThatIsNotStored(t *testing.T) {
	w := newWorld(t)
	w.facts = w.counts
	w.replies = []reply{says("", `nothing {}`), says("done")}
	w.start(instructed(w.sandboxed(cloudSandbox)))
	w.engine()
	w.finished("done", "done")
	w.equal(len(w.looked), 2)
	for _, looked := range w.looked {
		w.equal(string(js.Stringify(looked.Without("sandbox", "enabledToolIds"))),
			`{"messages":[{"id":"q","role":"user","createdAt":1767323045000},{"role":"user"}],"visibleMessageIds":["q"]}`)
	}
}

// The previous engine did not look, so neither may this one ask.
func TestNobodyLooksWhereThePreviousEngineDidNot(t *testing.T) {
	never := func(object) (object, error) { return nil, errors.New("asked") }
	run := func(name string, sandboxed bool, tool string, change func(*agentruntimev1.StartRequest)) {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			w.facts = never
			w.replies = []reply{says("", `nothing {}`), says("done")}
			r := w.sandboxed(tool)
			change(r)
			w.start(r)
			w.engine()
			w.finished("done", "done")
			w.equal(len(w.looked), 0)
			if !sandboxed && !strings.Contains(w.sent(1), "Files: , false") {
				t.Fatal(w.sent(1))
			}
		})
	}
	run("without a tool for the sandbox", false, "other", func(*agentruntimev1.StartRequest) {})
	run("with skills that run on the device", false, skillsTool, func(r *agentruntimev1.StartRequest) {
		r.Toolset.Device = &agentruntimev1.Device{Id: "laptop"}
	})
	run("for a host that does not offer it", true, cloudSandbox, func(r *agentruntimev1.StartRequest) {
		r.Context.MaterialsJson = strings.Replace(r.Context.MaterialsJson, `"lookup":{},`, "", 1)
	})
}

// The last request of a run that has to finish offers no tools.
func TestALastRequestTellsNothingOfTheSandbox(t *testing.T) {
	w := newWorld(t)
	w.facts = w.counts
	w.replies = []reply{says("", `nothing {}`), says("done")}
	r := w.sandboxed(cloudSandbox)
	r.Limits = &agentruntimev1.TurnLimits{MaxSteps: 2}
	w.start(r)
	w.engine()
	w.finished("done", "done")
	w.equal(len(w.looked), 1)
	last := w.whole(1)
	_, since, _ := strings.Cut(last, "Tool call rejected")
	if !strings.Contains(last, "Files: , false") || since == "" || strings.Contains(since, "list 1") {
		t.Fatal(last)
	}
}

// The host assembled the first request itself just now.
func TestTheFirstRequestOfTheHostIsNotLookedAtAgain(t *testing.T) {
	w := newWorld(t)
	w.facts = w.counts
	w.replies = []reply{says("", `nothing {}`), says("done")}
	r := w.sandboxed(cloudSandbox)
	r.Context.FirstMessagesJson = `[{"role":"user","content":"hi there"}]`
	w.start(r)
	w.engine()
	w.finished("done", "done")
	w.equal(len(w.looked), 1)
	w.equal(strings.Contains(w.sent(0), "hi there"), true)
}

// It collected the materials just now, and leaves the first request to the engine.
func TestFreshMaterialsAreNotLookedAtAgain(t *testing.T) {
	for name, one := range map[string]struct {
		fresh  bool
		looked int
	}{
		"collected for this start": {true, 1},
		// As a worker from before the field reads it.
		"of unknown age": {false, 2},
	} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			w.facts = w.counts
			w.replies = []reply{says("", `nothing {}`), says("done")}
			r := w.sandboxed(cloudSandbox)
			r.Context.Fresh = one.fresh
			w.start(r)
			w.engine()
			w.finished("done", "done")
			w.equal(len(w.looked), one.looked)
			files := map[bool]string{true: "none", false: "list 1"}[one.fresh]
			w.equal(strings.Contains(w.sent(0), "Files: "+files+", true."), true)
		})
	}
}

// Another model needs other materials, and what the user adds needs newer ones.
func TestFreshMaterialsAreOnlyForTheRequestTheyWereCollectedFor(t *testing.T) {
	w := newWorld(t)
	w.facts = w.counts
	w.replies = []reply{says("done")}
	r := w.sandboxed(cloudSandbox)
	r.Context.Fresh = true
	w.start(r)
	w.signal("s", choose("m2"))
	w.engine()
	w.finished("done", "done")
	w.equal(w.requests[0].Route.GetModel(), "m2")
	w.equal(len(w.looked), 1)
}

func TestAHostThatCannotLook(t *testing.T) {
	for name, one := range map[string]struct {
		err   error
		asked int
		files string
	}{
		"for a moment": {connect.NewError(connect.CodeUnavailable, errors.New("away")), 3, "list 3"},
		"at all":       {connect.NewError(connect.CodeInvalidArgument, errors.New("no")), 2, "none"},
	} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			w.facts = func(question object) (object, error) {
				if one.asked == 2 || len(w.looked) == 2 {
					return nil, one.err
				}
				return w.counts(question)
			}
			w.replies = []reply{says("", `nothing {}`), says("done")}
			w.start(w.sandboxed(cloudSandbox))
			w.engine()
			w.finished("done", "done")
			w.equal(len(w.looked), one.asked)
			w.equal(strings.Contains(w.sent(1), "Files: "+one.files), true)
		})
	}
}

// The next worker goes on from what the dead one was told. The request stays the
// one that may have reached the model already.
func TestAnotherWorkerLooksAgain(t *testing.T) {
	w := newWorld(t)
	w.facts = w.counts
	started := make(chan struct{}, 2)
	w.replies = []reply{func(ctx context.Context, _ *Request) (*modelruntime.Completion, error) {
		started <- struct{}{}
		<-ctx.Done()
		return nil, ctx.Err()
	}, says("done")}
	w.start(w.sandboxed(cloudSandbox))
	_, kill := w.engine()
	<-started
	kill()
	w.engine()
	w.finished("done", "done")
	w.equal(len(w.looked), 2)
	w.equal(obj(w.looked[1].Get("sandbox")).Get("snapshot"), "list 1")
	w.equal(w.sent(1), w.sent(0))
}

// After a summary the previous engine listed documents and skills anew.
func TestASummaryBringsNewLists(t *testing.T) {
	w := newWorld(t)
	w.facts = func(question object) (object, error) {
		if question.Get("relist") == nil || js.IsUndefined(question.Get("relist")) {
			return nil, nil
		}
		group := obj(list(question.Get("messages"))[0])
		return js.Obj("lookup", js.Obj("compressionId", group.Get("id")), "input", js.Obj("skillsConfig", nil)), nil
	}
	r := w.long(func(ctx context.Context, r *Request) (*modelruntime.Completion, error) {
		if r.Summary {
			return says("they talked")(ctx, r)
		}
		return says("done")(ctx, r)
	})
	r.Context.MaterialsJson = strings.Replace(r.Context.MaterialsJson, `{"input":{`,
		`{"lookup":{},"input":{"skillsConfig":{"enabledSkills":[{"identifier":"a","activated":true,"content":"text"},{"identifier":"b"}]},`, 1)
	w.start(r)
	w.engine()
	w.finished("done", "done")
	w.equal(len(w.looked), 1)
	w.equal(string(js.Stringify(w.looked[0].Get("relist"))),
		`{"activatedSkills":[{"identifier":"a","activated":true,"content":"text"}],"agentMode":true}`)
	w.equal(obj(list(w.looked[0].Get("messages"))[0]).Get("role"), "compressedGroup")
}

// Which files of the agent a group may see can change without a call of the turn.
func TestAFileHiddenFromTheConversationIsNotSent(t *testing.T) {
	w := newWorld(t)
	w.facts = func(object) (object, error) {
		hidden := [][]any{{"one", "two"}, {"one"}, {}}[len(w.looked)-1]
		return js.Obj("input", js.Obj("hiddenFiles", hidden)), nil
	}
	w.replies = []reply{says("", `nothing {}`), says("", `nothing {}`), says("done")}
	r := w.request()
	r.Context.MaterialsJson = strings.Replace(r.Context.MaterialsJson, "{", `{"lookup":{},"live":{"always":["hiddenFiles"]},`, 1)
	r.Context.MaterialsJson = strings.Replace(r.Context.MaterialsJson, `"input":{`, `"input":{"hiddenFiles":["one"],"knowledge":{"fileContents":[`+
		`{"content":"Secret one","fileId":"one","filename":"one.txt"},{"content":"Secret two","fileId":"two","filename":"two.txt"}]},`, 1)
	w.start(r)
	w.engine()
	w.finished("done", "done")
	w.equal(len(w.looked), 3)
	for i, want := range [][2]bool{{false, false}, {false, true}, {true, true}} {
		asked := w.whole(i)
		w.equal([2]bool{strings.Contains(asked, "Secret one"), strings.Contains(asked, "Secret two")}, want)
	}
}

// A model sees no clock, so a run in a Channel is told when the person has
// waited for a while.
func TestARunInAChannelIsRemindedToPost(t *testing.T) {
	const reminder = "heard nothing from you for over 5 minutes"
	for name, one := range map[string]struct {
		materials string
		call      string
		want      []bool
	}{
		"silent":           {`{"channelRun":{"startedAt":"%s"},`, `{"content":"hi"}`, []bool{true, true}},
		"posted an update": {`{"channelRun":{"startedAt":"%s"},`, `{"content":"hi","progress":"update"}`, []bool{true, false}},
		"not in a Channel": {`{"at":"%s",`, `{"content":"hi"}`, []bool{false, false}},
	} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			w.replies = []reply{func(ctx context.Context, r *Request) (*modelruntime.Completion, error) {
				c, err := says("", `post `+one.call)(ctx, r)
				obj(obj(c.ToolCalls[0]).Get("function")).Set("name", "lobe-channel____postMessage____builtin")
				return c, err
			}, says("done")}
			r := w.request()
			r.Toolset.Tools = append(r.Toolset.Tools, &agentruntimev1.Tool{Identifier: channelTool, Source: "builtin", Executor: "server",
				ManifestJson: `{"identifier":"lobe-channel","meta":{},"type":"builtin","api":[{"name":"postMessage","description":"Posts","parameters":{"type":"object","properties":{"content":{"type":"string"},"progress":{"type":"string"}}}}]}`})
			r.Toolset.EnabledIds = append(r.Toolset.EnabledIds, channelTool)
			r.Toolset.DefinitionsJson = strings.Replace(r.Toolset.DefinitionsJson, "[", `[{"type":"function","function":{"name":"lobe-channel____postMessage____builtin","description":"Posts","parameters":{"type":"object","properties":{"content":{"type":"string"},"progress":{"type":"string"}}}}},`, 1)
			r.Context.MaterialsJson = strings.Replace(r.Context.MaterialsJson, "{", fmt.Sprintf(one.materials, isoTime(time.Now().Add(-6*time.Minute))), 1)
			w.start(r)
			w.engine()
			w.finished("done", "done")
			for i, want := range one.want {
				// What an earlier request said stays, and is taken back at the end.
				asked := w.whole(i)
				if got := strings.Contains(asked, reminder) && !strings.Contains(asked, `source=\"RuntimeAdditionalContextProvider\" cleared=\"true\"`); got != want {
					t.Errorf("request %d is reminded: %t, want %t: %s", i, got, want, asked)
				}
			}
		})
	}
}

// A turn can wait before a worker takes it. The first request then names the time
// it is sent at, as one of the previous engine does.
func TestTheFirstRequestThatIsBuiltHereNamesTheTimeItIsSentAt(t *testing.T) {
	w := newWorld(t)
	w.replies = []reply{says("done")}
	r := w.request()
	r.Context.FirstMessagesJson, r.Context.Fresh = "", true
	r.Context.MaterialsJson = strings.Replace(r.Context.MaterialsJson, `"systemRole":"Be brief."`, `"systemRole":"At {{timestamp}}."`, 1)
	w.start(r)
	time.Sleep(20 * time.Millisecond)
	taken := time.Now().UnixMilli()
	w.engine()
	w.finished("done", "done")
	said := regexp.MustCompile(`At (\d+)\.`).FindStringSubmatch(w.sent(0))
	if said == nil {
		t.Fatal(w.sent(0))
	}
	at, err := strconv.ParseInt(said[1], 10, 64)
	w.ok(err)
	if at < taken {
		t.Fatalf("named %d, taken at %d", at, taken)
	}
}
