package engine

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/lobehub/lobehub/go/internal/agentruntime/store"
	"github.com/lobehub/lobehub/go/pkg/agentruntime"
	"github.com/lobehub/lobehub/go/pkg/contextengine"
	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

// prompt is a model request before it is addressed.
type prompt struct {
	payload     object
	activations object
	offer       *agentruntime.ToolOffer
	accounting  object
	// sources are what the added context was made from.
	sources []string
	// replays is set when the model reads its earlier reasoning again.
	replays bool
}

// model is what the turn runs on as people and the model itself know it. The
// route can lead to another one.
func (t *turn) model() agentruntime.Model {
	id := str(t.plan.selected().Get("model"))
	return agentruntime.Model{Provider: t.plan.route.GetProvider(), ID: orElse(id, t.plan.route.GetModel())}
}

// ask requests the next reply, or finds that history has to be summarized
// first.
func (t *turn) ask(ctx context.Context) error {
	if t.Reply != nil {
		// Another worker got it.
		return t.take(ctx, t.Reply, t.messages())
	}
	if t.leaving() {
		return t.handOver(ctx)
	}
	if !t.admitted {
		if err := t.mayGoOn(ctx); err != nil {
			return err
		}
	}
	t.admitted = false
	if err := t.switchModel(ctx); err != nil {
		return err
	}
	t.begin()
	if t.Answer == "" {
		if err := t.openAnswer(ctx); err != nil {
			return err
		}
	}
	if t.openStep(modelStep) {
		t.Trace.Round++
	}
	messages := t.messages()
	p, compress, err := t.build(ctx, messages, false)
	if err != nil {
		return err
	}
	if compress != nil {
		t.Next, t.Compress, t.Begun = compressing, compress, false
		t.condensed(messages)
		return t.save(ctx, false)
	}
	r, err := t.request(ctx, p)
	if err != nil {
		return err
	}
	return t.take(ctx, r, messages)
}

// openAnswer adds the row the next reply is written to.
func (t *turn) openAnswer(ctx context.Context) error {
	next := t.nextAnswer()
	t.write(write{Open: next})
	return t.save(ctx, false)
}

func (t *turn) nextAnswer() *store.NewAnswer {
	t.Answers++
	t.Answer = t.answerID(t.Answers)
	return &store.NewAnswer{
		ID: t.Answer, ParentID: t.Parent, Model: t.model().ID, Provider: t.model().Provider,
		Metadata: rawOf(js.Obj("operationId", t.id)),
	}
}

func (t *turn) choice() agentruntime.ToolChoice {
	execution := obj(t.plan.materials.Get("execution"))
	device := t.plan.device.GetId() != "" && (execution == nil || execution.Get("kind") == "device-unrouted")
	return agentruntime.ToolChoice{
		Set: t.plan.tools, Activated: t.Activated, Device: device, Allowed: t.plan.allowed(), Finishing: t.Forced != "",
		Alone: t.plan.alone(), Restricted: obj(t.plan.materials.Get("restricted")),
	}
}

// build assembles the request, or decides that history is too long for it. The
// request for a summary is never too long, and adds nothing to the context.
func (t *turn) build(ctx context.Context, messages []any, summary bool) (*prompt, *agentruntime.Compression, error) {
	return t.assemble(ctx, messages, summary, false)
}

