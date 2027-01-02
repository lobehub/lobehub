package engine

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"testing"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

const contextReplay = `"input":{"contextReplay":{"actorId":"agt"},`

// The prompt does not show this document, but a tool names it.
func TestADocumentThatAToolNamedIsASource(t *testing.T) {
	const named = "docs_plan"
	for name, held := range map[string]object{
		"held by the agent":     js.Obj(named, []any{"bound", "of another agent"}),
		"held by nobody":        js.Obj(),
		"unknown to older host": nil,
	} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			w.held = held
			w.replies = []reply{says("", `read {}`), says("done")}
			w.tools["read"] = gives("the text of " + named)
			r := w.request()
			r.Context.MaterialsJson = strings.Replace(r.Context.MaterialsJson, `"input":{`,
				contextReplay+`"agentDocuments":[{"id":"bound","filename":"plan.md","policyLoad":"disabled"}],`, 1)
			w.start(r)
			w.engine()
			w.finished("done", "done")
			w.equal(fmt.Sprint(w.named), "[["+named+"]]")
			sources := map[string]string{}
			for id, snapshot := range w.snapshots {
				// The list of the tools is a source too.
				sources[id] = strings.NewReplacer("tool:files ", "", "tool:files", "").Replace(fmt.Sprint(snapshot.Get("sourceIds")))
				w.equal(snapshot.Get("injectedSourcesOnly"), true)
			}
			w.equal(len(sources), 2)
			delete(sources, "a1")
			for _, own := range sources {
				w.equal(own, map[bool]string{true: "[document:bound]", false: "[]"}[held.Has(named)])
			}
		})
	}
}

// Snapshots from when every document of the agent was a source.
func TestALongSnapshotIsReplacedByTheOneOfTheHost(t *testing.T) {
	snapshot := func(id string, rest ...any) object {
		return js.Obj("invocationId", id, "sessionKey", "p:m:agt:agent", "version", 1.0, "changes", []any{}, "system", []any{}, "toolDefinitions", js.Obj()).Assign(js.Obj(rest...))
	}
	long := snapshot("old", "sourceIds", []any{"document:shown", "document:never shown"})
	short := snapshot("old", "sourceIds", []any{"document:shown"}, "injectedSourcesOnly", true)
	for name, test := range map[string]struct {
		stored, given, used object
		fresh               bool
	}{
		"stored here, shortened there":  {stored: long, given: short, used: short},
		"written by the engine before":  {given: short, used: short},
		"already shortened":             {stored: short, given: long, used: short},
		"too short to be shortened yet": {stored: long, used: long},
		// The host did not see what is stored here, so it does not replace it.
		"given without a look at this one": {stored: long, given: short, used: long, fresh: true},
		"only the host has it":             {given: short, used: short, fresh: true},
	} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			// Losing it must not cost the history once it is no source.
			w.revoked = []string{"document:never shown"}
			w.replies = []reply{says("done")}
			r := w.request()
			r.Context.MaterialsJson = strings.Replace(strings.Replace(r.Context.MaterialsJson, `"input":{`, contextReplay, 1), `"messages":[`,
				`"messages":[{"id":"before","role":"user","content":"first","createdAt":1,"updatedAt":1},{"id":"old","role":"assistant","content":"yes","parentId":"before","createdAt":2,"updatedAt":2},`, 1)
			r.Context.Fresh = test.fresh
			if test.stored != nil {
				w.snapshots["old"] = test.stored
			}
			if test.given != nil {
				r.Context.SnapshotsJson = map[string]string{"old": string(js.Stringify(test.given))}
			}
			w.start(r)
			w.engine()
			w.finished("done", "done")
			w.equal(strings.Contains(w.sent(0), "first"), js.Truthy(test.used.Get("injectedSourcesOnly")))
			want := any(nil)
			if test.stored != nil {
				want = string(js.Stringify(test.used))
			}
			got := any(nil)
			if stored := w.snapshots["old"]; stored != nil {
				got = string(js.Stringify(stored))
			}
			w.equal(got, want)
		})
	}
}

// ofLibrary is what an answer recorded that knew of a library.
func ofLibrary(id string) object {
	return js.Obj("invocationId", id, "sessionKey", "p:m:agt:agent", "version", 1.0, "toolDefinitions", js.Obj(), "injectedSourcesOnly", true,
		"sourceIds", []any{"knowledgeBase:tea"}, "changes", []any{js.Obj("key", "KnowledgeInjector", "sourceIds", []any{"knowledgeBase:tea"},
			"messages", []any{js.Obj("id", "list", "role", "user", "content", "the list")})})
}

