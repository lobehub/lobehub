package engine

import (
	"cmp"
	"context"
	"errors"
	"maps"
	"slices"
	"strings"
	"time"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentruntime/store"
	"github.com/lobehub/lobehub/go/pkg/agentruntime"
	"github.com/lobehub/lobehub/go/pkg/contextengine"
	"github.com/lobehub/lobehub/go/pkg/js"
)

// Before each request the turn asks what of its context it may still read. The
// host answers, or this engine from the database, as the start of the turn says.
// Only one of them does: what the database does not tell the engine is asked
// again and never passed on. There is no request without an answer.

const (
	// questionTime is how long one attempt may take.
	questionTime = 25 * time.Second
	// sourceTime is how long the first attempt to read the database may take, and
	// unusedTime the one that reads all the messages of a conversation. Further
	// ones may take longer.
	sourceTime = 3 * time.Second
	unusedTime = 15 * time.Second
)

// sourceJudge is who answers for a turn.
type sourceJudge struct {
	// alone is set when the host is not asked at all. Otherwise its answers count,
	// and the engine compares them with its own.
	alone  bool
	reader store.Reader
}

// judge is nil when the host answers and nobody compares.
func (t *turn) judge() *sourceJudge {
	scope, check := t.plan.start.GetScope(), t.plan.start.GetContext().GetSourceCheck()
	by := check.GetBy()
	if t.Sources == nil || by != agentruntimev1.SourceCheck_BY_ENGINE && by != agentruntimev1.SourceCheck_BY_HOST_COMPARED {
		return nil
	}
	reader := store.Reader{UserID: scope.GetUserId(), WorkspaceID: scope.GetWorkspaceId(), AgentID: check.GetAgentId(), TopicID: scope.GetTopicId()}
	if visitor := scope.GetVisitor(); visitor != nil {
		if visitor.GetAgentId() == "" {
			// A host that leaves visitors to the engine says what was shared. This one
			// does not, so the engine must not guess.
			return nil
		}
		reader.Visitor = &store.Visitor{UserID: visitor.GetUserId(), ShareID: visitor.GetShareId(), AgentID: visitor.GetAgentId(), ReadsMemory: visitor.GetAllowReadMemory()}
	}
	return &sourceJudge{alone: by == agentruntimev1.SourceCheck_BY_ENGINE, reader: reader}
}

// stopwatch measures one question for the metrics and the line of the step.
type stopwatch struct {
	*turn
	question, by string
	began        time.Time
}

func (t *turn) measure(question string, judge *sourceJudge) *stopwatch {
	by := "host"
	if judge != nil && judge.alone {
		by = "engine"
	}
	return &stopwatch{turn: t, question: question, by: by, began: time.Now()}
}

func (w *stopwatch) stop() {
	took := time.Since(w.began)
	w.Metrics.Checked(w.question, w.by, took)
	w.checks.Count++
	w.checks.took += took
	if w.by == "host" {
		w.checks.host += took
	}
}

var errUndecided = errors.New("the database did not tell")

// consult repeats a question to the database until it is answered. Everything
// else that a turn does with the database waits for it without a limit, so this
// waits through a failover as well, and while somebody grants a right that is
// missing. But one answer can be too slow for ever. Then the turn ends as it does
// when the model gateway stays away. A stop ends the wait.
func (t *turn) consult(ctx context.Context, question string, first time.Duration, ask func(context.Context) error) error {
	asking, done := t.claim.UntilStopped(ctx)
	defer done()
	limit := t.Outage
	switch {
	case t.Stop != nil:
		// It only finishes what it had. That is not worth a long wait.
		limit = mostAway
	case t.silent > 0:
		// Such as the next way to write a summary.
		limit = max(limit-time.Duration(t.millis()-t.silent)*time.Millisecond, mostAway)
	}
	within, cancel := context.WithTimeout(asking, limit)
	defer cancel()
	wait := 100 * time.Millisecond
	for tries := 1; ; tries++ {
		attempt, cancel := context.WithTimeout(within, first)
		err := ask(attempt)
		cancel()
		if err == nil {
			t.silent = 0
			return nil
		}
		if t.silent == 0 {
			t.silent = t.millis()
		}
		refused := store.Refused(err)
		hopeless := refused != nil && refused.ForData()
		if within.Err() == nil && !hopeless {
			t.log.Warn("the database does not tell about the sources of a turn, asking again", "question", question, "tries", tries, "error", store.Loggable(err))
			select {
			case <-within.Done():
			case <-time.After(wait):
			}
		}
		switch {
		case ctx.Err() != nil:
			return ctx.Err()
		case asking.Err() != nil || within.Err() != nil && t.Stop != nil:
			return ErrStopped
		case within.Err() != nil || hopeless:
			t.log.Error("a turn ends because the database did not tell about its sources", "question", question, "tries", tries, "error", store.Loggable(err))
			return &failure{agentruntime.Exception{Fields: js.Obj("message", "The sources of the context could not be checked", "name", "Error"), Kind: "ContextSourcesUnchecked"}}
		}
		wait, first = min(2*wait, 5*time.Second), min(2*first, questionTime)
	}
}