// assemble is build. Looked is set when the host was just asked for everything
// that the request shows.
func (t *turn) assemble(ctx context.Context, messages []any, summary, looked bool) (*prompt, *agentruntime.Compression, error) {
	var (
		model     = t.model()
		offer     = t.Names.Offer(t.choice())
		facts     = obj(t.plan.materials.Get("model"))
		params    = contextengine.ModelParams(facts.With("model", t.plan.route.GetModel(), "provider", model.Provider), obj(facts.Get("facts")))
		card, err = parseObject(t.plan.route.GetCardJson(), "model card")
	)
	if err != nil {
		return nil, nil, err
	}
	if !looked {
		if _, err = t.look(ctx, messages, summary, offer, params); err != nil {
			return nil, nil, err
		}
	}
	plan := t.plan
	window := card.Get("contextWindowTokens")
	if js.IsUndefined(window) {
		window = nil
	}
	threshold := agentruntime.CompressionThreshold(window, messages)
	var static []any
	if t.Forced == "" {
		static = list(plan.tools.Get("tools"))
	}
	previews := agentruntime.PlanPreviews(messages, static, threshold)

	replays := js.Truthy(params.Get("shouldReplayAssistantReasoning"))
	shown := messages
	if !replays {
		shown = contextengine.StripReasoning(messages)
	}
	replay, err := t.replay(ctx, messages)
	if err != nil {
		return nil, nil, err
	}
	input := plan.input().With(
		"messages", contextengine.WithReplays(shown, replay.others), "contextReplay", replay.input,
		"capabilities", params.Get("capabilities"), "historyCount", params.Get("historyCount"),
		"enableAgentMode", params.Get("enableAgentMode"), "modelDisplayName", params.Get("modelDisplayName"),
		"modelKnowledgeCutoff", params.Get("modelKnowledgeCutoff"), "model", model.ID, "provider", model.Provider,
		"forceFinish", t.Forced != "", "attachmentPreviewFileIds", js.Undefined,
		"toolsConfig", js.Obj("manifests", values(offer.Prompt), "tools", append([]any{}, offer.Enabled...)),
		"toolDiscoveryConfig", js.Undefined,
	)
	if selected := plan.selected(); selected != nil {
		input.Set("modelDisplayName", selected.Get("modelDisplayName")).Set("modelKnowledgeCutoff", selected.Get("modelKnowledgeCutoff"))
	}
	if len(previews) > 0 {
		input.Set("attachmentPreviewFileIds", anys(previews))
	}
	if offer.Discovery != nil {
		input.Set("toolDiscoveryConfig", t.discovery(offer.Discovery))
	}
	// The list lives in the results of the tools that change it.
	if todos := agentruntime.LatestTodos(messages, t.nowText()); todos != nil {
		input.Set("planTodo", js.Obj("enabled", true).Assign(obj(input.Get("planTodo"))).Set("todos", todos))
	}
	if todo := obj(input.Get("planTodo")); todo != nil {
		input.Set("planTodo", todo.With("injectTodos", contextengine.InjectTodos(shown, t.Step-1)))
	}
	t.withSandbox(input, offer)
	reminded := t.withReminder(input, offer, messages)
	withoutHidden(input)
	env := contextengine.Env{
		Now: t.Now(), LiteralMark: t.Mark, ToolNameMaxLength: t.Names.MaxLength,
		ValidateSources: func(ctx context.Context, ids []string) ([]string, error) {
			return t.revoked(ctx, ids)
		},
	}
	if t.trial == nil {
		env.FindDeletedSources = t.deletedSources
		env.FindHeldDocuments = t.heldDocuments
	}
	built, err := contextengine.Build(ctx, input, env)
	if err != nil {
		return nil, nil, buildFailed(ctx, err)
	}
	before := t.filled
	if t.filled = t.showsLive(built.Filled); t.filled && !before && !looked {
		// Such as the instructions of a skill that the model just activated.
		changed, err := t.look(ctx, messages, summary, offer, params)
		if err != nil {
			return nil, nil, err
		}
		if changed {
			return t.assemble(ctx, messages, summary, true)
		}
	}
	accounting := agentruntime.RequestTokens(built.Messages, offer.Tools)
	if t.trial != nil {
		t.trial.accounting, t.trial.output = accounting, t.payload(built.Messages, offer, params).Get("max_tokens")
		by := obj(accounting.Get("bySource"))
		system, others := built.Parts()
		t.trial.system = agentruntime.SourceParts(sources(system), tokenField(accounting, "system"), "other")
		t.trial.history = agentruntime.SourceParts(sources(others), tokenField(by, "content"), "conversation")
		t.trial.tools = agentruntime.ToolParts(offer.Tools)
	}
	if !summary && !t.Summarized && plan.start.GetCompression().GetEnabled() {
		// The answer that waits must not count as the last reply.
		summary := plan.start.GetCompression().GetSummaryRoute()
		summaryCard, _ := parseObject(summary.GetCardJson(), "model card")
		if compress := agentruntime.ChooseCompression(agentruntime.CompressionInput{
			Accounting: accounting, Messages: t.withFirstAnswer(messages), Previews: previews, Window: window, Model: model, PendingID: t.Answer,
			Summarizer: t.summarizer(), ModelRate: agentruntime.InputRate(card.Get("pricing")), SummarizerRate: agentruntime.InputRate(summaryCard.Get("pricing")),
			Now: float64(t.millis()),
		}); compress != nil {
			if t.trial != nil {
				t.trial.compress = true
			}
			t.assembled(input, built, nil)
			return nil, compress, nil
		}
	}
	if t.trial != nil {
		return nil, nil, nil
	}
	if !summary {
		if built, err = t.commitReplay(ctx, input, env, built); err != nil {
			return nil, nil, err
		}
	}
	if t.sentByHost(summary) && !t.withdrawn && !reminded {
		// It would still hold what was withdrawn since, and lack the reminder of
		// a turn that waited to start.
		first, err := js.Parse(plan.start.GetContext().GetFirstMessagesJson())
		if err != nil {
			return nil, nil, unreadable(err)
		}
		if own, theirs := js.StableDigest(built.Messages), js.StableDigest(first); own != theirs {
			t.log.Warn("the context differs from the one LobeHub built", "own", own, "expected", theirs)
		}
		built.Messages = list(first)
	}
	if !slices.ContainsFunc(built.Messages, func(m any) bool { return obj(m).Get("role") != "system" }) {
		return nil, nil, &failure{thrown("Error", fmt.Sprintf("call_llm produced no non-system messages for %s/%s (topic=%s, step=%d); refusing to dispatch",
			model.Provider, model.ID, plan.start.GetScope().GetTopicId(), t.Step-1))}
	}
	activations, err := contextengine.ToolActivationContext(ctx, input, env,
		contextengine.Activations{Steps: t.Activated, InitialToolIDs: list(plan.tools.Get("enabledToolIds"))}, built.Messages)
	if err != nil {
		return nil, nil, buildFailed(ctx, err)
	}
	p := &prompt{payload: t.payload(built.Messages, offer, params), activations: activations, offer: offer, accounting: accounting, replays: replays}
	for _, id := range list(built.Snapshot.Get("sourceIds")) {
		p.sources = append(p.sources, str(id))
	}
	if !summary {
		t.assembled(input, built, p.payload)
	}
	return p, nil, nil
}