// What may be read is asked while a request is built, not each time it is sent.
func TestAccessLostAfterTheRequestWasBuilt(t *testing.T) {
	w := newWorld(t)
	w.quick = true
	w.tools["read"] = gives("text")
	var asked []int
	count := func() {
		w.mu.Lock()
		defer w.mu.Unlock()
		asked = append(asked, len(w.checked))
		w.revoked = []string{"knowledgeBase:tea"}
	}
	w.replies = []reply{func(ctx context.Context, r *Request) (*completion, error) {
		count()
		return gatewayLeaves(true, nil)(ctx, r)
	}, func(ctx context.Context, r *Request) (*completion, error) {
		count()
		return says("", `read {}`)(ctx, r)
	}, says("done")}
	w.start(withSources(w, w.billed()))
	w.engine()
	w.finished("done", "done")
	w.equal(len(w.requests), 3)
	w.equal(asked[1], asked[0])
	for i, shown := range []bool{true, true, false} {
		// The history that came from the source.
		w.equal(strings.Contains(w.sent(i), "first"), shown)
	}
}

func TestADeletedLibraryDoesNotCostTheConversation(t *testing.T) {
	const search = `,"tools":[{"id":"c","identifier":"builtin-knowledge-base","apiName":"searchKnowledgeBase","arguments":"{}","type":"builtin"}]`
	for name, test := range map[string]struct {
		calls   string
		deleted []string
		kept    bool
	}{
		"deleted":               {"", []string{"knowledgeBase:tea"}, true},
		"searched before":       {search, []string{"knowledgeBase:tea"}, false},
		"closed to the user":    {"", []string{}, false},
		"unknown to older host": {"", nil, false},
	} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			w.revoked, w.deleted = []string{"knowledgeBase:tea"}, test.deleted
			w.replies = []reply{says("", `read {}`), says("done")}
			w.tools["read"] = gives("text")
			r := w.request()
			r.Context.MaterialsJson = strings.Replace(strings.Replace(r.Context.MaterialsJson, `"input":{`, contextReplay, 1), `"messages":[`,
				`"messages":[{"id":"before","role":"user","content":"first","createdAt":1,"updatedAt":1},{"id":"old","role":"assistant","content":"yes","parentId":"before","createdAt":2,"updatedAt":2`+test.calls+`},`, 1)
			w.snapshots["old"] = ofLibrary("old")
			w.start(r)
			w.engine()
			w.finished("done", "done")
			for i := range 2 {
				w.equal(strings.Contains(w.sent(i), "first"), test.kept)
				w.equal(strings.Contains(w.sent(i), "the list"), false)
			}
			if test.kept {
				// What was deleted stays so.
				w.equal(len(w.lost), 1)
			}
			for id, snapshot := range w.snapshots {
				if id != "old" {
					w.equal(slices.Contains(list(snapshot.Get("sourceIds")), any("knowledgeBase:tea")), false)
				}
			}
		})
	}
}

// Otherwise a conversation with a deleted library would outgrow its model.
func TestAConversationWithADeletedLibraryIsSummarized(t *testing.T) {
	for name, deleted := range map[string][]string{"deleted": {"knowledgeBase:tea"}, "closed to the user": {}} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			w.revoked, w.deleted = []string{"knowledgeBase:tea"}, deleted
			summaries := 0
			r := w.long(func(ctx context.Context, r *Request) (*modelruntime.Completion, error) {
				if r.Summary {
					summaries++
					return says("they talked")(ctx, r)
				}
				return says("done")(ctx, r)
			})
			r.Context.MaterialsJson = strings.Replace(r.Context.MaterialsJson, `"input":{`, contextReplay, 1)
			w.snapshots["h01"] = ofLibrary("h01")
			w.start(r)
			w.engine()
			w.finished("done", "done")
			w.equal(summaries > 0, len(deleted) > 0)
		})
	}
}

