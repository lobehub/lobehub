package engine

import (
	"cmp"
	"context"
	"errors"
	"maps"
	"slices"
	"strings"
	"time"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/proto"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentruntime/store"
	"github.com/lobehub/lobehub/go/pkg/contextengine"
	"github.com/lobehub/lobehub/go/pkg/js"
)

// Before each request the turn asks what of its context it may still read. The
// host answers, or this engine from the database, as the start of the turn says.
// What the engine cannot tell always goes to the host: there is no request
// without an answer.

const questionTime = 25 * time.Second

// sourceJudge is who answers for a turn.
type sourceJudge struct {
	// alone is set when the host is only asked for the rest. Otherwise its answers
	// count, and the engine compares them with its own.
	alone  bool
	reader store.Reader
}

// judge is nil when the host answers and nobody compares: also for the visitors
// of a shared agent, whose rules only the host knows.
func (t *turn) judge() *sourceJudge {
	scope, check := t.plan.start.GetScope(), t.plan.start.GetContext().GetSourceCheck()
	by := check.GetBy()
	if t.Sources == nil || scope.GetVisitor() != nil || check.GetAgentId() == "" ||
		by != agentruntimev1.SourceCheck_BY_ENGINE && by != agentruntimev1.SourceCheck_BY_HOST_COMPARED {
		return nil
	}
	return &sourceJudge{
		alone:  by == agentruntimev1.SourceCheck_BY_ENGINE,
		reader: store.Reader{UserID: scope.GetUserId(), WorkspaceID: scope.GetWorkspaceId(), AgentID: check.GetAgentId()},
	}
}

// stopwatch measures one question for the metrics and the line of the step.
type stopwatch struct {
	*turn
	question string
	began    time.Time
	host     time.Duration
	// engine is set when this engine answered at least a part.
	engine bool
}

func (t *turn) measure(question string) *stopwatch {
	return &stopwatch{turn: t, question: question, began: time.Now()}
}

// asked times a question to the host.
func (w *stopwatch) asked(ask func() error) error {
	began := time.Now()
	err := ask()
	w.host += time.Since(began)
	return err
}

func (w *stopwatch) stop() {
	took, by := time.Since(w.began), "host"
	switch {
	case w.engine && w.host > 0:
		by = "both"
	case w.engine:
		by = "engine"
	}
	w.Metrics.Checked(w.question, by, took)
	w.checks.Count++
	w.checks.took += took
	w.checks.host += w.host
}

// revoked returns the sources that the turn may no longer read.
func (t *turn) revoked(ctx context.Context, sources []string) (out []string, err error) {
	if len(sources) == 0 || t.trial != nil {
		// A trial sends nothing, and the host knows no such turn yet.
		return nil, nil
	}
	watch, judge := t.measure("revoked"), t.judge()
	defer watch.stop()
	left := sources
	if judge != nil && judge.alone {
		own := t.Sources.JudgeSources(ctx, judge.reader, sources)
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		out, left, watch.engine = own.Lost, own.Unknown, len(own.Unknown) < len(sources)
	}
	if len(left) > 0 {
		told := t.compare(ctx, judge, "check_context_sources", "revoked", left)
		var state object
		err = watch.asked(func() error {
			return t.question(ctx, func(ctx context.Context) (err error) {
				state, err = t.askHost(ctx, "check_context_sources", js.Obj("ids", anys(left)), questionTime)
				return err
			})
		})
		told(state, err)
		// In the order of the question, as the host alone would answer.
		lost := append(out, texts(list(state.Get("revoked")))...)
		if out = lost; watch.engine {
			out = slices.DeleteFunc(slices.Clone(sources), func(source string) bool { return !slices.Contains(lost, source) })
		}
	}
	if err != nil {
		return nil, err
	}
	t.withdrawn = t.withdrawn || len(out) > 0
	return out, nil
}

