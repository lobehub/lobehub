package engine

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"slices"
	"strings"

	"github.com/lobehub/lobehub/go/agent/js"
	"github.com/lobehub/lobehub/go/loop/provider"
	"github.com/lobehub/lobehub/go/loop/rules"
	"github.com/lobehub/lobehub/go/loop/store"
)

// summary is a compression under way. Its messages belong to the group as
// soon as the group is open.
type summary struct {
	ID       string   `json:"id"`
	Rows     js.Array `json:"rows"`
	Groups   js.Array `json:"groups,omitempty"`
	Parent   string   `json:"parent"`
	Metadata object   `json:"metadata,omitempty"`
	// Tried counts the ways that failed.
	Tried int `json:"tried,omitempty"`
	// Failed are the strategies of these.
	Failed []any `json:"failed,omitempty"`
}

// compress writes a summary that takes the place of older messages. A failure
// does not end the turn: the request goes out as it was.
func (t *turn) compress(ctx context.Context) error {
	t.begin()
	t.openStep(modelStep)
	messages := t.messages()
	keep := rules.KeepRecentTokens(rules.CompressionThreshold(t.window(), messages))
	plan := rules.PlanSummary(t.withFirstAnswer(messages), t.withFirstAnswer(t.rows()), threadOf(t), keep)
	if plan != nil && plan.ParentID == t.Answer {
		plan.ParentID = t.Parent
	}
	if plan == nil || len(plan.MessageIDs)+len(plan.SourceGroupIDs) == 0 {
		return t.compressed(ctx, t.Parent)
	}
	if t.Summary == nil {
		opened, err := t.openSummary(ctx, plan)
		if err != nil {
			return err
		}
		if !opened {
			t.log.Warn("history is not summarized, some of it may not be read any more")
			return t.compressed(ctx, t.Parent)
		}
	}
	s := t.Summary
	cause := errors.New("some of the history may not be read any more")
	attempts := rules.SummaryAttempts(*t.Compress, t.model(), t.summarizer(), obj(t.plan.materials.Get("payload")).Get("toolChoice"))
	for s.Tried < len(attempts) {
		way := attempts[s.Tried]
		completion, err := t.summarize(ctx, plan, way, messages)
		if withoutText(completion, err) {
			err = &failure{thrown("Error", rules.EmptySummaryText)}
		}
		if err == nil {
			var denied bool
			if denied, err = t.readsRevoked(ctx, t.summarized(s)); err == nil && !denied {
				return t.finishSummary(ctx, s, way, completion)
			}
			if denied {
				break
			}
		}
		if !failedAttempt(err) {
			return err
		}
		s.Failed = append(s.Failed, way.Strategy)
		t.log.Warn("a summary failed", "strategy", way.Strategy, "error", err)
		s.Tried++
		cause = err
		if err = t.save(ctx, false); err != nil {
			return err
		}
	}
	t.happened(modelStep, js.Obj("error", errorOf(cause), "type", "compression_error"))
	t.write(write{Ungroup: s.ID})
	return t.compressed(ctx, t.Parent)
}

// withoutText reports a reply that is no summary. Why a model wrote nothing
// makes no difference here, and its thinking does not count.
func withoutText(completion *provider.Completion, err error) bool {
	var failed *provider.Failure
	if errors.As(err, &failed) {
		return completion != nil && slices.Contains([]string{"ModelEmptyCompletion", "ModelOutputLimitReached", "ModelRefusal"}, failed.Type)
	}
	return err == nil && (completion.AnswerFromThinking || strings.TrimSpace(completion.Content) == "")
}

// withFirstAnswer adds the empty answer LobeHub wrote before a turn started or
// went on after a decision. Its sizes and counts include that row; answers
// opened later are not in them. Messages that joined since come after it. A
// conversation that stays in memory never has it.
func (t *turn) withFirstAnswer(rows []any) []any {
	if t.Answer == "" || !t.Fresh || t.memory != nil {
		return rows
	}
	at := len(rows)
	for at > 0 && obj(rows[at-1]).Get("role") == "user" && obj(obj(rows[at-1]).Get("metadata")).Get("steer") == true {
		at--
	}
	return slices.Insert(slices.Clone(rows), at, any(js.Obj("id", t.Answer, "role", "assistant", "content", store.FirstAnswer)))
}

