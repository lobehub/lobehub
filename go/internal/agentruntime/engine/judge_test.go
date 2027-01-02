package engine

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentruntime/store"
	"github.com/lobehub/lobehub/go/pkg/js"
)

// judges is the database in the eyes of a worker.
type judges struct {
	mu   sync.Mutex
	lost []string
	// strange are kinds without a rule.
	strange []string
	// failures is how many questions fail, all of them when it is negative.
	failures int
	// err is why, by default that nobody answers.
	err error
	// partly are those whose table did not answer.
	partly []string
	held   map[string][]string
	gone   []string
	// unused is nil when that cannot be told.
	unused []string
	// before runs before each answer.
	before func(asked int)
	asked  []string
	reader store.Reader
}

var errNoDatabase = errors.New("no database")

func (j *judges) ask(question string, by store.Reader, ids []string) error {
	j.mu.Lock()
	j.asked = append(j.asked, question+" "+strings.Join(ids, " "))
	asked := len(j.asked)
	if by.UserID != "" {
		j.reader = by
	}
	j.mu.Unlock()
	if j.before != nil {
		j.before(asked)
	}
	j.mu.Lock()
	defer j.mu.Unlock()
	if j.failures == 0 {
		return nil
	}
	j.failures--
	return cmp.Or(j.err, errNoDatabase)
}

func (j *judges) JudgeSources(_ context.Context, by store.Reader, sources []string) store.Judgement {
	if err := j.ask("judge", by, sources); err != nil {
		return store.Judgement{Open: sources, Err: err}
	}
	j.mu.Lock()
	defer j.mu.Unlock()
	among := func(ids []string) []string {
		return slices.DeleteFunc(slices.Clone(sources), func(id string) bool { return !slices.Contains(ids, id) })
	}
	out := store.Judgement{Open: among(j.partly), Strange: j.strange}
	out.Lost = slices.DeleteFunc(among(j.lost), func(id string) bool { return slices.Contains(out.Open, id) })
	if len(out.Open) > 0 {
		out.Err = errNoDatabase
	}
	return out
}

func (j *judges) HeldDocuments(_ context.Context, by store.Reader, ids []string) (map[string][]string, error) {
	if err := j.ask("held", by, ids); err != nil {
		return nil, err
	}
	return j.held, nil
}

func (j *judges) DeletedSources(_ context.Context, sources []string) ([]string, error) {
	if err := j.ask("deleted", store.Reader{}, sources); err != nil {
		return nil, err
	}
	return j.gone, nil
}

func (j *judges) UnusedDocuments(_ context.Context, by store.Reader, in store.Snapshots) ([]string, bool, error) {
	if err := j.ask("unused", by, in.Answers); err != nil {
		return nil, false, err
	}
	return j.unused, j.unused != nil, nil
}

func (j *judges) times() int {
	j.mu.Lock()
	defer j.mu.Unlock()
	return len(j.asked)
}

// sourceQuestions are what a host is asked about sources.
var sourceQuestions = []string{"check_context_sources", "find_deleted_sources", "find_held_documents", "find_unused_document_sources"}

// alone fails the test when the host is asked about sources.
func (w *world) alone() {
	w.absent = func(api string) bool {
		if slices.Contains(sourceQuestions, api) {
			w.t.Errorf("the host was asked %s", api)
			return true
		}
		return false
	}
}

const (
	byEngine   = agentruntimev1.SourceCheck_BY_ENGINE
	byCompared = agentruntimev1.SourceCheck_BY_HOST_COMPARED

	library, document = "knowledgeBase:tea", "document:bound"
)

// judging is a turn that reads a document and has read a library.
func judging(w *world, by agentruntimev1.SourceCheck_By) *agentruntimev1.StartRequest {
	w.replies = []reply{says("done")}
	r := withSources(w, w.request())
	r.Context.SourceCheck = &agentruntimev1.SourceCheck{By: by, AgentId: "agt of the documents"}
	return r
}

