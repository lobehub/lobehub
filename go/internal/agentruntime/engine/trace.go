package engine

import (
	"errors"
	"slices"
	"sync/atomic"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentruntime/state"
	"github.com/lobehub/lobehub/go/pkg/agentruntime"
	"github.com/lobehub/lobehub/go/pkg/contextengine"
	"github.com/lobehub/lobehub/go/pkg/conversationflow"
	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

// Recorder keeps what turns did, for people who look into it later.
type Recorder interface {
	// Open returns where to record a turn, or nil.
	Open(start *agentruntimev1.StartRequest) Record
}

// Record is the trace of one turn. What is added to it is saved together with
// the state it describes. It never fails, and waits for nothing outside of this
// process.
type Record interface {
	// Path is where the finished trace will be.
	Path() string
	Add(part Part)
	// Sent adds the body of a model request. It is called while the model is
	// asked, at the same time as the other methods.
	Sent(step int, llmCall string, body []byte)
	// Pending returns what was added since the last save. Last is part of it
	// only when this save succeeds.
	Pending(last ...Part) *state.Trace
	// Saved follows a save. Without room for it nothing was kept.
	Saved(kept bool)
	// Close gives up what was not saved. This worker is done with the turn.
	Close()
}

// Part is something about one step, in the words of the traces of the previous
// engine: some fields of a StepSnapshot. The lists and the contexts of several
// parts are joined, null takes a field away.
type Part struct {
	// Step counts from 0.
	Step   int
	Fields *js.Object
	// Last closes the step.
	Last     bool
	Assembly *Assembly
	// End describes the whole turn.
	End *js.Object
}

// Assembly is how the messages of a request came about.
type Assembly struct {
	// Input is what the context engine got.
	Input    *js.Object
	Messages []any
	Metadata *js.Object
	// Payload is the request before it is addressed, or nil.
	Payload *js.Object
}

// traced is how far the trace of a turn got.
type traced struct {
	// Step is the open step or the next one.
	Step    int    `json:"step"`
	Open    bool   `json:"open,omitempty"`
	Kind    string `json:"kind,omitempty"`
	Started int64  `json:"started,omitempty"`
	// Told is set once it is known what led to the step.
	Told bool `json:"told,omitempty"`
	// Round counts the replies asked for.
	Round int `json:"round,omitempty"`
	// Rows and Tools are how many rows and activated tools were there before the
	// step.
	Rows  int `json:"rows,omitempty"`
	Tools int `json:"tools,omitempty"`
	// Whole is set when the step has to repeat the conversation before it.
	Whole bool `json:"whole,omitempty"`
	// Changed are older rows that the step changed.
	Changed []string `json:"changed,omitempty"`
	// Wait is the last wait that a step led to.
	Wait string `json:"wait,omitempty"`
}

// clock says when a model request left and when the answer began.
type clock struct{ sent, first atomic.Int64 }

// openStep starts a step of the trace. It reports whether it is new.
func (t *turn) openStep(kind string) bool {
	s := &t.Trace
	if t.record == nil || s.Open {
		return false
	}
	s.Open, s.Kind, s.Started = true, kind, t.millis()
	if s.Step == 0 && !s.Told {
		scope := t.plan.start.GetScope()
		payload := js.Obj("assistantMessageId", t.plan.start.GetAssistantMessageId(), "isFirstMessage", true,
			"message", []any{js.Obj("content", js.Coalesce(t.talk.Row(t.plan.start.GetUserMessageId()).Get("content"), ""))},
			"parentMessageId", t.plan.start.GetUserMessageId(), "tools", t.plan.tools.Get("tools"))
		if scope.GetParentTurnId() != "" {
			payload.Set("parentOperationId", scope.GetParentTurnId())
		}
		t.ledTo("user_input", payload)
	}
	return true
}

// ledTo records why the next step happens.
func (t *turn) ledTo(phase string, payload any) {
	if t.record == nil {
		return
	}
	t.record.Add(t.cause(phase, payload))
}

func (t *turn) cause(phase string, payload any) Part {
	t.Trace.Told = t.Trace.Told || t.record != nil
	return Part{Step: t.Trace.Step, Fields: js.Obj("context", js.Obj("payload", payload, "phase", phase))}
}

// happened adds an event to the open step.
func (t *turn) happened(kind string, event object, more ...any) {
	if t.record == nil {
		return
	}
	t.openStep(kind)
	t.record.Add(Part{Step: t.Trace.Step, Fields: js.Obj("events", []any{event}).Assign(js.Obj(more...))})
}

// closeStep ends the open step.
func (t *turn) closeStep(kind string, more ...any) {
	if t.record != nil && t.Trace.Open {
		t.record.Add(t.closing(kind, js.Obj(more...)))
	}
}

func (t *turn) closing(kind string, more object) Part {
	s := &t.Trace
	now := t.millis()
	turn := js.Obj("schema", "turn.trace.v1", "iterationNo", float64(max(s.Round, 1)), "epoch", float64(t.claim.Epoch)).Assign(obj(more.Get("turn")))
	from := min(s.Rows, len(t.talk.Rows))
	fields := js.Obj(
		"stepIndex", float64(s.Step), "stepType", kind, "startedAt", float64(s.Started), "completedAt", float64(now),
		"executionTimeMs", float64(max(0, now-s.Started)), "externalRetryCount", float64(t.claim.Crashes),
		"messagesDelta", conversationflow.Shown(t.talk.Rows[from:]), "totalCost", 0.0, "totalTokens", 0.0,
	)
	switch {
	case t.before != nil:
		fields.Set("messagesBaseline", t.before).Set("isCompressionReset", true)
		// The rows are part of the new history.
		fields.Set("messagesDelta", []any{})
		s.Rows, s.Whole, s.Changed = 0, true, nil
	case s.Step == 0 || s.Whole:
		before := conversationflow.Transcript{Base: t.talk.Base, Rows: t.talk.Rows[:from]}
		fields.Set("messagesBaseline", before.Messages())
		if t.memory != nil && from == 0 {
			fields.Set("messagesBaseline", slices.DeleteFunc(t.memory.Messages(), func(message any) bool {
				id, own := obj(message).Get("id").(string)
				return own && t.isOwnRow(id)
			}))
		}
		s.Rows, s.Whole = len(t.talk.Rows), false
	default:
		s.Rows = len(t.talk.Rows)
	}
	if s.Step == 0 {
		fields.Set("toolsetBaseline", t.plan.tools)
	}
	var changed []any
	for _, id := range s.Changed {
		if row := t.rowOf(id); row != nil && !fields.Has("messagesBaseline") {
			changed = append(changed, row)
		}
	}
	if changed != nil {
		turn.Set("messagesChanged", changed)
	}
	if len(t.Activated) > s.Tools {
		fields.Set("activatedStepToolsDelta", slices.Clone([]any(t.Activated[s.Tools:])))
	}
	fields.Assign(more).Set("turn", turn)
	part := Part{Step: s.Step, Last: true, Fields: fields}
	*s = traced{Step: s.Step + 1, Round: s.Round, Rows: s.Rows, Whole: s.Whole, Tools: len(t.Activated), Wait: s.Wait}
	if t.Waiting != nil {
		s.Wait = t.Waiting.ID
	}
	t.before = nil
	return part
}

// touched notes that a row changed which the trace has already.
func (t *turn) touched(at int, id string) {
	if t.record != nil && at < t.Trace.Rows && !slices.Contains(t.Trace.Changed, id) {
		t.Trace.Changed = append(slices.Clip(t.Trace.Changed), id)
	}
}

// assembled records how a request was built.
func (t *turn) assembled(input object, built contextengine.Output, payload object) {
	if t.record == nil {
		return
	}
	t.record.Add(Part{Step: t.Trace.Step, Assembly: &Assembly{Input: input, Messages: built.Messages, Metadata: built.Metadata, Payload: payload}})
}

// timed returns the request with a clock that runs while it is out.
func (t *turn) timed(request *Request) *Request {
	t.clock = &clock{}
	if t.record == nil {
		return request
	}
	record, step, clock := t.record, t.Trace.Step, t.clock
	request.Sent = func(body []byte) {
		clock.sent.Store(t.millis())
		record.Sent(step, request.LLMCall, body)
	}
	return request
}

// asked records what became of the model request in flight.
func (t *turn) asked(status string, c *modelruntime.Completion, failed error, more ...any) {
	call := t.Call
	if t.record == nil || call == nil || call.Told {
		return
	}
	call.Told = true
	t.openStep(modelStep)
	row := js.Obj("llmCallId", call.ID, "epoch", float64(call.Epoch), "iterationNo", float64(max(t.Trace.Round, 1)),
		"model", call.Model.ID, "provider", call.Model.Provider, "status", status, "reservedAtMs", float64(call.Started))
	if t.clock != nil {
		timing := js.Obj()
		if at := t.clock.sent.Load(); at > 0 {
			timing.Set("providerSentAtMs", float64(at))
		}
		if at := t.clock.first.Load(); at > 0 {
			timing.Set("providerFirstEventAtMs", float64(at))
		}
		now := float64(t.millis())
		row.Set("completedAtMs", now).Set("timing", timing.Set("providerCompletedAtMs", now))
	}
	if c != nil {
		row.Set("finishReason", c.FinishReason)
		if c.Usage != nil {
			row.Set("usage", c.Usage)
		}
		if c.Speed != nil {
			row.Set("speed", c.Speed)
		}
	}
	if failed != nil {
		row.Set("error", errorOf(failed))
	}
	t.record.Add(Part{Step: t.Trace.Step, Fields: js.Obj("turn", js.Obj("llmCalls", []any{row.Assign(js.Obj(more...))}))})
}

// errorOf is an error as the events of the previous engine show it.
func errorOf(err error) any {
	var known *failure
	var upstream *modelruntime.Failure
	var refused *modelruntime.RefusedError
	switch {
	case errors.As(err, &known):
		return agentruntime.StoredError(known.value, "")
	case errors.As(err, &upstream):
		return agentruntime.StoredError(agentruntime.FailureValue(upstream, false), "")
	case errors.As(err, &refused):
		return js.Obj("type", refused.Type, "message", refused.Message)
	}
	return js.Obj("message", err.Error())
}

// replied closes the step of a reply.
func (t *turn) replied(out *agentruntime.Output, refused []refusal) {
	if t.record == nil {
		return
	}
	calls := out.ToolCalls
	t.happened(modelStep, llmResult(out, calls))
	payload := js.Obj("hasToolsCalling", len(out.Calls) > 0, "parentMessageId", t.Answer)
	if len(refused) > 0 {
		over := []any{}
		for _, one := range refused {
			item := js.Obj("id", one.ID, "limit", one.Limit)
			if one.Stale {
				item.Set("kind", "stale")
			}
			if len(one.Conflict) > 0 {
				names := []any{}
				for _, name := range one.Conflict {
					names = append(names, name)
				}
				item.Set("conflict", names)
			}
			over = append(over, item)
		}
		payload.Set("overBudgetToolCalls", over)
	}
	payload.Set("result", js.Obj("content", out.Content, "tool_calls", append([]any{}, calls...))).Set("toolsCalling", append([]any{}, out.Calls...))
	fields := js.Obj("turn", js.Obj("llmCallId", t.Call.ID))
	if out.Content != "" {
		fields.Set("content", out.Content)
	}
	if out.Thinking != "" {
		fields.Set("reasoning", out.Thinking)
	}
	if len(out.Calls) > 0 {
		short := []any{}
		for _, call := range out.Calls {
			item := js.Obj("apiName", obj(call).Get("apiName"), "arguments", obj(call).Get("arguments"))
			if id := obj(call).Get("id"); js.Truthy(id) {
				item.Set("id", id)
			}
			short = append(short, item.Set("identifier", obj(call).Get("identifier")))
		}
		fields.Set("toolsCalling", short)
	}
	for field, name := range map[string]string{
		"inputTokens": "totalInputTokens", "outputTokens": "totalOutputTokens", "totalTokens": "totalTokens", "totalCost": "cost",
	} {
		if n, ok := out.Usage.Get(name).(float64); ok {
			fields.Set(field, n)
		}
	}
	part := t.closing(modelStep, fields)
	if len(calls) > 0 {
		// Readers show the calls of a message as the model made them.
		rows := slices.Clone(list(part.Fields.Get("messagesDelta")))
		for i, row := range rows {
			if obj(row).Get("id") == t.Answer {
				rows[i] = obj(row).With("tool_calls", calls)
			}
		}
		part.Fields.Set("messagesDelta", rows)
	}
	t.record.Add(part)
	t.ledTo("llm_result", payload)
}

func llmResult(out *agentruntime.Output, calls []any) object {
	result := js.Obj("content", out.Content, "finishReason", out.FinishReason, "reasoning", out.Thinking, "tool_calls", append([]any{}, calls...))
	if out.Usage != nil {
		result.Set("usage", out.Usage)
	}
	return js.Obj("result", result, "type", "llm_result")
}

// condensed is what a compression looks like before it is carried out.
func (t *turn) condensed(messages []any) {
	c := t.Compress
	payload := js.Obj("cache", cacheOf(c), "currentTokenCount", c.Tokens, "messages", messages, "parentMessageId", t.Answer)
	if c.CheapOnly {
		payload.Set("cheapModelOnly", true)
	}
	t.closeStep(modelStep)
	t.ledTo("compression_required", payload)
}

func cacheOf(c *agentruntime.Compression) object {
	cache := js.Obj("ttlMs", c.Cache.TTL, "warm", c.Cache.Warm)
	if c.Cache.Gap != nil {
		cache.Set("gapMs", c.Cache.Gap)
	}
	return cache
}

// summed records a summary, before it takes the place of the older messages.
func (t *turn) summed(s *summary, way agentruntime.Attempt, usage object, took float64) {
	if t.record == nil {
		return
	}
	event := js.Obj("cache", cacheOf(t.Compress), "durationMs", took)
	if len(s.Failed) > 0 {
		event.Set("fallbackFrom", s.Failed)
	}
	event.Assign(js.Obj("groupId", s.ID, "model", way.Model.ID, "parentMessageId", s.Parent,
		"provider", way.Model.Provider, "strategy", way.Strategy, "type", "compression_complete"))
	if usage != nil {
		event.Set("usage", usage)
	}
	t.happened(modelStep, event)
	t.before = t.messages()
}

// ran records the result of a call.
func (t *turn) ran(call, result object, device any) {
	if t.record == nil {
		return
	}
	if result.Get("stop") == false {
		// It says nothing, and was not there before.
		result = result.Without("stop")
	}
	t.last = result
	entry := js.Obj("apiName", js.Coalesce(call.Get("apiName"), "unknown"), "executionTimeMs", js.Coalesce(result.Get("executionTime"), 0.0),
		"identifier", js.Coalesce(call.Get("identifier"), "unknown"), "isSuccess", result.Get("success") != false, "output", string(js.Stringify(result)))
	if _, ok := device.(float64); ok {
		entry.Set("deviceExecutionTimeMs", device)
	}
	t.happened(toolStep, js.Obj("id", call.Get("id"), "result", agentruntime.EventResult(result), "type", "tool_result"), "toolsResult", []any{entry})
}

// rounded closes the step of a round of calls.
func (t *turn) rounded() {
	if t.record == nil || !t.Trace.Open {
		return
	}
	r := t.Round
	defer func() {
		t.last = nil
		t.drop(lastPart)
	}()
	var calls []any
	cost := 0.0
	for _, s := range r.Steps {
		if s.Kind == agentruntime.StepAsk && s.Done {
			// What ran before the question was part of an earlier step.
			calls, cost = nil, 0
		}
		if s.Kind == agentruntime.StepRun || s.Kind == agentruntime.StepReject {
			calls = append(calls, s.Calls...)
		}
		for _, one := range s.Runs {
			cost += one.Cost
		}
	}
	if len(calls) != 1 {
		// The cost of several calls was only part of the total.
		t.closeStep(toolStep)
		t.ledTo("tools_batch_result", js.Obj("parentMessageId", r.Next, "toolCount", float64(len(calls))))
		return
	}
	t.closeStep(toolStep, "totalCost", cost)
	payload := js.Obj("parentMessageId", r.Next, "toolCall", calls[0], "toolCallId", obj(calls[0]).Get("id"))
	if t.last != nil {
		payload.Assign(js.Obj("data", t.last, "executionTime", t.last.Get("executionTime"), "isSuccess", js.Truthy(t.last.Get("success"))))
	}
	t.ledTo("tool_result", payload)
}

// askedPeople records that calls wait for a decision.
func (t *turn) askedPeople(calls []any) {
	if t.record == nil {
		return
	}
	t.happened(modelStep, js.Obj("operationId", t.id, "pendingToolsCalling", calls, "type", "human_approve_required"))
	t.happened(modelStep, js.Obj("toolCalls", calls, "type", "tool_pending"))
}

// allowed records which calls a person let run.
func (t *turn) allowed(calls []any, runs []*run) {
	if t.record == nil {
		return
	}
	t.closeStep(modelStep, "toolsResult", nil)
	// The previous engine began another operation here. This trace goes on, and
	// repeats the conversation as that one did.
	t.Trace.Whole = true
	switch len(calls) {
	case 0:
		t.ledTo("user_input", nil)
	case 1:
		t.ledTo("human_approved_tool", js.Obj("approvedToolCall", calls[0], "parentMessageId", runs[0].Row, "skipCreateToolMessage", true))
	default:
		rows := js.Obj()
		for i, call := range calls {
			rows.Set(js.String(obj(call).Get("id")), runs[i].Row)
		}
		t.ledTo("human_approved_tool", js.Obj("approvedToolCalls", calls, "parentMessageId", t.Round.Answer, "toolMessageIds", rows))
	}
}

// pausing closes the step that leads to a wait. What arrives while the turn
// waits is one more step.
func (t *turn) pausing() []Part {
	s := &t.Trace
	if t.record == nil || !s.Open || s.Wait == t.Waiting.ID {
		return nil
	}
	if t.Waiting.Status == forPeople {
		// The previous engine kept only the events of such a step.
		return []Part{t.closing(modelStep, js.Obj("toolsResult", nil))}
	}
	if t.Waiting.Client != nil {
		return []Part{t.closing(modelStep, js.Obj())}
	}
	pending, reason := []any{}, "client_tool_execution"
	for _, one := range t.Round.Steps {
		for i, r := range one.Runs {
			if r.Status == waits {
				pending = append(pending, one.Calls[i])
				if r.Reason != "client" {
					reason = "async_tool"
				}
			}
		}
	}
	event := js.Obj("canResume", true, "interruptedAt", t.nowText(), "reason", reason, "type", "interrupted")
	// The step after this one has the next number.
	last := Part{Step: s.Step, Fields: js.Obj("events", []any{event})}
	return []Part{last, t.closing(modelStep, js.Obj("toolsResult", nil, "turn", js.Obj("waitsFor", pending)))}
}

// ended describes how the turn ends.
func (t *turn) ended() []Part {
	if t.record == nil {
		return nil
	}
	e := t.End
	more, event, reason := js.Obj(), object(nil), e.Reason
	halted := e.Status == "done" && t.Round != nil && t.Round.Halt
	fresh := t.openStep(modelStep)
	kind := t.Trace.Kind
	switch e.Status {
	case "done":
		if halted && !fresh {
			// A tool ended the turn in its own step.
			kind = modelStep
			more.Set("toolsResult", nil)
			break
		}
		event = js.Obj("finalState", t.finalState(), "reason", orElse(e.FinishReason, e.Reason), "type", "done")
		if e.Detail != "" {
			event.Set("reasonDetail", e.Detail)
		}
		if e.FinishReason == "queued_message_interrupt" {
			more.Set("context", js.Obj("stepContext", js.Obj("hasQueuedMessages", true)))
		}
	case "interrupted":
		event = js.Obj("canResume", false, "interruptedAt", isoTime(t.Now()), "reason", "user_requested").Assign(e.Interruption).Set("type", "interrupted")
	default:
		event, reason = js.Obj("error", e.Error, "type", "error"), "error"
		if e.Status == "abandoned" {
			if fresh {
				kind = toolStep
			}
			more.Set("totalCost", t.Progress.Cost).Set("totalTokens", float64(t.Progress.TotalTokens))
		}
	}
	var parts []Part
	if event != nil {
		parts = append(parts, Part{Step: t.Trace.Step, Fields: js.Obj("events", []any{event})})
	}
	parts = append(parts, t.closing(kind, more))
	end := js.Obj("completedAt", float64(e.At), "completionReason", reason, "status", e.Status, "steps", float64(t.Trace.Step),
		"totalCost", t.Progress.Cost, "totalTokens", float64(t.Progress.TotalTokens))
	if e.Error != nil {
		end.Set("error", e.Error)
	}
	return append(parts, Part{Step: t.Trace.Step, End: end})
}

// finalState is the part of the last state that nothing else in a trace says.
func (t *turn) finalState() object {
	scope := t.plan.start.GetScope()
	state := js.Obj("cost", t.Cost, "lastModified", t.nowText(), "llmCalls", float64(t.Progress.LLMCalls),
		"modelRuntimeConfig", js.Obj("model", t.model().ID, "provider", t.model().Provider), "operationId", t.id,
		"origin", js.Obj("agentId", scope.GetAgentId(), "topicId", scope.GetTopicId(), "userId", scope.GetUserId()),
		"status", "done", "stepCount", float64(t.counted()), "usage", t.Usage)
	if most := t.plan.start.GetLimits().GetMaxSteps(); most > 0 {
		state.Set("maxSteps", float64(most))
	}
	if most := t.plan.start.GetLimits().GetMaxLlmCalls(); most > 0 {
		state.Set("maxLlmCalls", float64(most))
	}
	if len(t.Activated) > 0 {
		state.Set("activatedStepTools", []any(t.Activated))
	}
	if t.Guard != nil {
		state.Set("toolCallRepeatGuard", t.Guard)
	}
	if t.Forced != "" {
		state.Set("forceFinish", true)
	}
	return state
}

// tracePath is where the trace of an ended turn will be, or empty.
func (t *turn) tracePath() string {
	if t.record == nil || t.Trace.Step == 0 {
		return ""
	}
	return t.record.Path()
}