// failedAttempt reports an error that is about the summary and not the turn.
func failedAttempt(err error) bool {
	var failed *failure
	var upstream *provider.Failure
	var refused *provider.RefusedError
	return errors.As(err, &failed) || errors.As(err, &upstream) || errors.As(err, &refused)
}

func threadOf(t *turn) any {
	if thread := t.plan.start.GetScope().GetThreadId(); thread != "" {
		return thread
	}
	return nil
}

func (t *turn) window() any {
	card, _ := parseObject(t.plan.route.GetCardJson(), "model card")
	if window := card.Get("contextWindowTokens"); !js.IsUndefined(window) {
		return window
	}
	return nil
}

func (t *turn) summarizer() rules.Model {
	route := t.plan.start.GetCompression().GetSummaryRoute()
	return rules.Model{Provider: route.GetProvider(), ID: route.GetModel()}
}

// summarized are the rows and older summaries that a summary covers.
func (t *turn) summarized(s *summary) []any {
	var out []any
	taken := map[any]bool{}
	for _, id := range append(append([]any{}, s.Rows...), s.Groups...) {
		taken[id] = true
	}
	for _, row := range t.rows() {
		if taken[obj(row).Get("id")] {
			out = append(out, row)
		}
	}
	return out
}

func (t *turn) openSummary(ctx context.Context, plan *rules.SummaryPlan) (bool, error) {
	sum := sha256.Sum256(js.Stringify([]any{t.id, "summary", float64(t.Steps)}))
	s := &summary{ID: t.rowID(Row{Role: "compressedGroup", ID: "mg_" + hex.EncodeToString(sum[:])[:18]}), Rows: plan.MessageIDs, Groups: plan.SourceGroupIDs, Parent: str(plan.ParentID)}
	covered := t.summarized(s)
	if denied, err := t.readsRevoked(ctx, covered); err != nil || denied {
		return false, err
	}
	var rows, earlier []any
	withheld := map[any]bool{}
	for _, row := range covered {
		if obj(row).Get("role") != "compressedGroup" {
			rows = append(rows, row)
			continue
		}
		earlier = append(earlier, obj(obj(row).Get("metadata")).Get("resources"))
		for _, id := range list(obj(obj(row).Get("metadata")).Get("withheldDocumentReads")) {
			withheld[id] = true
		}
	}
	metadata := js.Obj()
	if resources := rules.CompressionResources(rows, earlier); resources != nil {
		metadata.Set("resources", resources)
	}
	if len(withheld) > 0 {
		metadata.Set("withheldDocumentReads", sortedKeys(withheld))
	}
	details := js.Obj("originalMessageCount", float64(len(s.Rows))).Assign(metadata)
	group := &store.Group{ID: s.ID, MessageIDs: texts(s.Rows), SourceIDs: texts(s.Groups), Details: rawOf(details)}
	if metadata.Len() > 0 {
		s.Metadata = metadata
		group.Metadata = rawOf(metadata)
	}
	t.Summary = s
	t.write(write{Group: group})
	if err := t.save(ctx, false); err != nil {
		if errors.Is(err, store.ErrGone) {
			// Somebody deleted one of the messages. The rest can still be sent.
			t.Summary, t.writes = nil, nil
			return false, nil
		}
		return false, err
	}
	t.show("compression_start", js.Obj("messageGroupId", s.ID, "messageIds", []any(s.Rows)))
	return true, nil
}

