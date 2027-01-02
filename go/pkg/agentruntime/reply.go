package agentruntime

import "github.com/lobehub/lobehub/go/pkg/js"

// Output is what one model call produced.
type Output struct {
	PromptCacheEstimate                  string
	Content, Thinking                    string
	ContentParts, ReasoningParts         []any
	HasContentImages, HasReasoningImages bool
	// Reasoning is the provider's reasoning record with its signature, or nil.
	Reasoning *js.Object
	// ToolCalls are the calls as sent, Calls the ones that were resolved.
	ToolCalls, Calls          []any
	Usage, Speed, PromptCache *js.Object
	UsageEstimated            bool
	// Salvaged marks an answer that was taken from the reasoning.
	Salvaged     bool
	FinishReason string
	ImageList    []any
	Grounding    any
	// ExecutionSite is "client" when the user's machine called the model.
	ExecutionSite, ObservationID, TraceID string
}

func (o *Output) aborted() bool { return o.FinishReason == "abort" }

// Stopped is the output of a reply that LimitCalls stopped.
func (o Output) Stopped(text string) Output {
	o.Content, o.FinishReason, o.ToolCalls, o.Calls = text, StoppedReason, nil, nil
	return o
}

func optional(s string) any {
	if s == "" {
		return js.Undefined
	}
	return s
}

func (o *Output) metadata(accounting *js.Object, final bool) *js.Object {
	metadata := js.Obj()
	if o.Usage != nil {
		metadata.Assign(o.Usage).Set("usage", o.Usage)
	}
	if o.Speed != nil {
		metadata.Assign(o.Speed).Set("performance", o.Speed)
	}
	if accounting != nil {
		metadata.Set("contextAccounting", accounting)
	}
	if o.PromptCache != nil {
		metadata.Set("promptCache", o.PromptCache)
	} else if o.PromptCacheEstimate != "" {
		metadata.Set("promptCacheEstimate", o.PromptCacheEstimate)
	}
	if final && o.FinishReason != "" {
		metadata.Set("finishType", o.FinishReason)
	}
	if final && o.HasContentImages {
		metadata.Set("isMultimodal", true)
	}
	if final && o.Salvaged {
		metadata.Set("answerSalvagedFromReasoning", true)
	}
	if !final || o.aborted() {
		metadata.Set("interruptedMidStream", true)
	}
	if o.ExecutionSite != "" {
		metadata.Set("executionSite", o.ExecutionSite)
	}
	if o.UsageEstimated && o.Usage != nil {
		metadata.Set("usageEstimated", true)
	}
	return metadata
}

func (o *Output) reasoning() any {
	switch {
	case o.HasReasoningImages:
		return js.Obj("content", string(js.Stringify(o.ReasoningParts)), "isMultimodal", true)
	case o.Reasoning != nil && o.Thinking != "":
		return o.Reasoning.With("content", o.Thinking)
	case o.Reasoning != nil:
		return o.Reasoning.With("content", o.Reasoning.Get("content"))
	case o.Thinking != "":
		return js.Obj("content", o.Thinking)
	}
	return js.Undefined
}

func storedCalls(calls []any) any {
	if len(calls) == 0 {
		return js.Undefined
	}
	stored := make([]any, len(calls))
	for i, call := range calls {
		stored[i] = js.AsObject(call).With("arguments", SanitizeArguments(get(call, "arguments")))
	}
	return stored
}

// FinalMessage is the update that stores a finished reply in its message.
// Accounting is the context accounting of the request, or nil. Work comes from
// WorkAnchor.
func FinalMessage(o *Output, accounting, work *js.Object) *js.Object {
	content := any(o.Content)
	if o.HasContentImages {
		content = string(js.Stringify(o.ContentParts))
	}
	if o.aborted() && content == "" {
		content = js.Undefined
	}
	metadata := o.metadata(accounting, true)
	if work != nil {
		metadata.Set("work", work)
	}
	if !o.aborted() {
		metadata.Set("interruptedMidStream", false)
	}
	images := any(js.Undefined)
	if len(o.ImageList) > 0 {
		images = o.ImageList
	}
	return js.Obj(
		"content", content,
		"imageList", images,
		"metadata", metadata,
		"observationId", optional(o.ObservationID),
		"reasoning", o.reasoning(),
		"search", o.Grounding,
		"tools", storedCalls(o.Calls),
		"traceId", optional(o.TraceID),
	)
}

// InMemory is the message of a reply that the runtime went on with, as long as
// it did not read the rows again. Replays is set when the model reads its
// earlier reasoning.
func (o *Output) InMemory(id string, model Model, replays bool) *js.Object {
	message := js.Obj("content", o.Content, "id", id, "model", model.ID, "provider", model.Provider, "role", "assistant")
	if replays {
		message.Set("reasoning", o.reasoning())
	}
	calls := []any{}
	for _, item := range o.ToolCalls {
		call := js.AsObject(item)
		if function := js.AsObject(call.Get("function")); js.Truthy(function.Get("name")) {
			calls = append(calls, call.With("function", function.With("arguments", SanitizeArguments(function.Get("arguments")))))
		}
	}
	if len(calls) > 0 {
		message.Set("tool_calls", calls)
	}
	return message
}

// InterruptedMessage is the update that keeps what a broken call produced, or
// nil when it produced nothing.
func InterruptedMessage(o *Output, accounting *js.Object) *js.Object {
	if o.Content == "" && o.Thinking == "" && len(o.Calls) == 0 {
		return nil
	}
	reasoning := any(js.Undefined)
	if o.Thinking != "" {
		reasoning = js.Obj("content", o.Thinking)
	}
	return js.Obj("content", o.Content, "metadata", o.metadata(accounting, false), "reasoning", reasoning, "tools", storedCalls(o.Calls))
}

func usedTools(message any) bool {
	if get(message, "role") == "tool" {
		return true
	}
	return hasToolCalls(message)
}

func hasToolCalls(message any) bool {
	if len(array(get(message, "tool_calls"))) > 0 || len(array(get(message, "tools"))) > 0 {
		return true
	}
	for _, child := range array(get(message, "children")) {
		if hasToolCalls(child) {
			return true
		}
	}
	return false
}

// WorkAnchor links a final answer to the work of its run. It is nil unless
// tools ran since the user message that started the run.
func WorkAnchor(o *Output, operation, sourceMessage string, messages []any) *js.Object {
	if len(o.Calls) > 0 || len(o.ToolCalls) > 0 || sourceMessage == "" {
		return nil
	}
	started := false
	for _, message := range messages {
		if started && usedTools(message) {
			return js.Obj("rootOperationId", operation, "userMessageId", sourceMessage)
		}
		started = started || get(message, "id") == sourceMessage
	}
	return nil
}
