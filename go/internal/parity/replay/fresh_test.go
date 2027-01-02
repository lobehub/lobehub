package replay

import (
	"fmt"
	"slices"
	"strings"
	"testing"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/pkg/js"
)

// continued is a turn of two requests that follows an earlier answer. That
// answer has a snapshot, which names count documents of the agent.
func continued(count int, more string, snapshot ...any) *js.Object {
	input := recording(round("a1", 0, says("", `read c1 {}`), strings.TrimPrefix(more+","+results(gives("c1", "t1", "text")), ",")), round("a2", 2, says("done"), ""))
	sources := []any{"file:open"}
	for i := range count {
		sources = append(sources, document(i))
	}
	context := at(input, "start.context.materialsJson.input")
	own, _ := js.AsArray(context.Get("messages"))
	context.Set("messages", append([]any{
		js.Obj("id", "q0", "role", "user", "content", "before", "createdAt", 1767323000000.0, "updatedAt", 1767323000000.0),
		js.Obj("id", "a0", "role", "assistant", "content", "first", "createdAt", 1767323001000.0, "updatedAt", 1767323001000.0),
	}, own...))
	context.Set("contextReplay", js.Obj("invocationId", "a1", "sessionKey", "p:m"))
	return input.Set("snapshots", js.Obj("a0", js.Obj("invocationId", "a0", "sessionKey", "p:m", "version", 1.0, "toolDefinitions", js.Obj(), "sourceIds", sources,
		"changes", []any{js.Obj("key", "AgentDocumentContextInjector", "sourceIds", sources[1:], "messages", []any{})}).Assign(js.Obj(snapshot...))))
}

func document(i int) string { return fmt.Sprintf("document:00000000-0000-4000-8000-%012d", i) }

// sent is what a turn asked, without what differs between two replays.
func sent(out output) string {
	var all []string
	for _, request := range out.requests {
		all = append(all, string(js.Stringify(request)))
	}
	return strings.Join(all, "\n")
}

func TestAFreshStartGivesTheSameRequests(t *testing.T) {
	for name, input := range map[string]func() *js.Object{
		"a short history":         func() *js.Object { return continued(3, "") },
		"a long list of sources":  func() *js.Object { return continued(201, "") },
		"a document was closed":   func() *js.Object { return continued(201, `"revokedSources":["`+document(7)+`"]`) },
		"a file was closed":       func() *js.Object { return continued(3, `"revokedSources":["file:open"]`) },
		"a file that is only now": func() *js.Object { return continued(3, "", "injectedSourcesOnly", true) },
		"a summary comes first": func() *js.Object {
			return long(recording(`{"step":1,"kind":"summary","at":1767323050000,"calls":[`+says("they talked")+`]}`, round("a1", 2, says("done"), "")))
		},
		"a message joins before it": func() *js.Object {
			return recording(round("a1", 0, says("done"), `"userMessageId":"u1","before":[`+steer("u1", "and this")+`]`))
		},
	} {
		t.Run(name, func(t *testing.T) {
			host, own := play(t, Config{}, input())[0], play(t, Config{Fresh: true}, input())[0]
			if host.turn.Get("status") != Replayed || host.turn.Has("fresh") {
				t.Fatalf("by default: %s", host.text)
			}
			if own.turn.Get("status") != Replayed || own.turn.Get("fresh") != true {
				t.Fatalf("fresh: %s", own.text)
			}
			if noted := strings.Contains(texts(own.turn.Get("warnings")), "long snapshots"); noted != strings.Contains(string(js.Stringify(input().Get("snapshots"))), document(200)) {
				t.Errorf("the snapshots are shortened: %v", noted)
			}
			if a, b := sent(own), sent(host); a != b {
				t.Fatalf("requests%s", differ(a, b))
			}
		})
	}
}

// What the engine logs is all that tells of it.
func TestAFreshStartNotesWhyHistoryIsLeftOut(t *testing.T) {
	for fresh, want := range map[bool]bool{true: true, false: false} {
		out := play(t, Config{Fresh: fresh}, continued(3, `"revokedSources":["file:open"]`))[0]
		if strings.Contains(told(out.requests[0]), "first") {
			t.Fatalf("the history is still there: %s", out.text)
		}
		if noted := strings.Contains(texts(out.turn.Get("warnings")), "context replay invalidated"); noted != want {
			t.Errorf("fresh %v: %s", fresh, texts(out.turn.Get("warnings")))
		}
	}
}

func asks(t *testing.T, p *player, api string, arguments *js.Object) *js.Object {
	t.Helper()
	state, _ := p.internal(&agentruntimev1.ExecuteToolRequest{ApiName: api, ArgumentsJson: string(js.Stringify(arguments))})
	return state
}