// payload is what the previous engine passed to the model runtime.
func (t *turn) payload(messages []any, offer *agentruntime.ToolOffer, params object) object {
	extra, model := obj(t.plan.materials.Get("payload")), t.model()
	payload := js.Obj("messages", messages, "model", t.plan.route.GetModel(), "tools", js.Undefined)
	if len(offer.Tools) > 0 {
		payload.Set("tools", offer.Tools)
		if choice := extra.Get("toolChoice"); js.Truthy(choice) {
			payload.Set("tool_choice", choice)
		}
	}
	if mode := extra.Get("apiMode"); js.Truthy(mode) {
		payload.Set("apiMode", mode)
	}
	payload.Assign(obj(params.Get("resolvedExtendParams")))
	if stream, ok := params.Get("stream").(bool); ok {
		payload.Set("stream", stream)
	}
	if most := agentruntime.MostOutput(t.cards(), model, payload.Get("reasoning_effort"), payload.Get("max_tokens")); most > 0 {
		payload.Set("max_tokens", most)
	}
	if keep, ok := params.Get("preserveThinkingForPayload").(bool); ok {
		payload.Set("preserveThinking", keep)
	}
	if name := t.deploymentName(model); name != "" {
		payload.Set("deploymentName", name)
	}
	if !payload.Has("stream") {
		payload.Set("stream", true)
	}
	return payload
}