// first is a turn after one answer, whose first request the engine builds itself.
func (w *world) first(fresh bool) *agentruntimev1.StartRequest {
	r := w.request()
	r.Context.Fresh = fresh
	r.Context.MaterialsJson = strings.Replace(strings.Replace(r.Context.MaterialsJson, `"input":{`, contextReplay, 1), `"messages":[`,
		`"messages":[{"id":"before","role":"user","content":"first","createdAt":1,"updatedAt":1},{"id":"old","role":"assistant","content":"yes","parentId":"before","createdAt":2,"updatedAt":2},`, 1)
	return r
}

// The host shortens what it reads itself. It does not read what is stored here
// when the engine builds the first request, so the engine asks it to.
func TestTheHostShortensALongSnapshotThatOnlyTheEngineRead(t *testing.T) {
	document := func(i int) string { return fmt.Sprintf("document:00000000-0000-4000-8000-%012d", i) }
	long := func(count int, rest ...any) object {
		ids := []any{"file:kept"}
		for i := range count {
			ids = append(ids, document(i))
		}
		return js.Obj("invocationId", "old", "sessionKey", "p:m:agt:agent", "version", 1.0, "toolDefinitions", js.Obj(), "sourceIds", ids,
			"changes", []any{js.Obj("key", "AgentDocumentContextInjector", "sourceIds", ids[1:], "messages", []any{})}).Assign(js.Obj(rest...))
	}
	never := document(7)
	for name, test := range map[string]struct {
		stored object
		fresh  bool
		// unused are the documents that no request can have shown, nil for a host
		// from before it was asked.
		unused []any
		asked  int
		kept   bool
	}{
		"from before only shown documents counted": {long(201), true, []any{never}, 1, true},
		"when all of them may have been shown":     {long(201), true, []any{}, 1, false},
		"with a host that does not know how":       {long(201), true, nil, 1, false},
		"when it is short":                         {long(200), true, []any{never}, 0, false},
		"when it was shortened":                    {long(201, "injectedSourcesOnly", true), true, []any{never}, 0, false},
		// Then the host has read it.
		"when the host built the request": {long(201), false, []any{never}, 0, false},
	} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			w.revoked, w.unused = []string{never}, test.unused
			w.replies = []reply{says("", `read {}`), says("done")}
			w.tools["read"] = gives("text")
			w.snapshots["old"] = test.stored
			w.start(w.first(test.fresh))
			w.engine()
			w.finished("done", "done")
			w.equal(len(w.shortened), test.asked)
			for i := range 2 {
				w.equal(strings.Contains(w.sent(i), "first"), test.kept)
			}
			if test.asked == 0 {
				return
			}
			w.equal(fmt.Sprint(w.shortened[0]), "[before old q a1]")
			after := w.snapshots["old"]
			w.equal(js.Truthy(after.Get("injectedSourcesOnly")), test.unused != nil)
			for _, ids := range [][]any{list(after.Get("sourceIds")), list(obj(list(after.Get("changes"))[0]).Get("sourceIds"))} {
				w.equal(slices.Contains(ids, any(never)), !test.kept)
				w.equal(slices.Contains(ids, any(document(8))), true)
			}
		})
	}
}

// The model answers with less than people see, and nothing else says why.
func TestAHistoryThatIsLeftOutIsLogged(t *testing.T) {
	for name, fresh := range map[string]bool{"built here": true, "built by the host, which logs it": false} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			w.revoked = []string{"file:secret-name"}
			w.replies = []reply{says("", `read {}`), says("done")}
			w.tools["read"] = gives("text")
			w.snapshots["old"] = js.Obj("invocationId", "old", "sessionKey", "p:m:agt:agent", "version", 1.0, "toolDefinitions", js.Obj(),
				"injectedSourcesOnly", true, "changes", []any{}, "sourceIds", []any{"file:secret-name", "file:open"})
			r := w.first(fresh)
			if !fresh {
				r.Context.FirstMessagesJson = `[{"role":"user","content":"hi"}]`
			}
			w.start(r)
			w.engine()
			w.finished("done", "done")
			w.equal(strings.Contains(w.sent(0), "first"), false)
			logged := w.logged("context replay invalidated")
			w.equal(len(logged), map[bool]int{true: 1, false: 0}[fresh])
			if fresh {
				w.equal(fmt.Sprint(logged[0]["sources"]), "map[file::1]")
				w.equal(logged[0]["event"], "history_reset")
				w.equal(logged[0]["invalidatedSnapshots"], 1.0)
			}
			w.equal(strings.Contains(w.lines.text.String(), "secret-name"), false)
		})
	}
}
