package engine

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgconn"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

// These are about an engine that judges sources and asks nobody else.

// The four questions in one turn: a long snapshot, a library that was deleted, a
// document that a tool names, and the sources themselves.
func TestTheEngineAnswersEveryQuestionItself(t *testing.T) {
	for _, failures := range []int{0, 1} {
		t.Run(fmt.Sprint(failures, " failures"), func(t *testing.T) {
			const named = "docs_plan"
			w := newWorld(t)
			w.alone()
			never := "00000000-0000-4000-8000-000000000007"
			own := &judges{failures: failures, lost: []string{"document:" + never, library}, gone: []string{library}, unused: []string{never}, held: map[string][]string{named: {"bound"}}}
			w.judges = own
			w.replies = []reply{says("", `read {}`), says("done")}
			w.tools["read"] = gives("the text of " + named)
			ids := []any{library}
			for i := range 201 {
				ids = append(ids, fmt.Sprintf("document:00000000-0000-4000-8000-%012d", i))
			}
			w.snapshots["old"] = js.Obj("invocationId", "old", "sessionKey", "p:m:agt:agent", "version", 1.0, "toolDefinitions", js.Obj(), "sourceIds", ids, "changes", []any{})
			r := w.first(true)
			r.Context.MaterialsJson = strings.Replace(r.Context.MaterialsJson, contextReplay, contextReplay+`"agentDocuments":[{"id":"bound","filename":"plan.md","policyLoad":"disabled"}],`, 1)
			r.Context.SourceCheck = &agentruntimev1.SourceCheck{By: byEngine, AgentId: "agt"}
			w.start(r)
			w.engine()
			w.finished("done", "done")
			for i := range 2 {
				w.equal(strings.Contains(w.sent(i), "first"), true)
			}
			for _, question := range []string{"judge", "held", "deleted", "unused"} {
				if !slices.ContainsFunc(own.asked, func(asked string) bool { return strings.HasPrefix(asked, question+" ") }) {
					t.Errorf("nobody asked %s: %v", question, own.asked)
				}
			}
			after := w.snapshots["old"]
			w.equal(after.Get("injectedSourcesOnly"), true)
			w.equal(slices.Contains(list(after.Get("sourceIds")), any("document:"+never)), false)
			w.equal(len(list(after.Get("sourceIds"))), 201)
			for _, question := range []string{"revoked", "held", "deleted", "unused"} {
				label := `question="` + question + `"`
				if got := w.number("agent_runtime_worker_source_check_seconds_count", label, `by="engine"`); got < 1 || got != w.number("agent_runtime_worker_source_check_seconds_count", label) {
					t.Errorf("%s: %v answers of the engine", question, got)
				}
			}
		})
	}
}

const unchecked = "The sources of the context could not be checked"

// failsAlone is the line of a run that ended, and what its answer shows.
func (w *world) failsAlone(kind, message string) {
	w.t.Helper()
	w.finished("error", "error")
	line := w.logged("agent.run")
	w.equal(len(line), 1)
	w.equal(line[0]["errorType"], kind)
	// What is stored is the error as it always was.
	w.is("500", `SELECT error->'type' FROM agent_operations WHERE id = 'op'`)
	w.is(string(js.Stringify(message)), `SELECT error->'message' FROM agent_operations WHERE id = 'op'`)
}

func TestNoRequestIsSentWithoutAnAnswer(t *testing.T) {
	for name, test := range map[string]struct {
		own *judges
		// tries is how often it is asked at least.
		tries int
	}{
		"no database":                 {&judges{failures: -1}, 3},
		"a table that is never read":  {&judges{partly: []string{library}}, 3},
		"a lost one beside an open":   {&judges{partly: []string{library}, lost: []string{document}}, 3},
		"the database gives up":       {&judges{failures: -1, err: &pgconn.PgError{Code: "57014"}}, 3},
		"the database is overwhelmed": {&judges{failures: -1, err: &pgconn.PgError{Code: "53300"}}, 3},
	} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			w.alone()
			w.outage, w.judges = 1500*time.Millisecond, test.own
			w.start(judging(w, byEngine))
			w.engine()
			w.failsAlone("ContextSourcesUnchecked", unchecked)
			w.equal(len(w.requests), 0)
			if test.own.times() < test.tries {
				t.Errorf("it was only asked %d times", test.own.times())
			}
			w.equal(w.number("agent_runtime_worker_source_check_seconds_count", `by="engine"`), w.number("agent_runtime_worker_source_check_seconds_count"))
		})
	}
}

// Somebody can grant a right while the turn waits, and the user is not told what
// the database said.
func TestAMissingRight(t *testing.T) {
	missing := &pgconn.PgError{Code: "42501", Message: "permission denied for table secrets"}
	for name, failures := range map[string]int{"granted in time": 3, "never granted": -1} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			w.alone()
			w.judges = &judges{failures: failures, err: missing}
			if failures < 0 {
				w.outage = time.Second
			}
			w.start(judging(w, byEngine))
			w.engine()
			if failures > 0 {
				w.finished("done", "done")
				return
			}
			w.failsAlone("ContextSourcesUnchecked", unchecked)
			w.equal(len(w.requests), 0)
			w.equal(strings.Contains(w.lines.text.String(), "secrets"), false)
			w.equal(strings.Contains(w.lines.text.String(), "42501"), true)
		})
	}
}

