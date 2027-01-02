package engine

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"slices"
	"strings"

	"github.com/lobehub/lobehub/go/internal/agentruntime/store"
	"github.com/lobehub/lobehub/go/pkg/agentruntime"
	"github.com/lobehub/lobehub/go/pkg/conversationflow"
	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

// summary is a compression under way. Its messages belong to the group as
// soon as the group is open.
type summary struct {
	ID       string   `json:"id"`
	Rows     js.Array `json:"rows"`
	Groups   js.Array `json:"groups,omitempty"`
	Parent   string   `json:"parent"`
	Metadata object   `json:"metadata,omitempty"`
	// Began is when it started to hold the turn, wherever it goes on.
	Began int64 `json:"began"`
	// Tried counts the ways that failed.
	Tried int `json:"tried,omitempty"`
	// Failed are the strategies of these.
	Failed []any `json:"failed,omitempty"`
	// Reply is what the model wrote, until the group has it.
	Reply *summaryReply `json:"reply,omitempty"`
}

type summaryReply struct {
	Text  rawText `json:"text"`
	Usage object  `json:"usage,omitempty"`
}

// compress writes a summary that takes the place of older messages. A failure
// does not end the turn: the request goes out as it was.
func (t *turn) compress(ctx context.Context) error {
	t.begin()
	t.openStep(modelStep)
	began, messages := t.millis(), t.messages()
	keep := agentruntime.KeepRecentTokens(agentruntime.CompressionThreshold(t.window(), messages))
	rows, _, err := t.unsummarized(ctx)
	if err != nil {
		return err
	}
	plan := agentruntime.PlanSummary(t.withFirstAnswer(messages), t.withFirstAnswer(rows), threadOf(t), keep)
	if plan != nil && plan.ParentID == t.Answer {
		plan.ParentID = t.Parent
	}
	if plan == nil || len(plan.MessageIDs)+len(plan.SourceGroupIDs) == 0 {
		return t.compressed(ctx, t.Parent)
	}
	if t.Summary == nil {
		opened, err := t.openSummary(ctx, plan, began)
		if err != nil {
			return err
		}
		if !opened {
			t.log.Warn("history is not summarized, some of it may not be read any more")
			return t.compressed(ctx, t.Parent)
		}
	}
	s := t.Summary
	if s.Began == 0 {
		// An older version of the engine did not write it down.
		s.Began = began
	}
	cause := errors.New("some of the history may not be read any more")
	attempts := agentruntime.SummaryAttempts(*t.Compress, t.model(), t.summarizer(), obj(t.plan.materials.Get("payload")).Get("toolChoice"))
	away := firstAway
	for s.Tried < len(attempts) {
		way := attempts[s.Tried]
		if s.Reply == nil {
			completion, failed := t.summarize(ctx, plan, way, messages)
			if gone := (*hostGoneError)(nil); errors.As(failed, &gone) {
				if t.goesAgain(gone) {
					if err = t.hostAway(ctx, &away, gone); err != nil {
						return err
					}
					continue
				}
				failed = gone.failed()
			}
			if withoutText(completion, failed) {
				failed = &failure{thrown("Error", agentruntime.EmptySummaryText)}
			}
			if err = failed; err == nil {
				s.Reply = &summaryReply{Text: rawText(completion.Content), Usage: completion.Usage}
				if err = t.save(ctx, false); err != nil {
					return err
				}
			}
		}
		if s.Reply != nil {
			denied, err := t.readsRevoked(ctx, t.summarized(s))
			if err != nil && !errors.Is(err, ErrStopped) {
				return err
			}
			if denied || err != nil {
				// A turn that stops does not need it any more.
				break
			}
			return t.finishSummary(ctx, s, way)
		}
		if !failedAttempt(err) {
			return err
		}
		s.Failed = append(s.Failed, way.Strategy)
		t.log.Warn("a summary failed", "strategy", way.Strategy, "error", modelruntime.Brief(err))
		s.Tried++
		cause = err
		if err = t.save(ctx, false); err != nil {
			return err
		}
	}
	return t.skipSummary(ctx, s, cause)
}

// skipSummary goes on without the summary under way.
func (t *turn) skipSummary(ctx context.Context, s *summary, cause error) error {
	t.compressionFailed(s, cause)
	t.write(write{Ungroup: s.ID})
	return t.compressed(ctx, t.Parent)
}