// summarize asks for the summary in one way.
func (t *turn) summarize(ctx context.Context, plan *rules.SummaryPlan, way rules.Attempt, messages []any) (*provider.Completion, error) {
	if t.leaving() {
		return nil, t.handOver(ctx)
	}
	request := &Request{Turn: t.id, Step: t.Steps, Start: t.plan.start, Route: t.plan.route, Attempt: 1, MaxAttempts: 1, Summary: true}
	var sources []string
	if way.Strategy == "warm_prefix" {
		p, _, err := t.build(ctx, messages, true)
		if err != nil {
			return nil, err
		}
		sources, request.Activations = p.sources, p.activations
		asked := append(append([]any{}, list(p.payload.Get("messages"))...), js.Obj("content", plan.Instruction(), "role", "user"))
		request.Payload = p.payload.With("messages", asked, "stream", true)
	} else {
		served := t.plan.route.GetModel()
		if way.Model != t.model() {
			request.Route, served = t.plan.start.GetCompression().GetSummaryRoute(), way.Model.ID
		}
		existing := []string{}
		var rows []any
		for _, row := range t.summarized(t.Summary) {
			if obj(row).Get("role") != "compressedGroup" {
				rows = append(rows, row)
			} else if text := str(obj(row).Get("content")); text != "" {
				existing = append(existing, text)
			}
		}
		payload := js.Obj("messages", plan.Request(rows, strings.Join(existing, "\n\n")), "model", served, "stream", true)
		if name := t.deploymentName(way.Model); name != "" {
			payload.Set("deploymentName", name)
		}
		if mode := obj(t.plan.materials.Get("payload")).Get("apiMode"); js.Truthy(mode) {
			payload.Set("apiMode", mode)
		}
		request.Payload = payload
	}
	if err := t.stillReadable(ctx, sources); err != nil {
		return nil, err
	}
	request.StartedAt = t.Now()
	t.Call = &llmCall{ID: t.NewID(), Started: request.StartedAt.UnixMilli(), Epoch: t.claim.Epoch, Model: way.Model}
	request.LLMCall = t.Call.ID
	if err := t.commit(ctx); err != nil {
		t.Call = nil
		return nil, err
	}
	completion, err := t.call(ctx, nil, t.timed(request))
	if err == nil {
		t.asked("completed", completion, nil, "strategy", way.Strategy)
	} else {
		t.asked("failed", completion, err, "strategy", way.Strategy)
	}
	t.Call = nil
	if err != nil && completion != nil && !errors.Is(err, ErrStopped) {
		t.log.Warn("a summary broke off", "error", err)
	}
	return completion, err
}

func (t *turn) finishSummary(ctx context.Context, s *summary, way rules.Attempt, completion *provider.Completion) error {
	if completion.Usage != nil {
		next := rules.Usage{Usage: t.Usage, Cost: t.Cost}.AddModelCall(way.Model.Provider, way.Model.ID, completion.Usage, 1, t.nowText())
		t.Usage, t.Cost = next.Usage, next.Cost
		t.countProgress()
	}
	scope := t.plan.start.GetScope()
	group := js.Obj("content", completion.Content, "id", s.ID, "metadata", js.Coalesce(objectOrNil(s.Metadata), nil), "threadId", threadOf(t), "topicId", scope.GetTopicId(), "updatedAt", t.nowText())
	t.summed(s, way, completion.Usage)
	if t.memory != nil {
		// The row of the answer that waits is among those it reads.
		waiting := js.Obj("id", t.Answer, "role", "assistant", "content", "")
		if t.Fresh {
			waiting.Set("content", store.FirstAnswer)
		}
		t.memory = t.memory.Compress(group, s.Rows, s.Groups, append(t.rows(), waiting))
		t.drop(memoryPrefix)
		t.change.Set[historyPart] = js.Stringify(t.memory.History)
	}
	t.rebase(t.talk.Compress(group, s.Rows, s.Groups))
	t.Found = nil
	t.write(write{Summarized: &summaryText{ID: s.ID, Text: completion.Content, Sources: texts(s.Groups)}})
	t.change.Progress = true
	t.show("compression_complete", js.Obj("messageGroupId", s.ID, "model", way.Model.ID, "provider", way.Model.Provider, "strategy", way.Strategy))
	return t.compressed(ctx, orElse(s.Parent, t.Parent))
}

// compressed goes on with the request.
func (t *turn) compressed(ctx context.Context, parent string) error {
	t.reportStep(modelStep, "running", true, t.Step-1, js.Obj())
	result := js.Obj("groupId", "", "parentMessageId", parent, "skipped", true)
	if t.before != nil {
		result = js.Obj("groupId", t.Summary.ID, "parentMessageId", parent)
	}
	t.closeStep(modelStep)
	t.ledTo("compression_result", result)
	t.Next, t.Compress, t.Summary, t.Summarized, t.Begun, t.Parent = asking, nil, nil, true, false, parent
	err := t.save(ctx, false)
	if err == nil && t.Idle != nil {
		t.Idle(t.id, nil)
	}
	return err
}

func texts(ids []any) []string {
	out := make([]string, 0, len(ids))
	for _, id := range ids {
		out = append(out, str(id))
	}
	return out
}