// revoked returns the sources that the turn may no longer read, in the order of
// the question.
func (t *turn) revoked(ctx context.Context, sources []string) (out []string, err error) {
	if len(sources) == 0 || t.trial != nil {
		// A trial sends nothing, and the host knows no such turn yet.
		return nil, nil
	}
	judge := t.judge()
	defer t.measure("revoked", judge).stop()
	if judge != nil && judge.alone {
		out, err = t.judged(ctx, judge, sources)
	} else {
		told := t.compare(ctx, judge, "check_context_sources", "revoked", sources, nil)
		var state object
		err = t.question(ctx, func(ctx context.Context) (err error) {
			state, err = t.askHost(ctx, "check_context_sources", js.Obj("ids", anys(sources)), questionTime)
			return err
		})
		told(state, err)
		out = texts(list(state.Get("revoked")))
	}
	if err != nil {
		return nil, err
	}
	t.withdrawn = t.withdrawn || len(out) > 0
	return out, nil
}

// judged are the sources that the engine finds revoked.
func (t *turn) judged(ctx context.Context, judge *sourceJudge, sources []string) ([]string, error) {
	var own store.Judgement
	err := t.consult(ctx, "revoked", sourceTime, func(ctx context.Context) error {
		// About all of them each time: what was readable before a long wait need not
		// be any more.
		own = t.Sources.JudgeSources(ctx, judge.reader, sources)
		if len(own.Open) > 0 {
			return cmp.Or(own.Err, errUndecided)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	for _, kind := range own.Strange {
		if !t.strange[kind] {
			if t.strange == nil {
				t.strange = map[string]bool{}
			}
			t.strange[kind] = true
			// Maybe a host that is newer than this worker wrote it.
			t.log.Warn("a kind of source has no rule here, so it counts as revoked", "kind", kind)
		}
	}
	return own.Lost, nil
}

// heldDocuments returns which ids that tools named are documents of the agent,
// each with the ids of its bindings.
func (t *turn) heldDocuments(ctx context.Context, ids []string) (object, error) {
	judge := t.judge()
	defer t.measure("held", judge).stop()
	if judge != nil && judge.alone {
		var held map[string][]string
		err := t.consult(ctx, "held", sourceTime, func(ctx context.Context) (err error) {
			held, err = t.Sources.HeldDocuments(ctx, judge.reader, ids)
			return err
		})
		if err != nil {
			return nil, err
		}
		out := js.Obj()
		for _, id := range slices.Sorted(maps.Keys(held)) {
			out.Set(id, anys(held[id]))
		}
		return out, nil
	}
	told := t.compare(ctx, judge, "find_held_documents", "held", ids, nil)
	state, err := t.askNewer(ctx, "find_held_documents", js.Obj("ids", anys(ids)))
	told(state, err)
	return obj(state.Get("held")), err
}

// deletedSources returns which of the revoked sources were deleted and not
// merely closed to the user. What was deleted stays so.
func (t *turn) deletedSources(ctx context.Context, ids []string) ([]string, error) {
	open := slices.DeleteFunc(slices.Clone(ids), func(id string) bool { return t.deleted[id] || !contextengine.IsLibrary(id) })
	if len(open) > 0 {
		gone, err := t.findDeleted(ctx, open)
		if err != nil {
			return nil, err
		}
		if t.deleted == nil {
			t.deleted = map[string]bool{}
		}
		for _, id := range gone {
			t.deleted[id] = true
		}
	}
	return slices.DeleteFunc(slices.Clone(ids), func(id string) bool { return !t.deleted[id] }), nil
}

func (t *turn) findDeleted(ctx context.Context, ids []string) (gone []string, err error) {
	judge := t.judge()
	defer t.measure("deleted", judge).stop()
	if judge != nil && judge.alone {
		err = t.consult(ctx, "deleted", sourceTime, func(ctx context.Context) (err error) {
			gone, err = t.Sources.DeletedSources(ctx, ids)
			return err
		})
		return gone, err
	}
	told := t.compare(ctx, judge, "find_deleted_sources", "deleted", ids, nil)
	state, err := t.askNewer(ctx, "find_deleted_sources", js.Obj("ids", anys(ids)))
	told(state, err)
	return texts(list(state.Get("deleted"))), err
}

const documentSource = "document:"

// unusedDocuments returns which documents the snapshots of these answers name
// though no request can have shown them, by the ids of their bindings. It is
// false when that cannot be told.
func (t *turn) unusedDocuments(ctx context.Context, answers []string) (unused map[string]bool, known bool, err error) {
	judge := t.judge()
	defer t.measure("unused", judge).stop()
	var in *store.Snapshots
	var named []string
	if judge != nil {
		snapshots := make([]object, 0, len(answers))
		for _, id := range answers {
			snapshots = append(snapshots, t.snapshots[id])
		}
		of, bindings, shown, long := contextengine.UnseenDocuments(snapshots)
		if long {
			in, named = &store.Snapshots{Answers: of, Bindings: bindings, Shown: shown}, contextengine.ListedDocuments(snapshots)
		}
	}
	var found []string
	if judge != nil && judge.alone {
		if in == nil {
			return nil, false, nil
		}
		err = t.consult(ctx, "unused", unusedTime, func(ctx context.Context) (err error) {
			found, known, err = t.Sources.UnusedDocuments(ctx, judge.reader, *in)
			return err
		})
	} else {
		told := func(object, error) {}
		if in != nil {
			told = t.compare(ctx, judge, "find_unused_document_sources", "unused", named, in)
		}
		var state object
		state, err = t.askNewer(ctx, "find_unused_document_sources", js.Obj("ids", anys(answers)))
		told(state, err)
		var all []any
		all, known = js.AsArray(state.Get("unused"))
		for _, source := range texts(all) {
			found = append(found, strings.TrimPrefix(source, documentSource))
		}
	}
	if err != nil || !known {
		return nil, false, err
	}
	unused = make(map[string]bool, len(found))
	for _, id := range found {
		unused[id] = true
	}
	return unused, true, nil
}