// withoutText reports a reply that is no summary. Why a model wrote nothing
// makes no difference here, and its thinking does not count.
func withoutText(completion *modelruntime.Completion, err error) bool {
	var failed *modelruntime.Failure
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
	var upstream *modelruntime.Failure
	var refused *modelruntime.RefusedError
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

// summarizer is the cheaper model for summaries as people know it, like model.
func (t *turn) summarizer() agentruntime.Model {
	compression := t.plan.start.GetCompression()
	route := compression.GetSummaryRoute()
	return agentruntime.Model{Provider: route.GetProvider(), ID: orElse(compression.GetSummaryModel(), route.GetModel())}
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

func (t *turn) openSummary(ctx context.Context, plan *agentruntime.SummaryPlan, began int64) (bool, error) {
	sum := sha256.Sum256(js.Stringify([]any{t.id, "summary", float64(t.Steps)}))
	s := &summary{ID: t.rowID(Row{Role: "compressedGroup", ID: "mg_" + hex.EncodeToString(sum[:])[:18]}), Rows: plan.MessageIDs, Groups: plan.SourceGroupIDs, Parent: str(plan.ParentID), Began: began}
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
	if resources := agentruntime.CompressionResources(rows, earlier); resources != nil {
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
		if withoutSummary(err) {
			// The messages can still be sent as they are.
			t.Summary, t.writes = nil, nil
			t.compressionFailed(s, t.summaryLost(err, "Compression selection is unavailable or already grouped"))
			return false, nil
		}
		return false, err
	}
	t.show("compression_start", js.Obj("messageGroupId", s.ID, "messageIds", []any(s.Rows)))
	return true, nil
}

// opensSummary reports that the next change of the database is to open the
// summary under way.
func (t *turn) opensSummary() bool {
	return t.Summary != nil && len(t.writes) > 0 && t.writes[0].Group != nil && t.writes[0].Group.ID == t.Summary.ID
}

// storesSummary reports the same of storing its text.
func (t *turn) storesSummary() bool {
	return t.Summary != nil && len(t.writes) > 0 && t.writes[0].Summarized != nil && t.writes[0].Summarized.ID == t.Summary.ID
}

// summaryLost is what the trace shows about a summary that was not stored. Gone
// says it for one whose messages were deleted.
func (t *turn) summaryLost(err error, gone string) error {
	refused := store.Refused(err)
	if refused == nil {
		return &failure{thrown("Error", gone)}
	}
	t.log.Error("the database refused a summary, the turn goes on without", "error", refused)
	return &failure{refusalOf(err, refused)}
}

// summarize asks for the summary in one way.
func (t *turn) summarize(ctx context.Context, plan *agentruntime.SummaryPlan, way agentruntime.Attempt, messages []any) (*modelruntime.Completion, error) {
	if t.leaving() {
		return nil, t.handOver(ctx)
	}
	request := &Request{Turn: t.id, Step: t.Steps, Start: t.plan.start, Route: t.plan.route, Model: way.Model.ID, Attempt: 1, MaxAttempts: 1, Summary: true}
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
		if way.Model != t.model() {
			request.Route = t.plan.start.GetCompression().GetSummaryRoute()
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
		payload := js.Obj("messages", plan.Request(rows, strings.Join(existing, "\n\n")), "model", request.Route.GetModel(), "stream", true)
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
	t.Call = t.name(request.Route, llmCall{ID: t.NewID(), Started: request.StartedAt.UnixMilli(), Epoch: t.claim.Epoch, Model: way.Model}, 1)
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
	if gone := (*hostGoneError)(nil); errors.As(err, &gone) {
		return nil, err
	}
	t.Call = nil
	if err != nil && completion != nil && !errors.Is(err, ErrStopped) {
		t.log.Warn("a summary broke off", "error", modelruntime.Brief(err))
	}
	return completion, err
}

func (t *turn) finishSummary(ctx context.Context, s *summary, way agentruntime.Attempt) error {
	text, usage := string(s.Reply.Text), s.Reply.Usage
	// The conversation changes only once the summary is there: without it the turn
	// needs the messages.
	t.write(write{Summarized: &summaryText{ID: s.ID, Text: text, Sources: texts(s.Groups)}})
	if err := t.save(ctx, false); err != nil {
		if !withoutSummary(err) {
			return err
		}
		t.writes = nil
		return t.skipSummary(ctx, s, t.summaryLost(err, "Compression group is gone"))
	}
	if usage != nil {
		next := agentruntime.Usage{Usage: t.Usage, Cost: t.Cost}.AddModelCall(way.Model.Provider, way.Model.ID, usage, 1, t.nowText())
		t.Usage, t.Cost = next.Usage, next.Cost
		t.countProgress()
	}
	t.BrokenOff = 0
	took := t.countCompression(s)
	_, others, err := t.unsummarized(ctx)
	if err != nil {
		return err
	}
	group := t.groupOf(s.ID, text, objectOrNil(s.Metadata))
	t.summed(s, way, usage, took)
	base := t.talk
	if t.memory != nil {
		next := t.memory
		for _, other := range others {
			if t.memory.Shares(other.members) {
				next = next.Compress(other.group, other.covers, other.covers, t.rows())
			}
			base = conversationflow.Transcript{Base: base.Compress(other.group, other.covers, other.covers)}
		}
		t.keepMemory(next.Compress(group, s.Rows, s.Groups, t.rows()))
		// Beside a new base it is read from here, changed or not.
		t.change.Set[historyPart] = js.Stringify(t.memory.History)
	}
	t.rebase(base.Compress(group, s.Rows, s.Groups))
	t.Found = nil
	t.change.Progress = true
	t.show("compression_complete", js.Obj("messageGroupId", s.ID, "model", way.Model.ID, "provider", way.Model.Provider, "strategy", way.Strategy))
	return t.compressed(ctx, orElse(s.Parent, t.Parent))
}

func (t *turn) compressionFailed(s *summary, cause error) {
	t.happened(modelStep, js.Obj("durationMs", t.countCompression(s), "error", errorOf(cause), "type", "compression_error"))
}

// countCompression counts a compression that ended, and returns the milliseconds it took.
func (t *turn) countCompression(s *summary) float64 {
	took := float64(t.millis() - s.Began)
	t.Usage = agentruntime.Usage{Usage: t.Usage, Cost: t.Cost}.AddCompression(took).Usage
	return took
}

func (t *turn) groupOf(id, summary string, metadata any) object {
	return js.Obj("content", summary, "id", id, "metadata", js.Coalesce(metadata, nil), "threadId", threadOf(t), "topicId", t.plan.start.GetScope().GetTopicId(), "updatedAt", t.nowText())
}

// foreign is a summary that another turn wrote, with the messages and older
// summaries of this conversation it covers.
type foreign struct {
	group           object
	members, covers []any
}

// unsummarized are the rows that no other turn has put into a summary, and the
// summaries of the others. Members of a group that answer side by side share a
// history, and each one goes on with it in memory. Any other turn is the only
// one on its conversation.
func (t *turn) unsummarized(ctx context.Context) (rows []any, others []foreign, err error) {
	rows = t.rows()
	if t.memory == nil {
		return rows, nil, nil
	}
	// An older summary gave its messages to the one that replaced it.
	stands, ids := map[string]any{}, []string{}
	for _, row := range slices.Concat(t.messages(), rows) {
		id, member := obj(row).Get("id"), str(conversationflow.Member(row))
		if member != "" && stands[member] == nil {
			stands[member], ids = id, append(ids, member)
		}
	}
	var found []store.Summary
	err = t.insist(ctx, func(ctx context.Context) (err error) {
		found, err = t.Store.Summaries(ctx, t.row, ids)
		return err
	})
	if err != nil {
		return nil, nil, err
	}
	taken := map[any]bool{}
	for _, one := range found {
		var metadata any
		if len(one.Metadata) > 0 {
			if metadata, err = js.Parse(string(one.Metadata)); err != nil {
				return nil, nil, err
			}
		}
		other := foreign{group: t.groupOf(one.ID, one.Content, metadata)}
		for _, member := range one.MessageIDs {
			other.members = append(other.members, member)
			if id := stands[member]; id != one.ID {
				other.covers = append(other.covers, id)
			}
		}
		if len(other.covers) == 0 || t.Summary != nil && one.ID == t.Summary.ID {
			continue
		}
		for _, id := range other.covers {
			taken[id] = true
		}
		// While it is not written, its messages stay.
		if !one.Pending {
			others = append(others, other)
		}
	}
	return slices.DeleteFunc(rows, func(row any) bool { return taken[obj(row).Get("id")] }), others, nil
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
