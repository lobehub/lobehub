package modelruntime

import (
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// Port of providers/minimax.

func isMiniMaxM3(model string) bool { return strings.ToLower(model) == "minimax-m3" }

func miniMaxAlwaysThinks(model string) bool {
	id := strings.ToLower(model)
	return id == "minimax-m4" || id == "minimax-m3.1-flash"
}

var (
	miniMaxOpenAI    = openAIRuntime{baseURL: "https://api.minimaxi.com/v1", payload: miniMaxPayload, chat: miniMaxChat}
	miniMaxAnthropic = messagesRuntime{baseURL: "https://api.minimax.io/anthropic", payload: miniMaxMessagesPayload}
)

// miniMaxChat replays a whole answer in chunks of MiniMax's own: reasoning can
// be in reasoning_details, and there is no fingerprint.
var miniMaxChat = &chatReader{
	chunk: openAIChat(nil).chunk, failed: openAIChat(nil).failed,
	chunks: func(data any) []any {
		choices := js.Or(get(data, "choices"), []any{})
		first := get(choices, "0")
		message := maybe(first, "message")
		chunk := func(choices []any, extra ...any) any {
			return js.Obj("choices", choices, "created", get(data, "created"), "id", get(data, "id"), "model", get(data, "model"),
				"object", "chat.completion.chunk").With(extra...)
		}
		reasoning := js.Obj()
		details, _ := js.AsArray(maybe(message, "reasoning_details"))
		var texts []any
		for _, detail := range details {
			if text := get(detail, "text"); js.Truthy(text) {
				texts = append(texts, text)
			}
		}
		if text, _ := maybe(message, "reasoning_content").(string); text != "" {
			reasoning.Set("reasoning_content", text)
		} else if joinText(texts) != "" {
			reasoning.Set("reasoning_details", details)
		}
		var out []any
		if reasoning.Len() > 0 {
			out = append(out, chunk([]any{js.Obj(
				"delta", js.Obj("content", nil).Assign(reasoning).Set("role", "assistant"), "finish_reason", nil,
				"index", js.Coalesce(maybe(first, "index"), 0.0), "logprobs", js.Coalesce(maybe(first, "logprobs"), nil),
			)}))
		}
		list := items(choices, "choices", "map")
		// Unlike the shared conversion, this one leaves a refusal out.
		out = append(out, chunk(mapped(list, func(choice any) any {
			answer := answerChoice(choice).(*js.Object)
			return answer.Set("delta", js.AsObject(answer.Get("delta")).Without("refusal"))
		})))
		if usage := get(data, "usage"); js.Truthy(usage) {
			out = append(out, chunk([]any{}, "usage", usage))
		}
		return append(out, chunk(mapped(list, finalChoice)))
	},
}

// positive drops the zero temperature MiniMax refuses.
func positive(temperature any) any {
	if n, ok := temperature.(float64); ok && n <= 0 {
		return js.Undefined
	}
	return temperature
}

func miniMaxPayload(c *conversion, payload *js.Object) (*js.Object, error) {
	model := js.AsString(payload.Get("model"))
	always := miniMaxAlwaysThinks(model)
	m3 := always || isMiniMaxM3(model)
	history, _ := js.AsArray(payload.Get("messages"))
	measured := mapObjects(history, func(message *js.Object) *js.Object {
		reasoning := message.Get("reasoning")
		if message.Get("role") != "assistant" || !js.Truthy(reasoning) || unsignedReasoning(js.AsObject(reasoning)) {
			return message
		}
		return message.Without("reasoning")
	})
	messages := mapObjects(history, func(message *js.Object) *js.Object {
		next := message
		if value := message.Get("reasoning"); message.Get("role") == "assistant" && js.Truthy(value) {
			next = message.Without("reasoning")
			if reasoning := js.AsObject(value); unsignedReasoning(reasoning) {
				if text := reasoning.Get("content"); always {
					next.Set("reasoning_content", text)
				} else {
					next.Set("reasoning_details", []any{js.Obj(
						"format", "MiniMax-response-v1", "id", "reasoning-text-0", "index", 0.0, "text", text, "type", "reasoning.text",
					)})
				}
			}
		}
		parts, ok := js.AsArray(next.Get("content"))
		if !ok {
			return next
		}
		return next.With("content", mapObjects(parts, func(part *js.Object) *js.Object {
			image := js.AsObject(part.Get("image_url"))
			if part.Get("type") != "image_url" || image.Get("detail") != "auto" {
				return part
			}
			return part.With("image_url", image.Without("detail"))
		}))
	})
	limit, err := c.safeMaxTokens(payload.With("messages", measured), "minimax")
	if err != nil {
		return nil, err
	}
	if limit == nil {
		limit = js.Undefined
	}
	rules := samplingRules{halveTemperature: !m3, topP: between(0.01, 1)}
	if m3 && !always {
		rules.topP = between(0, 1)
	}
	temperature, topP := resolveSampling(payload.Get("temperature"), payload.Get("top_p"), rules)
	if temperature = positive(temperature); m3 {
		temperature = js.Undefined
	}

	thinking := payload.Get("thinking")
	body := payload.Without("enabledSearch", "max_tokens", "messages", "temperature", "thinking", "top_p")
	if m3 {
		body.Set("max_completion_tokens", limit)
	} else {
		body.Set("max_tokens", limit)
	}
	body.Set("messages", messages).Set("reasoning_split", true).Set("temperature", temperature)
	switch mode := js.AsObject(thinking).Get("type"); {
	case always:
	case m3 && mode == "disabled":
		body.Set("thinking", js.Obj("type", "disabled"))
	case m3 && (mode == "enabled" || mode == "adaptive"):
		body.Set("thinking", js.Obj("type", "adaptive"))
	case !m3 && js.Truthy(thinking):
		body.Set("thinking", thinking)
	}
	return body.Set("top_p", topP), nil
}

func miniMaxMessagesPayload(c *conversion, payload *js.Object) (*js.Object, error) {
	model := js.AsString(payload.Get("model"))
	always := miniMaxAlwaysThinks(model)
	limit := payload.Get("max_tokens")
	if js.Nullish(limit) {
		limit = c.catalog().AnyMaxOutput("minimax", model)
	}
	if js.Nullish(limit) {
		limit = 64_000.0
	}
	history, _ := js.AsArray(payload.Get("messages"))
	next := payload.With(
		"enabledSearch", false, "max_tokens", limit, "messages", replayThinkingBlocks(history, hasReasoningText, false, false),
	)
	if effort := payload.Get("reasoning_effort"); always && js.Truthy(effort) {
		next.Set("effort", effort)
	}
	body, err := c.defaultMessagesPayload(next)
	if err != nil {
		return nil, err
	}
	temperature, topP := resolveSampling(
		payload.Get("temperature"), payload.Get("top_p"), samplingRules{halveTemperature: true, topP: between(0.01, 1)},
	)
	body = body.Without("temperature", "top_p")
	if temperature = positive(temperature); !always && !isMiniMaxM3(model) && !js.IsUndefined(temperature) {
		body.Set("temperature", temperature)
	}
	if !js.IsUndefined(topP) {
		body.Set("top_p", topP)
	}
	return body, nil
}