// cards describe the model that was selected.
func (t *turn) cards() []any {
	if selected := t.plan.selected(); selected != nil {
		return list(selected.Get("cards"))
	}
	return list(obj(obj(t.plan.materials.Get("model")).Get("facts")).Get("cards"))
}

// deploymentName is sent where a model answers to a name of the user's own.
func (t *turn) deploymentName(model agentruntime.Model) string {
	if !slices.Contains([]string{"azure", "spark", "volcengine"}, model.Provider) {
		return ""
	}
	for _, item := range t.cards() {
		card := obj(item)
		if card.Get("providerId") == model.Provider && (card.Get("id") == model.ID || card.Get("deploymentName") == model.ID) {
			return str(card.Get("deploymentName"))
		}
	}
	return ""
}

// discovery adds what LobeHub knows about tools to the ones that can be
// activated, for example which credentials are connected.
func (t *turn) discovery(found object) object {
	notes := obj(t.plan.input().Get("toolDiscoveryNotes"))
	if notes == nil {
		return found
	}
	tools := slices.Clone(list(found.Get("availableTools")))
	for i, tool := range tools {
		if own := obj(notes.Get(str(obj(tool).Get("identifier")))); own != nil {
			tools[i] = obj(tool).Clone().Assign(own)
		}
	}
	return found.With("availableTools", tools)
}

// request sends the prompt until a model answers or the error is final. A reply
// of a stopped model has what arrived until then.
func (t *turn) request(ctx context.Context, p *prompt) (_ *modelReply, err error) {
	t.partial = nil
	asked := t.inquire()
	defer func() { asked.over(err) }()
	for away := firstAway; ; {
		if err := t.stillReadable(ctx, p.sources); err != nil {
			return nil, err
		}
		started := t.Now()
		t.Call = t.name(t.plan.route, llmCall{ID: t.NewID(), Started: started.UnixMilli(), Epoch: t.claim.Epoch, Model: t.model()}, t.Failed+1)
		if err := t.commit(ctx); err != nil {
			t.Call = nil
			return nil, err
		}
		t.show("stream_start", js.Obj("assistantMessage", t.seed(), "model", t.model().ID, "provider", t.model().Provider))
		completion, err := t.call(ctx, p, t.timed(&Request{
			Turn: t.id, LLMCall: t.Call.ID, Step: t.Steps, Start: t.plan.start, Route: t.plan.route, Model: t.model().ID, Payload: p.payload, Activations: p.activations,
			Attempt: t.Failed + 1, MaxAttempts: agentruntime.MaxModelAttempts(t.model().Provider), StartedAt: started,
			Closing: t.Forced != "",
		}))
		stopped := errors.Is(err, ErrStopped)
		if err == nil || stopped {
			asked.tried(completion)
			t.Failed++
			if stopped {
				t.asked("failed", completion, nil, "stopped", true)
				asked.over(err)
			} else {
				t.asked("completed", completion, nil)
			}
			if completion == nil {
				t.countCall(nil, t.Failed)
				return nil, err
			}
			r := t.replyOf(p, completion, stopped)
			if r.hasData() {
				// Storing its images takes time. The reply must not get lost in it.
				t.Reply = r
				if err = t.save(ctx, false); err != nil {
					return nil, err
				}
			}
			return r, nil
		}
		var gone *hostGoneError
		if errors.As(err, &gone) {
			if t.goesAgain(gone) {
				t.asked("unknown", completion, nil)
				if err = t.hostAway(ctx, &away, gone); err != nil {
					return nil, err
				}
				continue
			}
			err = gone.failed()
		}
		if relays(t.plan.route) && completion != nil && completion.Content+completion.Thinking != "" {
			t.partial = completion
		}
		var missing *noClientError
		if errors.As(err, &missing) {
			if !askedNobody(missing.Failure) {
				t.Failed++
			}
			t.asked("failed", completion, err)
			// Before the step ends. The wait itself is no attempt.
			asked.over(err)
			if err = t.waitForClient(ctx, missing); err == nil {
				err = errChanged // Something arrived, so the turn looks at it first.
			}
			return nil, err
		}
		asked.tried(completion)
		if err = t.retry(ctx, p, completion, err); err != nil {
			return nil, err
		}
	}
}

