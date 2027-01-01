package modelruntime

import (
	"fmt"
	"math"

	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/tokenestimator"
)

const contextTooLong = "ExceededContextWindow"

func contextExceeded(model string, tokens int, window float64) error {
	return &RefusedError{
		Type:    contextTooLong,
		Message: fmt.Sprintf("about %d prompt tokens do not fit the %.0f token window of %s", tokens, window, model),
	}
}

// fitContext is assertContextWithinWindow against one vendor's models.
func (c *conversion) fitContext(payload *js.Object, vendor string) error {
	id := js.AsString(payload.Get("model"))
	model := c.catalog().Find(vendor, id)
	if model == nil || model.ContextWindow == 0 {
		return nil
	}
	messages, _ := js.AsArray(payload.Get("messages"))
	if tokens := tokenestimator.InputTokens(messages, payload.Get("tools")); float64(tokens) > model.ContextWindow {
		return contextExceeded(id, tokens, model.ContextWindow)
	}
	return nil
}

// safeMaxTokens is resolveSafeMaxTokens: the model's output limit, cut to the
// room the prompt leaves.
func (c *conversion) safeMaxTokens(payload *js.Object, vendor string) (any, error) {
	if limit := payload.Get("max_tokens"); !js.IsUndefined(limit) {
		return limit, nil
	}
	id := js.AsString(payload.Get("model"))
	model := c.catalog().Find(vendor, id)
	if model == nil {
		return js.Undefined, nil
	}
	if model.ContextWindow == 0 {
		return model.MaxOutput, nil
	}
	messages, _ := js.AsArray(payload.Get("messages"))
	tokens := tokenestimator.InputTokens(messages, payload.Get("tools"))
	remaining := model.ContextWindow - float64(tokens) - 1024
	if remaining < 1024 {
		return nil, contextExceeded(id, tokens, model.ContextWindow)
	}
	if limit, ok := model.MaxOutput.(float64); ok {
		return math.Min(limit, remaining), nil
	}
	return remaining, nil
}