// heldDocuments returns which ids that tools named are documents of the agent,
// each with the ids of its bindings.
func (t *turn) heldDocuments(ctx context.Context, ids []string) (object, error) {
	watch, judge := t.measure("held"), t.judge()
	defer watch.stop()
	if judge != nil && judge.alone {
		held, err := t.Sources.HeldDocuments(ctx, judge.reader, ids)
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		if err == nil {
			watch.engine = true
			out := js.Obj()
			for _, id := range slices.Sorted(maps.Keys(held)) {
				out.Set(id, anys(held[id]))
			}
			return out, nil
		}
	}
	told := t.compare(ctx, judge, "find_held_documents", "held", ids)
	var state object
	err := watch.asked(func() (err error) {
		state, err = t.askNewer(ctx, "find_held_documents", js.Obj("ids", anys(ids)))
		return err
	})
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

func (t *turn) findDeleted(ctx context.Context, ids []string) ([]string, error) {
	watch, judge := t.measure("deleted"), t.judge()
	defer watch.stop()
	if judge != nil && judge.alone {
		gone, err := t.Sources.DeletedSources(ctx, ids)
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		if err == nil {
			watch.engine = true
			return gone, nil
		}
	}
	told := t.compare(ctx, judge, "find_deleted_sources", "deleted", ids)
	var state object
	err := watch.asked(func() (err error) {
		state, err = t.askNewer(ctx, "find_deleted_sources", js.Obj("ids", anys(ids)))
		return err
	})
	told(state, err)
	return texts(list(state.Get("deleted"))), err
}

const (
	// mostComparisons may run at once in this process. Further ones are left out:
	// the turns need the database more.
	mostComparisons = 4
	comparisonTime  = 20 * time.Second
	// mostDifferences of one comparison are logged.
	mostDifferences = 20
)

// verdicts are the answers about single ids, in words. An id without one is not
// compared.
type verdicts map[string]string

var errUndecided = errors.New("the database did not tell")

// compare finds the answer to a question to the host as well, beside it. What it
// returns has to be told the answer of the host. The turn waits for nothing: how
// both compare is found out later, and only logged and counted.
func (t *turn) compare(ctx context.Context, judge *sourceJudge, api, question string, ids []string) func(state object, err error) {
	if judge == nil || judge.alone {
		return func(object, error) {}
	}
	skip := func() func(object, error) {
		t.Metrics.Compared(question, "skipped")
		return func(object, error) {}
	}
	// Not t.leaving: asking that is how a turn decides to leave.
	if t.Engine.leaving() {
		return skip()
	}
	select {
	case t.comparing <- struct{}{}:
	default:
		return skip()
	}
	c := &comparison{
		api: api, question: question, reader: judge.reader, sources: t.Sources, host: t.Host, newID: t.NewID, now: t.Now,
		// Nothing of the turn may be read beside it.
		request: proto.CloneOf(t.internal(api)),
	}
	log, counted, free := t.log, t.Metrics, t.comparing
	answer := make(chan object, 1)
	// A request that is given up must not end it. A process that ends waits for it,
	// but no longer than this.
	lasting, done := context.WithTimeout(context.WithoutCancel(ctx), comparisonTime)
	t.work.Go(func() {
		defer func() { <-free }()
		defer done()
		outcome, differences := c.run(lasting, ids, answer)
		counted.Compared(question, outcome)
		for _, d := range differences[:min(len(differences), mostDifferences)] {
			log.Warn("the host and the engine judge a source differently", "question", question, "kind", d.kind, "source", d.id, "host", d.host, "engine", d.engine, "differences", len(differences))
		}
	})
	return func(state object, err error) {
		if err != nil {
			state = nil
		}
		answer <- state
	}
}

type comparison struct {
	api, question string
	reader        store.Reader
	sources       Sources
	host          Host
	newID         func() string
	now           func() time.Time
	request       *agentruntimev1.ExecuteToolRequest
}

type difference struct{ kind, id, host, engine string }

func (c *comparison) run(ctx context.Context, ids []string, answer <-chan object) (outcome string, out []difference) {
	own, ownErr := c.own(ctx, ids)
	var state object
	select {
	case state = <-answer:
	case <-ctx.Done():
	}
	if state == nil || own == nil {
		return "unanswered", nil
	}
	theirs := c.hosts(state, ids)
	differing := slices.DeleteFunc(slices.Clone(ids), func(id string) bool {
		mine, known := own[id]
		return !known || mine == theirs[id]
	})
	if len(differing) == 0 {
		if ownErr != nil {
			// What is known agrees.
			return "unanswered", nil
		}
		if !slices.ContainsFunc(ids, func(id string) bool { return own[id] != "" && !everReadable(id) }) {
			return "nothing", nil
		}
		return "same", nil
	}
	// Something may have changed between both. They are asked again at one time.
	slices.Sort(differing)
	differing = slices.Compact(differing)
	again := make(chan error, 1)
	go func() {
		var err error
		own, err = c.own(ctx, differing)
		again <- err
	}()
	state, err := c.askAgain(ctx, differing)
	ownErr = <-again
	if err != nil || state == nil || own == nil {
		return "unanswered", nil
	}
	theirs = c.hosts(state, differing)
	for _, id := range differing {
		if mine, known := own[id]; known && mine != theirs[id] {
			kind, _, _ := strings.Cut(id, ":")
			if c.question == "held" {
				kind = "document"
			}
			out = append(out, difference{kind, id, theirs[id], mine})
		}
	}
	if len(out) == 0 {
		if ownErr != nil {
			// What the database did not tell now may still differ.
			return "unanswered", nil
		}
		return "settled", nil
	}
	return "different", out
}

// everReadable are the sources that neither side looks up, so agreeing about them
// says nothing.
func everReadable(id string) bool {
	return strings.HasPrefix(id, "tool:") || strings.HasPrefix(id, "skill:")
}

// own are the answers of this engine. The error says that some are missing
// because of the database.
func (c *comparison) own(ctx context.Context, ids []string) (verdicts, error) {
	out := verdicts{}
	switch c.question {
	case "held":
		held, err := c.sources.HeldDocuments(ctx, c.reader, ids)
		if err != nil {
			return nil, err
		}
		for _, id := range ids {
			out[id] = bindings(held[id])
		}
	case "deleted":
		gone, err := c.sources.DeletedSources(ctx, ids)
		if err != nil {
			return nil, err
		}
		inWords(out, ids, gone, "deleted", "exists")
	default:
		judged := c.sources.JudgeSources(ctx, c.reader, ids)
		inWords(out, ids, judged.Lost, "lost", "readable")
		for _, id := range judged.Unknown {
			delete(out, id)
		}
		if judged.Failed {
			return out, errUndecided
		}
	}
	return out, nil
}

// hosts puts an answer of the host into the same words.
func (c *comparison) hosts(state object, ids []string) verdicts {
	out := verdicts{}
	switch c.question {
	case "held":
		for _, id := range ids {
			out[id] = bindings(texts(list(obj(state.Get("held")).Get(id))))
		}
	case "deleted":
		inWords(out, ids, texts(list(state.Get("deleted"))), "deleted", "exists")
	default:
		inWords(out, ids, texts(list(state.Get("revoked"))), "lost", "readable")
	}
	return out
}

func inWords(out verdicts, ids, among []string, yes, no string) {
	for _, id := range ids {
		out[id] = no
	}
	for _, id := range among {
		out[id] = yes
	}
}

func bindings(ids []string) string {
	return cmp.Or(strings.Join(slices.Sorted(slices.Values(ids)), " "), "none")
}

// askAgain asks the host once, without the turn.
func (c *comparison) askAgain(ctx context.Context, ids []string) (object, error) {
	request := c.request
	request.DispatchId, request.ArgumentsJson = c.newID(), string(js.Stringify(js.Obj("ids", anys(ids))))
	request.DeadlineMs = c.now().Add(comparisonTime).UnixMilli()
	var result *agentruntimev1.ToolResult
	err := c.host.ExecuteTool(ctx, request, func(event *agentruntimev1.ExecuteToolEvent) error {
		if r := event.GetResult(); r != nil {
			result = r
		}
		return nil
	})
	if result == nil {
		return nil, cmp.Or(err, error(connect.NewError(connect.CodeUnavailable, errors.New("the host gave no answer"))))
	}
	return answered(c.api, result)
}