// seed is what a browser needs to show the answer before it reads the row.
func (t *turn) seed() object {
	scope := t.plan.start.GetScope()
	seed := js.Obj("id", t.Answer, "agentId", scope.GetAgentId(), "createdAt", float64(t.millis()))
	if scope.GroupId != nil {
		seed.Set("groupId", scope.GetGroupId())
	}
	seed.Set("model", t.model().ID).Set("parentId", t.Parent).Set("provider", t.model().Provider).Set("role", "assistant")
	if scope.ThreadId != nil {
		seed.Set("threadId", scope.GetThreadId())
	}
	return seed.Set("topicId", scope.GetTopicId())
}

// stillReadable fails when the turn lost access to something in its request.
func (t *turn) stillReadable(ctx context.Context, sources []string) error {
	revoked, err := t.revoked(ctx, sources)
	if err == nil && len(revoked) > 0 {
		err = &failure{thrown("Error", "Context source access revoked before dispatch")}
	}
	return err
}

// call runs one attempt while signals keep arriving. A request for a summary
// has no prompt.
func (t *turn) call(ctx context.Context, p *prompt, request *Request) (*modelruntime.Completion, error) {
	ctx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	type result struct {
		completion *modelruntime.Completion
		err        error
	}
	done := make(chan result, 1)
	stream := t.update("stream_chunk", t.Answer, nil)
	executors := obj(t.plan.tools.Get("executorMap"))
	check := time.NewTicker(t.Recheck)
	defer check.Stop()
	clock, send, wait := t.clock, t.caller(request), t.watchWait(request)
	go func() {
		var calls modelruntime.ToolCalls
		completion, err := send(ctx, request, func(event modelruntime.Event) error {
			wait.wrote(event)
			clock.first.CompareAndSwap(0, t.millis())
			if t.Viewer == nil || request.Summary {
				return nil
			}
			next := stream
			next.Data = event
			if event.Type == "tool_calls" {
				// The calls so far, under the names people know.
				next.Data = modelruntime.Event{Type: "tool_calls", ID: event.ID, Data: named(t.Names, calls.Add(event.Data), p, executors)}
			}
			t.Viewer.Show(t.id, next)
			return nil
		})
		wait.close()
		done <- result{completion, err}
	}()
	for {
		select {
		case r := <-done:
			if cause := context.Cause(ctx); r.err != nil && cause != nil {
				r.err = cause
			}
			if _, gone := GatewayLeft(r.err); !gone {
				t.AwaySince = 0
			}
			return r.completion, r.err
		case <-t.signaled:
			if err := t.hear(ctx); err != nil && ctx.Err() == nil {
				t.log.Warn("signals could not be read", "error", err)
				continue
			}
			if t.Stop != nil {
				cancel(ErrStopped)
			}
		case <-check.C:
			if reason, err := t.Access.Allowed(ctx, t.plan.start); err == nil && reason != nil {
				cancel(t.denied(reason))
			}
		}
	}
}

// accessTime is how often a long reply looks whether its people still may.
const accessTime = 90 * time.Second