// asksAbout are the sources in questions to the host, each once.
func asksAbout(questions []any) string {
	var out []string
	for _, ids := range questions {
		out = append(out, texts(list(ids))...)
	}
	slices.Sort(out)
	return strings.Join(slices.Compact(out), " ")
}

func TestWhoJudgesTheSources(t *testing.T) {
	const both = document + " " + library + " tool:files"
	for name, test := range map[string]struct {
		by     agentruntimev1.SourceCheck_By
		judges *judges
		change func(r *agentruntimev1.StartRequest)
		// revoked and deleted is what the host says.
		revoked, deleted []string
		// host is what it is asked for, and idle tells that the worker judged nothing.
		host string
		idle bool
		// forgets tells that the conversation begins anew.
		forgets bool
		reader  store.Reader
	}{
		"nobody said":             {judges: &judges{lost: []string{library}}, change: func(r *agentruntimev1.StartRequest) { r.Context.SourceCheck = nil }, host: both, idle: true},
		"said without a value":    {judges: &judges{lost: []string{library}}, host: both, idle: true},
		"a value of a later host": {by: 9, judges: &judges{lost: []string{library}}, host: both, idle: true},
		// A host that leaves visitors to the engine says which agent is shared.
		"a visitor of an earlier host": {by: byEngine, judges: &judges{lost: []string{library}}, change: func(r *agentruntimev1.StartRequest) {
			r.Scope.Visitor = &agentruntimev1.Visitor{UserId: "v", ShareId: "s"}
		}, host: both, idle: true},
		"a worker that cannot": {by: byEngine, host: both},
		"the engine":           {by: byEngine, judges: &judges{}, revoked: []string{library}},
		"the engine, lost":     {by: byEngine, judges: &judges{lost: []string{library}}, deleted: []string{library}, forgets: true},
		"the engine, deleted":  {by: byEngine, judges: &judges{lost: []string{library}, gone: []string{library}}},
		"no agent": {by: byEngine, judges: &judges{lost: []string{library}}, change: func(r *agentruntimev1.StartRequest) {
			r.Context.SourceCheck.AgentId = ""
		}, reader: store.Reader{UserID: "u", TopicID: "tpc"}, forgets: true},
		"a visitor": {by: byEngine, judges: &judges{lost: []string{library}}, change: func(r *agentruntimev1.StartRequest) {
			r.Scope.Visitor = &agentruntimev1.Visitor{UserId: "v", ShareId: "s", AgentId: "agt shared", AllowReadMemory: true}
		}, reader: store.Reader{UserID: "u", TopicID: "tpc", AgentID: "agt of the documents", Visitor: &store.Visitor{UserID: "v", ShareID: "s", AgentID: "agt shared", ReadsMemory: true}}, forgets: true},
		"the database comes back":          {by: byEngine, judges: &judges{failures: 2}, revoked: []string{library}},
		"the database comes back, lost":    {by: byEngine, judges: &judges{failures: 2, lost: []string{library}}, forgets: true},
		"the database comes back, deleted": {by: byEngine, judges: &judges{failures: 3, lost: []string{library}, gone: []string{library}}},
		"compared, readable":               {by: byCompared, judges: &judges{lost: []string{library}}, host: both},
		"compared, lost":                   {by: byCompared, judges: &judges{gone: []string{library}}, revoked: []string{library}, deleted: []string{}, host: both, forgets: true},
		"compared, without a database":     {by: byCompared, judges: &judges{failures: -1}, revoked: []string{library}, deleted: []string{library}, host: both},
	} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			w.revoked, w.deleted = test.revoked, test.deleted
			if test.judges != nil {
				w.judges = test.judges
			}
			r := judging(w, test.by)
			if test.change != nil {
				test.change(r)
			}
			if test.host == "" {
				w.alone()
			}
			w.start(r)
			leave, _ := w.engine()
			w.finished("done", "done")
			leave()
			w.equal(asksAbout(w.checked), test.host)
			w.equal(strings.Contains(w.sent(0), "first"), !test.forgets)
			if test.judges != nil {
				w.equal(len(test.judges.asked) == 0, test.idle)
			}
			if test.judges != nil && !test.idle {
				want := cmp.Or(test.reader, store.Reader{UserID: "u", AgentID: "agt of the documents", TopicID: "tpc"})
				if want.Visitor != nil {
					w.equal(*test.judges.reader.Visitor, *want.Visitor)
					want.Visitor = test.judges.reader.Visitor
				}
				w.equal(test.judges.reader, want)
			}
			if test.host == "" {
				w.equal(len(w.lost), 0)
			}
		})
	}
}