func fresh(t *testing.T, input *js.Object) *player {
	t.Helper()
	in, err := parseInput(string(js.Stringify(input)), "")
	if err != nil {
		t.Fatal(err)
	}
	in.leaveFirstRequest()
	p := newPlayer(in, 1)
	p.quit = func() {}
	return p
}

// A document that was closed to the user stays a source: losing it is what the
// recording is about.
func TestAFreshStartShortensWhatIsStillOpen(t *testing.T) {
	p := fresh(t, continued(3, `"revokedSources":["`+document(1)+`"]`))
	unused, _ := js.AsArray(asks(t, p, "find_unused_document_sources", js.Obj("ids", []any{"a0", "a1"})).Get("unused"))
	if want := []any{document(0), document(2)}; !slices.Equal(unused, want) {
		t.Fatalf("got %v, want %v", unused, want)
	}
}

func TestAFreshStartDoesNotLookAgainForTheFirstRequest(t *testing.T) {
	plain := func(more string) *js.Object { return recording(round("a1", 0, says("done"), more)) }
	decided := plain("")
	at(decided, "start").Set("cause", parse(`{"toolMessageId":"t1","decision":{"kind":"approve","resolutionId":"r"}}`))
	for name, test := range map[string]struct {
		input *js.Object
		asked int
		kind  string
		step  int
		wrong bool
	}{
		"before the first request": {plain(""), 0, turnKind, 0, true},
		"before a later one":       {plain(""), 1, turnKind, 2, false},
		"after a message joined":   {plain(`"before":[` + steer("u1", "x") + `]`), 0, turnKind, 0, false},
		"after a decision":         {decided, 0, turnKind, 0, false},
		"for a summary that comes before": {
			recording(`{"step":1,"kind":"summary","at":1767323050000,"calls":[` + says("x") + `]}`), 0, summaryKind, 0, false},
		"for a summary that the recording does not have": {plain(""), 0, summaryKind, 0, false},
		"after a summary that it gave up":                {plain(""), 0, turnKind, 2, false},
	} {
		t.Run(name, func(t *testing.T) {
			p := fresh(t, test.input)
			p.requests = make([]*Request, test.asked)
			state := asks(t, p, "look_again", js.Obj())
			p.asks(test.kind, test.step)
			if wrong := len(p.problems) > 0; wrong != test.wrong || !wrong && (state == nil || p.unsupported != "") {
				t.Fatalf("problems %v, answer %s, unsupported %q", p.problems, js.Stringify(state), p.unsupported)
			}
		})
	}
}

// The engine may find the history too long where the previous one did not. It
// looks again before a summary, and that is not what is wrong then.
func TestAFreshStartMaySummarizeWhatTheRecordingDidNot(t *testing.T) {
	input := func() *js.Object { return long(recording(round("a1", 0, says("done"), ""))) }
	host, own := play(t, Config{}, input())[0], play(t, Config{Fresh: true}, input())[0]
	for _, one := range []output{host, own} {
		if len(one.requests) != 1 || one.requests[0].Get("kind") != summaryKind || !strings.Contains(texts(one.turn.Get("problems")), "the engine asks for a summary") {
			t.Fatalf("got %s", one.text)
		}
	}
	if a, b := texts(own.turn.Get("problems")), texts(host.turn.Get("problems")); a != b {
		t.Errorf("problems%s", differ(a, b))
	}
	if a, b := sent(own), sent(host); a != b {
		t.Errorf("requests%s", differ(a, b))
	}
}

// It may also give up on a summary before it asks for one. The request that
// follows is then not the one that everything was collected for.
func TestAFreshStartMayGiveUpOnASummary(t *testing.T) {
	input := func() *js.Object {
		input := long(recording(round("a1", 0, says("done"), `"revokedSources":["document-read:d1"]`)))
		history, _ := js.AsArray(at(input, "start.context.materialsJson.input").Get("messages"))
		call := js.Obj("id", "c0", "identifier", "lobe-agent-documents", "apiName", "readDocument", "arguments", `{"id":"d1"}`, "type", "builtin")
		js.AsObject(history[1]).Set("tools", []any{call})
		at(input, "start.context.materialsJson.input").Set("messages", slices.Insert(history, 2, any(js.Obj("id", "h01t", "role", "tool", "content", "text", "parentId", "h01",
			"tool_call_id", "c0", "plugin", call, "pluginState", js.Obj("id", "d1"), "createdAt", 1767323000001.5, "updatedAt", 1767323000001.5))))
		return input
	}
	host, own := play(t, Config{}, input())[0], play(t, Config{Fresh: true}, input())[0]
	for _, one := range []output{host, own} {
		if one.turn.Get("status") != Replayed || len(one.requests) != 1 || !strings.Contains(texts(one.turn.Get("warnings")), "history is not summarized") {
			t.Fatalf("got %s", one.text)
		}
	}
	if a, b := sent(own), sent(host); a != b {
		t.Errorf("requests%s", differ(a, b))
	}
}