// retry waits before the next attempt, or returns the error that ends the
// turn.
func (t *turn) retry(ctx context.Context, p *prompt, completion *modelruntime.Completion, err error) error {
	var failed *modelruntime.Failure
	if !errors.As(err, &failed) {
		// The request could not be made. Nothing upstream is to blame.
		var refused *modelruntime.RefusedError
		if !errors.As(err, &refused) {
			return err
		}
		failed = &modelruntime.Failure{Type: refused.Type, Message: refused.Message, Detail: js.Obj("errorType", refused.Type, "message", refused.Message)}
	}
	value := failureValue(failed, completion != nil)
	t.Failed++
	t.asked("failed", completion, err)
	delay, again := agentruntime.ModelRetryDelay(t.model().Provider, value, t.Failed)
	if !again {
		if askedNobody(failed) {
			t.Failed--
		}
		t.countCall(nil, t.Failed)
		if relays(t.plan.route) {
			if t.partial != nil && (strings.HasPrefix(failed.Type, "ClientLlm") || failed.Type == "ModelOutputLimitReached") {
				t.keepAnswer(cutShort(t.partial), nil)
			}
		} else if (failed.Type == "ModelOutputLimitReached" || failed.Type == "ProviderResponseTimeout") && completion != nil {
			t.cutOff(completion)
		}
		return &failure{value}
	}
	if t.leaving() {
		return t.handOver(ctx)
	}
	known := agentruntime.ClassifyModelError(value)
	next := js.Obj("attempt", float64(t.Failed+1), "delayMs", float64(delay), "errorType", known.Code, "kind", "retry",
		"maxAttempts", float64(agentruntime.MaxModelAttempts(t.model().Provider)))
	t.show("stream_retry", next)
	t.happened(modelStep, js.Obj("data", next, "type", "stream_retry"))
	if err = t.save(ctx, false); err != nil {
		return err
	}
	return t.pause(ctx, time.Duration(delay)*time.Millisecond)
}

// pause waits unless the user stops the turn.
func (t *turn) pause(ctx context.Context, wait time.Duration) error {
	over := t.After(wait)
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-over:
			return nil
		case <-t.signaled:
			if err := t.hear(ctx); err != nil {
				return err
			}
			if t.Stop != nil {
				return ErrStopped
			}
		}
	}
}

// failureValue is a failed call as the rules read it: what the runtime threw,
// or the error of a stream that had begun.
func failureValue(f *modelruntime.Failure, begun bool) any {
	if f.Thrown || !begun && f.Type != "" {
		return f.Detail
	}
	fields := f.Detail.Clone()
	for key, value := range map[string]string{"message": f.Message, "name": f.Name} {
		if !fields.Has(key) {
			fields.Set(key, value)
		}
	}
	if f.Cause != nil {
		fields.Set("cause", f.Cause)
	}
	return agentruntime.Exception{Fields: fields}
}

func thrown(name, message string) agentruntime.Exception {
	return agentruntime.Exception{Fields: js.Obj("message", message, "name", name)}
}

func buildFailed(ctx context.Context, err error) error {
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if errors.Is(err, ErrStopped) {
		return ErrStopped
	}
	if known := (*failure)(nil); errors.As(err, &known) {
		return known
	}
	return &failure{thrown("Error", err.Error())}
}

func (t *turn) output(r *modelReply) *agentruntime.Output {
	c := r.Completion
	out := &agentruntime.Output{
		Content: c.Content, Thinking: c.Thinking, Reasoning: c.Reasoning, Usage: c.Usage, Speed: c.Speed,
		Salvaged: c.AnswerFromThinking, UsageEstimated: c.UsageEstimated, FinishReason: c.FinishReason, Grounding: c.Grounding,
	}
	if c.Grounding == nil {
		out.Grounding = nil
	}
	if relays(t.plan.route) {
		out.ExecutionSite = "client"
	}
	out.ContentParts, out.HasContentImages = parts(c.ContentParts)
	out.ReasoningParts, out.HasReasoningImages = parts(c.ReasoningParts)
	out.ToolCalls = boxed(c.ToolCalls)
	if c.CacheSeconds > 0 {
		out.PromptCache = js.Obj("requestStartedAt", float64(t.Call.Started), "ttlSeconds", c.CacheSeconds)
	}
	out.Calls = r.Calls
	return out
}

