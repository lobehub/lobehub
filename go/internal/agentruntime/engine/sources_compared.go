package engine

import (
	"cmp"
	"context"
	"errors"
	"slices"
	"strings"
	"time"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/proto"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentruntime/store"
	"github.com/lobehub/lobehub/go/pkg/js"
)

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

// compare finds the answer to a question to the host as well, beside it. What it
// returns has to be told the answer of the host. The turn waits for nothing: how
// both compare is found out later, and only logged and counted. The snapshots are
// those to find unused documents in.
func (t *turn) compare(ctx context.Context, judge *sourceJudge, api, question string, ids []string, snapshots *store.Snapshots) func(state object, err error) {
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
		api: api, question: question, reader: judge.reader, sources: t.Sources, host: t.Host, newID: t.NewID, now: t.Now, snapshots: snapshots,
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
	snapshots     *store.Snapshots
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
	if c.question == "unused" {
		// The turn shortened the snapshots meanwhile, so the host would not find
		// anything in them any more.
		return "different", c.between(differing, own, theirs)
	}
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
	out = c.between(differing, own, theirs)
	if len(out) == 0 {
		if ownErr != nil {
			// What the database did not tell now may still differ.
			return "unanswered", nil
		}
		return "settled", nil
	}
	return "different", out
}

// between are the ids that own and theirs say something else about.
func (c *comparison) between(ids []string, own, theirs verdicts) (out []difference) {
	for _, id := range ids {
		if mine, known := own[id]; known && mine != theirs[id] {
			kind, _, _ := strings.Cut(id, ":")
			if c.question == "held" {
				kind = "document"
			}
			out = append(out, difference{kind, id, theirs[id], mine})
		}
	}
	return out
}

// everReadable are the sources that neither side looks up, so agreeing about them
// says nothing.
func everReadable(id string) bool {
	return strings.HasPrefix(id, "tool:") || strings.HasPrefix(id, "skill:")
}

// own are the answers of this engine. The error says that some are missing
// because of the database.
func (c *comparison) own(ctx context.Context, ids []string) (verdicts, error) {
	limit := sourceTime
	if c.question == "unused" {
		limit = unusedTime
	}
	ctx, cancel := context.WithTimeout(ctx, limit)
	defer cancel()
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
	case "unused":
		unused, known, err := c.sources.UnusedDocuments(ctx, c.reader, *c.snapshots)
		if err != nil {
			return nil, err
		}
		sources := make([]string, 0, len(unused))
		for _, id := range unused {
			sources = append(sources, documentSource+id)
		}
		inWords(out, ids, sources, "unused", usedIf(known))
	default:
		judged := c.sources.JudgeSources(ctx, c.reader, ids)
		inWords(out, ids, judged.Lost, "lost", "readable")
		for _, id := range judged.Open {
			delete(out, id)
		}
		if len(judged.Open) > 0 {
			return out, cmp.Or(judged.Err, errUndecided)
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
	case "unused":
		unused, known := js.AsArray(state.Get("unused"))
		inWords(out, ids, texts(unused), "unused", usedIf(known))
	default:
		inWords(out, ids, texts(list(state.Get("revoked"))), "lost", "readable")
	}
	return out
}

// usedIf is the verdict about a document that may have been shown. Without an
// answer nobody knows.
func usedIf(known bool) string {
	if known {
		return "used"
	}
	return "untold"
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
