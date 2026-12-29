package contextengine

import (
	"testing"

	"github.com/lobehub/lobehub/go/agent/js"
)

// The document an agent may no longer read by itself is still open to it
// through a knowledge base, whichever tool reads it there.
func TestAReadThroughAKnowledgeBaseIsJudgedAsOne(t *testing.T) {
	withheld := func(state any, reads object) bool {
		r := newRevocations([]any{reads}, nil)
		return r.forAgent("").replacement("lobe-agent-documents", "readDocument", `{"id":"docs_kb"}`, state) != ""
	}
	own := js.Obj("agentDocumentReadIds", []any{"docs_kb"}, "documentIds", []any{})
	gone := js.Obj("documentIds", []any{"docs_kb"})
	library := js.Obj("source", "library")
	for _, c := range []struct {
		state any
		reads object
		want  bool
	}{{nil, own, true}, {library, own, false}, {library, gone, true}, {nil, gone, true}} {
		if got := withheld(c.state, c.reads); got != c.want {
			t.Errorf("%v with %v is withheld: %v", string(js.Stringify(c.state)), string(js.Stringify(c.reads)), got)
		}
	}
}

// An id that was copied wrong belongs to no document. The one that was read
// instead stays checked.
func TestAMiscopiedIDIsNotADeletedDocument(t *testing.T) {
	for _, c := range []struct {
		state any
		gone  string
		want  bool
	}{
		{js.Obj("id", "docs_typo", "notFound", true), "docs_typo", false},
		{js.Obj("id", "docs_typo", "notFound", "yes"), "docs_typo", true},
		{js.Obj("id", "docs_right", "requestedId", "docs_typo"), "docs_typo", false},
		{js.Obj("id", "docs_right", "requestedId", "docs_typo"), "docs_right", true},
		{js.Obj("requestedId", "docs_typo"), "docs_typo", true},
		{js.Obj("id", "docs_typo", "requestedId", "docs_typo"), "docs_typo", true},
	} {
		r := newRevocations([]any{js.Obj("documentIds", []any{c.gone})}, nil)
		note := r.forAgent("").replacement("lobe-agent-documents", "readDocument", `{"id":"docs_typo"}`, c.state)
		if got := note != ""; got != c.want {
			t.Errorf("%s without %s is withheld: %v", js.Stringify(c.state), c.gone, got)
		}
	}
}