func boxed(calls []*js.Object) (out []any) {
	for _, call := range calls {
		out = append(out, call)
	}
	return out
}

// named are the calls of real tools that a reply makes. The model writes the
// kind of a tool into its name. It must not turn a connector into the built-in
// tool of the same name: the approval follows the rules of the connector.
func named(names agentruntime.ToolNames, calls []*js.Object, p *prompt, executors object) (out []any) {
	for _, item := range names.Resolve(boxed(calls), p.offer.Prompt, append([]string{}, p.offer.Names()...)) {
		call := obj(item)
		id := str(call.Get("identifier"))
		if obj(p.offer.Prompt.Get(id)).Get("type") == "mcp" {
			call = call.With("type", "mcp")
		}
		out = append(out, call.With("executor", executors.Get(id), "source", p.offer.Sources.Get(id)))
	}
	return out
}

func parts(from []modelruntime.Part) (out []any, images bool) {
	for _, part := range from {
		if part.Image != "" {
			images = true
			out = append(out, js.Obj("image", part.Image, "type", "image"))
		} else {
			out = append(out, js.Obj("text", part.Text, "type", "text"))
		}
	}
	return out, images
}

func (t *turn) countCall(usage object, attempts int) {
	next := agentruntime.Usage{Usage: t.Usage, Cost: t.Cost}.AddModelCall(t.model().Provider, t.model().ID, usage, attempts, t.nowText())
	t.Usage, t.Cost = next.Usage, next.Cost
	t.countProgress()
}

// counted is the number of steps the turn took. A call that waits for a client
// is none until somebody takes it.
func (t *turn) counted() int {
	if t.Waiting != nil && t.Waiting.Client != nil && t.Begun {
		return max(t.Steps-1, 0)
	}
	return t.Steps
}

// countProgress keeps the numbers of the operation row.
func (t *turn) countProgress() {
	count := func(path ...string) float64 {
		var value any = t.Usage
		for _, key := range path {
			value = obj(value).Get(key)
		}
		n, _ := value.(float64)
		return n
	}
	total, _ := t.Cost.Get("total").(float64)
	t.Progress = store.Progress{
		Steps: int32(t.counted()), LLMCalls: int32(count("llm", "apiCalls")), ToolCalls: int32(count("tools", "totalCalls")), Cost: total,
		InputTokens: int64(count("llm", "tokens", "input")), OutputTokens: int64(count("llm", "tokens", "output")), TotalTokens: int64(count("llm", "tokens", "total")),
	}
}

// answered records a reply. What follows from it is decided by act.
func (t *turn) answered(ctx context.Context, r *modelReply, messages []any) error {
	out := t.output(r)
	limits := agentruntime.LimitCalls(out.Calls, agentruntime.EffectiveManifests(t.runState()), t.Guard, messages, false)
	t.Guard = limits.Guard
	if limits.Stop != "" {
		stopped := out.Stopped(limits.Stop)
		out = &stopped
	}
	t.show("stream_end", js.Obj("finalContent", out.Content, "grounding", out.Grounding, "reasoning", out.Thinking, "toolsCalling", out.Calls, "usage", out.Usage))
	if len(out.Calls) == 0 && len(out.ToolCalls) == 0 {
		t.show("visible_output_end", js.Obj("reason", "final_answer"))
	}
	work := agentruntime.WorkAnchor(out, t.id, t.plan.start.GetUserMessageId(), messages)
	message := agentruntime.FinalMessage(out, r.Accounting, work)
	t.countCall(out.Usage, t.Failed)
	t.keepAnswer(message, nil)
	t.remember(out.InMemory(t.Answer, t.model(), r.Replays))
	t.stepped()
	t.reportReply(out)
	refused := []refusal{}
	for _, call := range limits.Refused {
		refused = append(refused, refusal{ID: call.ID, Stale: call.Stale, Limit: call.Limit})
	}
	t.replied(out, refused)
	t.Round = &round{
		Answer: t.Answer, Sent: js.Array(out.ToolCalls), Calls: js.Array(out.Calls), Refused: refused, Offered: r.Offered,
	}
	t.Parent, t.Answer, t.Call, t.Failed, t.Next, t.Begun, t.Summarized = t.Answer, "", nil, 0, acting, false, false
	t.Fresh, t.WaitUntil, t.BrokenOff = false, 0, 0
	t.change.Progress = true
	return t.save(ctx, false)
}

