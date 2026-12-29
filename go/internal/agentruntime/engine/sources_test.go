package engine

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"testing"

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
	for name, test := range map[string]struct{ stored, given, used object }{
		"stored here, shortened there":  {long, short, short},
		"written by the engine before":  {nil, short, short},
		"already shortened":             {short, long, short},
		"too short to be shortened yet": {long, nil, long},
	} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			// Losing it must not cost the history once it is no source.
			w.revoked = []string{"document:never shown"}
			w.replies = []reply{says("done")}
			r := w.request()
			r.Context.MaterialsJson = strings.Replace(strings.Replace(r.Context.MaterialsJson, `"input":{`, contextReplay, 1), `"messages":[`,
				`"messages":[{"id":"before","role":"user","content":"first","createdAt":1,"updatedAt":1},{"id":"old","role":"assistant","content":"yes","parentId":"before","createdAt":2,"updatedAt":2},`, 1)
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
