package agentruntime

import "github.com/lobehub/lobehub/go/pkg/js"

const (
	mostOutput = 64_000.0
	// Thinking alone can use up mostOutput when a lot of it is asked for.
	mostThinkingOutput = 96_000.0
)

// MostOutput is what one request may write when the agent sets no limit, or 0
// to leave that to the vendor: a model that writes less gets no limit.
func MostOutput(cards []any, model Model, effort, requested any) float64 {
	if _, ok := requested.(float64); ok {
		return 0
	}
	// The card of the provider may omit a size that another card of the model has.
	size := func(key string) float64 {
		var own, other any
		found := false
		for _, card := range cards {
			if get(card, "id") != model.ID && get(card, "deploymentName") != model.ID {
				continue
			}
			value := get(card, key)
			if !found && get(card, "providerId") == model.Provider {
				own, found = value, true
			}
			if other == nil && js.Truthy(value) {
				other = value
			}
		}
		n, _ := coalesce(own, other).(float64)
		return n
	}
	most := mostOutput
	switch effort {
	case "high", "xhigh", "max":
		// Some vendors count the output against the window.
		if size("contextWindowTokens") >= 4*mostThinkingOutput {
			most = mostThinkingOutput
		}
	}
	if size("maxOutput") <= most {
		return 0
	}
	return most
}