// keepAnswer stores a reply in its row.
func (t *turn) keepAnswer(message object, thrown object) {
	metadata := js.Obj("operationId", t.id).Assign(obj(message.Get("metadata")))
	row := js.Obj(
		"id", t.Answer, "role", "assistant", "content", js.Coalesce(message.Get("content"), ""), "parentId", t.Parent,
		"createdAt", t.nowText(), "updatedAt", t.nowText(), "model", t.model().ID, "provider", t.model().Provider,
		"agentId", t.plan.start.GetScope().GetAgentId(), "metadata", metadata,
	)
	for _, key := range []string{"reasoning", "search", "tools", "imageList"} {
		if value := message.Get(key); !js.Nullish(value) {
			row.Set(key, value)
		}
	}
	if thrown != nil {
		row.Set("error", thrown)
	}
	t.put(row)
	// The usage has a column of its own.
	answer := &store.Answer{
		ID: t.Answer, Tools: rawOf(message.Get("tools")), Reasoning: rawOf(message.Get("reasoning")), Search: rawOf(message.Get("search")),
		Usage: rawOf(obj(message.Get("metadata")).Get("usage")), Metadata: rawOf(metadata.Without("usage")), Error: rawOf(thrown), Model: t.model().ID, Provider: t.model().Provider,
	}
	if content, ok := message.Get("content").(string); ok {
		answer.Content = &content
	}
	change := write{Answer: answer}
	if calls, _ := js.AsArray(message.Get("tools")); len(calls) > 0 {
		progress := t.Progress
		change.Progress = &progress
	}
	// What follows a reply without calls saves the progress: the end of the
	// turn, a pause, or the next reply.
	t.write(change)
}

// interrupted keeps what a stopped call produced.
func (t *turn) interrupted(r *modelReply) {
	t.countCall(nil, t.Failed)
	out := t.output(r)
	t.happened(modelStep, llmResult(out, out.ToolCalls))
	if message := agentruntime.InterruptedMessage(out, r.Accounting); message != nil {
		t.keepAnswer(message, nil)
		t.Parent, t.Answer = t.Answer, ""
	}
}

// cutOff keeps what people saw of an answer that never came. The error is
// added to it.
func (t *turn) cutOff(completion *modelruntime.Completion) {
	if completion.Content == "" && completion.Thinking == "" {
		return
	}
	message := js.Obj("content", completion.Content, "metadata", js.Obj("interruptedMidStream", true))
	if completion.Thinking != "" {
		message.Set("reasoning", js.Obj("content", completion.Thinking))
	}
	t.keepAnswer(message, nil)
}

// runState is the state of the previous runtime as far as the rules read it.
func (t *turn) runState() object {
	state := js.Obj("operationToolSet", t.plan.tools, "activatedStepTools", []any(t.Activated))
	if t.Found != nil {
		state.Set("discoveredAgentFiles", t.Found)
	}
	return state
}

func values(o object) []any {
	out := []any{}
	for _, value := range o.All() {
		out = append(out, value)
	}
	return out
}

func anys(texts []string) []any {
	out := make([]any, len(texts))
	for i, text := range texts {
		out[i] = text
	}
	return out
}

func tokenField(o object, key string) float64 {
	n, _ := o.Get(key).(float64)
	return n
}

func sources(parts []contextengine.Part) []agentruntime.Source {
	out := make([]agentruntime.Source, len(parts))
	for i, part := range parts {
		out[i] = agentruntime.Source{ID: part.Source, Text: part.Text, Items: sources(part.Items)}
	}
	return out
}