// The same about what a tool named, where the request is being built.
func TestWhatAToolNamedCannotBeChecked(t *testing.T) {
	w := newWorld(t)
	w.alone()
	own := &judges{}
	own.before = func(int) {
		own.mu.Lock()
		defer own.mu.Unlock()
		if strings.HasPrefix(own.asked[len(own.asked)-1], "held") {
			own.failures = -1
		}
	}
	w.judges, w.outage = own, time.Second
	r := judging(w, byEngine)
	w.replies = []reply{says("", `read {}`), says("done")}
	w.tools["read"] = gives("the text of docs_plan")
	w.start(r)
	w.engine()
	w.failsAlone("ContextSourcesUnchecked", unchecked)
	w.equal(len(w.requests), 1)
}

// What the database refuses because of the question does not pass.
func TestAQuestionThatTheDatabaseRefuses(t *testing.T) {
	w := newWorld(t)
	w.alone()
	own := &judges{failures: -1, err: &pgconn.PgError{Code: "22P02"}}
	w.judges = own
	w.start(judging(w, byEngine))
	w.engine()
	w.failsAlone("ContextSourcesUnchecked", unchecked)
	w.equal(own.times(), 1)
}

func TestAStopEndsTheWaitForTheDatabase(t *testing.T) {
	w := newWorld(t)
	w.alone()
	own := &judges{failures: -1}
	w.judges = own
	w.start(judging(w, byEngine))
	w.engine()
	w.until("the database is asked again", func() bool { return own.times() > 1 })
	w.stop()
	w.finished("interrupted", "interrupted")
	w.equal(len(w.requests), 0)
}

// A source can be closed while the turn waits for the rest.
func TestASourceThatIsClosedDuringTheWait(t *testing.T) {
	w := newWorld(t)
	w.alone()
	own := &judges{partly: []string{document}}
	own.before = func(asked int) {
		if asked == 2 {
			own.mu.Lock()
			own.partly, own.lost = nil, []string{library}
			own.mu.Unlock()
		}
	}
	w.judges = own
	w.start(judging(w, byEngine))
	w.engine()
	w.finished("done", "done")
	w.equal(strings.Contains(w.sent(0), "first"), false)
}

func TestARunWhoseSourceWasClosedTellsSo(t *testing.T) {
	const closed = "Context source access revoked before dispatch"
	for name, by := range map[string]agentruntimev1.SourceCheck_By{"by the engine": byEngine, "by the host": 0} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			// It is closed once the request was built, before it is sent.
			own := &judges{}
			own.before = func(asked int) {
				if asked == 3 {
					own.mu.Lock()
					own.lost = []string{document}
					own.mu.Unlock()
				}
			}
			asked := 0
			w.absent = func(api string) bool {
				if asked++; asked == 3 {
					w.mu.Lock()
					w.revoked = []string{document}
					w.mu.Unlock()
				}
				return false
			}
			w.judges = own
			r := judging(w, by)
			w.start(r)
			w.engine()
			w.failsAlone("ContextSourceRevoked", closed)
			w.equal(len(w.requests), 0)
		})
	}
}

// A host that is newer than the worker writes what the worker has no rule for.
func TestAKindOfSourceWithoutARule(t *testing.T) {
	w := newWorld(t)
	w.alone()
	w.judges = &judges{lost: []string{library}, strange: []string{"video"}}
	r := judging(w, byEngine)
	w.replies = []reply{says("", `read {}`), says("done")}
	w.tools["read"] = gives("text")
	w.start(r)
	w.engine()
	w.finished("done", "done")
	lines := w.logged("a kind of source has no rule here, so it counts as revoked")
	w.equal(len(lines), 1)
	w.equal(lines[0]["kind"], "video")
}

// A summary is written in several ways. They do not wait for the database one
// after the other.
func TestASummaryDoesNotWaitAgainAndAgain(t *testing.T) {
	w := newWorld(t)
	w.alone()
	own := &judges{}
	w.judges, w.outage = own, 2*time.Second
	r := w.long(func(ctx context.Context, r *Request) (*modelruntime.Completion, error) {
		return nil, errors.New("nothing may be sent")
	})
	own.failures = -1
	r.Context.MaterialsJson = strings.Replace(r.Context.MaterialsJson, `"input":{`, contextReplay, 1)
	r.Context.SourceCheck = &agentruntimev1.SourceCheck{By: byEngine, AgentId: "agt"}
	w.snapshots["h01"] = ofLibrary("h01")
	w.start(r)
	w.engine()
	w.failsAlone("ContextSourcesUnchecked", unchecked)
	w.equal(len(w.requests), 0)
}