func TestTheStepTellsWhoJudged(t *testing.T) {
	for name, test := range map[string]struct {
		by     agentruntimev1.SourceCheck_By
		judges *judges
		label  string
	}{
		"host":   {0, &judges{}, "host"},
		"engine": {byEngine, &judges{}, "engine"},
		// Also when it had to ask twice.
		"engine, late": {byEngine, &judges{failures: 1}, "engine"},
		"compared":     {byCompared, &judges{}, "host"},
	} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			w.judges = test.judges
			w.start(judging(w, test.by))
			w.engine()
			w.finished("done", "done")
			count := w.number("agent_runtime_worker_source_check_seconds_count", `question="revoked"`, `by="`+test.label+`"`)
			if count == 0 {
				t.Fatal("no check was counted")
			}
			w.equal(w.number("agent_runtime_worker_source_check_seconds_count"), w.number("agent_runtime_worker_source_check_seconds_count", `by="`+test.label+`"`))
			line := w.logged("agent.step")[0]["sourceChecks"].(map[string]any)
			w.equal(line["count"], w.number("agent_runtime_worker_source_check_seconds_count", `question="revoked"`))
		})
	}
}

// What a tool named is asked about the same way.
func TestWhoTellsTheDocumentsThatAToolNamed(t *testing.T) {
	const named = "docs_plan"
	for name, test := range map[string]struct {
		by    agentruntimev1.SourceCheck_By
		own   *judges
		asked string
	}{
		"the engine":                 {byEngine, &judges{held: map[string][]string{named: {"bound"}}}, ""},
		"a while without a database": {byEngine, &judges{failures: 2, held: map[string][]string{named: {"bound"}}}, ""},
		"compared":                   {byCompared, &judges{}, named},
	} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			w.judges, w.held = test.own, js.Obj(named, []any{"bound"})
			w.replies = []reply{says("", `read {}`), says("done")}
			w.tools["read"] = gives("the text of " + named)
			r := w.request()
			r.Context.SourceCheck = &agentruntimev1.SourceCheck{By: test.by, AgentId: "agt"}
			r.Context.MaterialsJson = strings.Replace(r.Context.MaterialsJson, `"input":{`,
				contextReplay+`"agentDocuments":[{"id":"bound","filename":"plan.md","policyLoad":"disabled"}],`, 1)
			w.start(r)
			w.engine()
			w.finished("done", "done")
			w.equal(asksAbout(w.named), test.asked)
			sources := ""
			for _, snapshot := range w.snapshots {
				sources += fmt.Sprint(snapshot.Get("sourceIds"))
			}
			w.equal(strings.Contains(sources, document), true)
		})
	}
}

