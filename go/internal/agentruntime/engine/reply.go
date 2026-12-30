package engine

import (
	"context"
	"slices"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

// modelReply is what a model answered, with what the prompt says about it.
type modelReply struct {
	CacheDuration string           `json:"cacheDuration,omitempty"`
	Completion    *savedCompletion `json:"completion"`
	// Calls are the calls of the reply under the names people know.
	Calls js.Array `json:"calls,omitempty"`
	// Offered are the tools the model could call.
	Offered    []string `json:"offered,omitempty"`
	Accounting object   `json:"accounting,omitempty"`
	Replays    bool     `json:"replays,omitempty"`
	// Stopped is set when the user stopped the model.
	Stopped bool `json:"stopped,omitempty"`
}

// savedCompletion is a provider.Completion that can be saved. Its texts can end in
// the middle of a character, which the encoder of Go would replace.
type savedCompletion modelruntime.Completion

func (c *savedCompletion) MarshalJSON() ([]byte, error) {
	return js.Stringify(js.Obj(
		"content", c.Content, "thinking", c.Thinking, "contentParts", savedParts(c.ContentParts), "reasoningParts", savedParts(c.ReasoningParts),
		"toolCalls", append([]any{}, boxed(c.ToolCalls)...), "usage", objectOrNil(c.Usage), "speed", objectOrNil(c.Speed), "grounding", objectOrNil(c.Grounding),
		"finishReason", c.FinishReason, "reasoning", objectOrNil(c.Reasoning), "cacheSeconds", c.CacheSeconds, "answerFromThinking", c.AnswerFromThinking,
		"usageEstimated", c.UsageEstimated,
	)), nil
}

func (c *savedCompletion) UnmarshalJSON(data []byte) error {
	value, err := js.Parse(string(data))
	if err != nil {
		return err
	}
	from := obj(value)
	c.Content, c.Thinking, c.FinishReason = str(from.Get("content")), str(from.Get("thinking")), str(from.Get("finishReason"))
	c.ContentParts, c.ReasoningParts = partsOf(from.Get("contentParts")), partsOf(from.Get("reasoningParts"))
	for _, call := range list(from.Get("toolCalls")) {
		c.ToolCalls = append(c.ToolCalls, obj(call))
	}
	c.Usage, c.Speed, c.Grounding, c.Reasoning = obj(from.Get("usage")), obj(from.Get("speed")), obj(from.Get("grounding")), obj(from.Get("reasoning"))
	c.CacheSeconds, _ = from.Get("cacheSeconds").(float64)
	c.AnswerFromThinking = from.Get("answerFromThinking") == true
	c.UsageEstimated = from.Get("usageEstimated") == true
	return nil
}

func savedParts(from []modelruntime.Part) []any {
	out := []any{}
	for _, part := range from {
		out = append(out, js.Obj("text", part.Text, "image", part.Image))
	}
	return out
}

func partsOf(value any) (out []modelruntime.Part) {
	for _, part := range list(value) {
		out = append(out, modelruntime.Part{Text: str(obj(part).Get("text")), Image: str(obj(part).Get("image"))})
	}
	return out
}

// replyOf is a completion with what the next worker could not find out again.
func (t *turn) replyOf(p *prompt, c *modelruntime.Completion, stopped bool) *modelReply {
	return &modelReply{
		CacheDuration: c.CacheWriteDuration(t.model().Provider, p.payload, stopped),
		Completion:    (*savedCompletion)(c), Calls: js.Array(named(t.Names, c.ToolCalls, p, obj(t.plan.tools.Get("executorMap")))),
		Offered: p.offer.Names(), Accounting: p.accounting, Replays: p.replays, Stopped: stopped,
	}
}

// hasData reports images that came with the reply and not as an address.
func (r *modelReply) hasData() bool {
	inline := func(part modelruntime.Part) bool { return strings.HasPrefix(part.Image, "data:") }
	return slices.ContainsFunc(r.Completion.ContentParts, inline) || slices.ContainsFunc(r.Completion.ReasoningParts, inline)
}

// take goes on with a reply that is safe.
func (t *turn) take(ctx context.Context, r *modelReply, messages []any) error {
	t.keepImages(ctx, (*modelruntime.Completion)(r.Completion))
	if ctx.Err() != nil {
		return ctx.Err()
	}
	t.Reply = nil
	if r.Stopped {
		t.interrupted(r)
		return ErrStopped
	}
	return t.answered(ctx, r, messages)
}
