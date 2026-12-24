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