func TestTheAnswersAreCompared(t *testing.T) {
	differing := func(asked int, j *judges, after []string) {
		// Whoever is asked again sees the same.
		if asked > 1 {
			j.mu.Lock()
			j.lost = after
			j.mu.Unlock()
		}
	}
	for name, test := range map[string]struct {
		judges  *judges
		outcome string
		logged  []string
	}{
		"same":       {&judges{}, "same", nil},
		"different":  {&judges{lost: []string{library}}, "different", []string{library}},
		"unanswered": {&judges{failures: -1}, "unanswered", nil},
		// What is known agrees, and nobody asks again for the sake of a comparison.
		"partly":  {&judges{partly: []string{library}}, "unanswered", nil},
		"settled": {&judges{lost: []string{library}}, "settled", nil},
	} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			w.judges = test.judges
			if name == "settled" {
				test.judges.before = func(asked int) { differing(asked, test.judges, nil) }
			}
			w.start(judging(w, byCompared))
			leave, _ := w.engine()
			w.finished("done", "done")
			leave()
			if got := w.number("agent_runtime_worker_source_comparisons_total", `question="revoked"`, `outcome="`+test.outcome+`"`); got == 0 {
				t.Errorf("no comparison ended %s", test.outcome)
			}
			var ids []string
			for _, line := range w.logged("the host and the engine judge a source differently") {
				ids = append(ids, line["source"].(string))
				w.equal(fmt.Sprintf("%v %v %v %v", line["question"], line["kind"], line["host"], line["engine"]), "revoked knowledgeBase readable lost")
			}
			slices.Sort(ids)
			w.equal(slices.Compact(ids), test.logged)
		})
	}
}

// The turn does not wait for the database, however long that takes.
func TestAComparisonHoldsUpNobody(t *testing.T) {
	w := newWorld(t)
	finished := make(chan struct{})
	w.judges = &judges{before: func(int) { <-finished }}
	w.start(judging(w, byCompared))
	leave, _ := w.engine()
	w.finished("done", "done")
	close(finished)
	leave()
}

func TestFewComparisonsRunAtOnce(t *testing.T) {
	w := newWorld(t)
	finished := make(chan struct{})
	own := &judges{before: func(int) { <-finished }}
	w.judges = own
	r := judging(w, byCompared)
	w.replies = nil
	for range 8 {
		w.replies = append(w.replies, says("", `read {}`))
	}
	w.replies = append(w.replies, says("done"))
	w.tools["read"] = gives("text")
	w.start(r)
	leave, _ := w.engine()
	w.finished("done", "done")
	own.mu.Lock()
	running := len(own.asked)
	own.mu.Unlock()
	w.equal(running, mostComparisons)
	close(finished)
	leave()
	if w.number("agent_runtime_worker_source_comparisons_total", `outcome="skipped"`) == 0 {
		t.Error("nobody is told that comparisons were left out")
	}
}

// Tools can name very many ids, and no time limit ends what only computes.
func TestComparingManySources(t *testing.T) {
	ids := make([]string, 20_000)
	for i := range ids {
		ids[i] = fmt.Sprintf("file:%d", i)
	}
	began, told := time.Now(), make(chan object, 1)
	told <- js.Obj("revoked", []any{})
	c := comparison{question: "revoked", sources: &judges{}}
	if outcome, _ := c.run(t.Context(), ids, told); outcome != "same" {
		t.Error(outcome)
	}
	if took := time.Since(began); took > 5*time.Second {
		t.Errorf("it took %s", took)
	}
}

// A turn that was told to leave can still be told to stay.
func TestAComparisonDoesNotMakeATurnLeave(t *testing.T) {
	one := &turn{Engine: &Engine{worker: newWorker()}}
	one.Drain() // Nothing starts, and it was asked whether it leaves.
	one.moving.Store(told)
	one.compare(t.Context(), &sourceJudge{}, "check_context_sources", "revoked", []string{library}, nil)(nil, nil)
	if one.moving.Load() != told {
		t.Error("it leaves")
	}
}

func TestComparingEachQuestion(t *testing.T) {
	answer := func(api string, state object) comparison {
		return comparison{api: "api", question: api, newID: func() string { return "id" }, now: time.Now, request: &agentruntimev1.ExecuteToolRequest{},
			host: answering{state: state}}
	}
	for name, test := range map[string]struct {
		question string
		ids      []string
		state    object
		own      *judges
		want     string
	}{
		"bindings in another order": {"held", []string{"docs_a"}, js.Obj("held", js.Obj("docs_a", []any{"2", "1"})), &judges{held: map[string][]string{"docs_a": {"1", "2"}}}, "same []"},
		"other bindings":            {"held", []string{"docs_a", "docs_b"}, js.Obj("held", js.Obj("docs_a", []any{"1"})), &judges{held: map[string][]string{"docs_a": {"1", "2"}}}, "different [{document docs_a 1 1 2}]"},
		"held by nobody here":       {"held", []string{"docs_a"}, js.Obj("held", js.Obj("docs_a", []any{"1"})), &judges{}, "different [{document docs_a 1 none}]"},
		"held, without a database":  {"held", []string{"docs_a"}, js.Obj("held", js.Obj()), &judges{failures: -1}, "unanswered []"},
		"deleted":                   {"deleted", []string{library}, js.Obj("deleted", []any{library}), &judges{gone: []string{library}}, "same []"},
		"deleted only here":         {"deleted", []string{library}, js.Obj("deleted", []any{}), &judges{gone: []string{library}}, "different [{knowledgeBase " + library + " exists deleted}]"},
		"no answer of the host":     {"deleted", []string{library}, nil, &judges{}, "unanswered []"},
		"only what nobody looks up": {"revoked", []string{"tool:files", "skill:a"}, js.Obj("revoked", []any{}), &judges{}, "nothing []"},
		"unused":                    {"unused", []string{"document:a", "document:b"}, js.Obj("unused", []any{"document:b"}), &judges{unused: []string{"b"}}, "same []"},
		"unused only here":          {"unused", []string{"document:a", "document:b"}, js.Obj("unused", []any{}), &judges{unused: []string{"b"}}, "different [{document document:b used unused}]"},
		"unused, untold here":       {"unused", []string{"document:a"}, js.Obj("unused", []any{}), &judges{}, "different [{document document:a used untold}]"},
		"unused, untold":            {"unused", []string{"document:a"}, js.Obj("unused", nil), &judges{}, "same []"},
		"a file beside a tool":      {"revoked", []string{"file:a", "tool:files"}, js.Obj("revoked", []any{}), &judges{}, "same []"},
	} {
		t.Run(name, func(t *testing.T) {
			c := answer(test.question, test.state)
			c.sources, c.snapshots = test.own, &store.Snapshots{}
			told := make(chan object, 1)
			told <- test.state
			outcome, differences := c.run(t.Context(), test.ids, told)
			if got := fmt.Sprint(outcome, " ", differences); got != test.want {
				t.Errorf("got  %s\nwant %s", got, test.want)
			}
		})
	}
}

// A difference that the database does not confirm is none that went away.
func TestComparingAgainWithoutADatabase(t *testing.T) {
	for name, test := range map[string]struct {
		during func(*judges)
		want   string
	}{
		"it does not answer":    {func(j *judges) { j.failures = -1 }, "unanswered []"},
		"it tells about one":    {func(j *judges) { j.partly = []string{"file:a"} }, "different [{file file:b readable lost}]"},
		"it agrees with others": {func(j *judges) { j.partly, j.lost = []string{"file:a"}, nil }, "unanswered []"},
	} {
		t.Run(name, func(t *testing.T) {
			own := &judges{lost: []string{"file:a", "file:b"}}
			own.before = func(asked int) {
				if asked == 2 {
					test.during(own)
				}
			}
			agreed := js.Obj("revoked", []any{})
			c := comparison{question: "revoked", sources: own, host: answering{state: agreed}, newID: func() string { return "id" }, now: time.Now, request: &agentruntimev1.ExecuteToolRequest{}}
			told := make(chan object, 1)
			told <- agreed
			outcome, differences := c.run(t.Context(), []string{"file:a", "file:b"}, told)
			if got := fmt.Sprint(outcome, " ", differences); got != test.want {
				t.Errorf("got  %s\nwant %s", got, test.want)
			}
		})
	}
}

// answering is a host that always says the same.
type answering struct {
	Host
	state object
}

func (a answering) ExecuteTool(_ context.Context, _ *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
	return receive(&agentruntimev1.ExecuteToolEvent{Kind: &agentruntimev1.ExecuteToolEvent_Result{Result: &agentruntimev1.ToolResult{Success: true, StateJson: string(js.Stringify(a.state))}}})
}
