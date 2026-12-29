package modelruntime

import (
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// Port of providers/deepseek.

func isDeepSeekV4(model string) bool {
	id := strings.ToLower(model)
	return strings.Contains(id, "deepseek-v4") || id[strings.LastIndex(id, "/")+1:] == "deepseek-flash"
}

// IsDeepSeekV4 reports a model of the V4 family.
func IsDeepSeekV4(model string) bool { return isDeepSeekV4(model) }

func anchorDeepSeekTools(c *conversion, base string) bool {
	override, _ := c.env("DEEPSEEK_TOOL_ANCHORING")
	return officialAnchoring(base, override, "api.deepseek.com")
}

var (
	deepSeekOpenAI = openAIRuntime{
		baseURL: "https://api.deepseek.com/v1", window: "deepseek", payload: deepSeekPayload, anchorTools: anchorDeepSeekTools,
	}
	deepSeekAnthropic = messagesRuntime{
		baseURL: "https://api.deepseek.com/anthropic", payload: deepSeekMessagesPayload, anchorTools: anchorDeepSeekTools,
	}
)

// sdkType is the protocol a channel names, or "" when the address decides.
func (c *conversion) sdkType(vendor string) (string, error) {
	switch value := c.option("sdkType"); {
	case js.Nullish(value) || value == "":
		return "", nil
	case value == "anthropic" || value == "openai":
		return value.(string), nil
	default:
		return "", badInput("Unsupported " + vendor + " sdkType: " + js.ToString(value))
	}
}

func (c *conversion) anthropicAddress() bool {
	base := js.Trim(js.AsString(c.option("baseURL")))
	return strings.HasSuffix(strings.TrimSuffix(base, "/"), "/anthropic")
}

// dualProtocol serves vendors with an OpenAI and an Anthropic endpoint, each
// behind a router of its own.
func (c *conversion) dualProtocol(vendor string, completions openAIRuntime, messages messagesRuntime, messagesByDefault bool, payload, plan *js.Object) (*Request, error) {
	c.nested = true
	sdk, err := c.sdkType(vendor)
	if err != nil {
		return nil, err
	}
	useMessages := sdk == "anthropic"
	if sdk == "" {
		if base := js.Trim(js.AsString(c.option("baseURL"))); base == "" {
			useMessages = messagesByDefault
		} else {
			useMessages = c.anthropicAddress()
		}
	}
	// The inner router declares its channels as this protocol; DeepSeek's as its own.
	protocol := "openai"
	if vendor == "deepseek" {
		protocol = vendor
	} else if useMessages {
		protocol = "anthropic"
	}
	if err := routeAudio(protocol, payload); err != nil {
		return nil, err
	}
	if useMessages {
		return c.anthropicMessages(messages, payload, plan)
	}
	return c.openAI(completions, payload, plan)
}

// replayReasoningContent moves the stored reasoning into reasoning_content.
// The placeholder stands in on assistant messages that have none.
func replayReasoningContent(message *js.Object, placeholder any) *js.Object {
	rest := message.Without("reasoning")
	text, ok := rest.Get("reasoning_content").(string)
	if !ok {
		text, ok = js.AsObject(message.Get("reasoning")).Get("content").(string)
	}
	if ok {
		return rest.Set("reasoning_content", text)
	}
	if message.Get("role") == "assistant" && !js.IsUndefined(placeholder) {
		rest.Set("reasoning_content", placeholder)
	}
	return rest
}

func deepSeekPayload(_ *conversion, payload *js.Object) (*js.Object, error) {
	model := js.AsString(payload.Get("model"))
	mode := js.AsObject(payload.Get("thinking")).Get("type")
	thinks := model == "deepseek-reasoner" || isDeepSeekV4(model) && mode != "disabled"
	placeholder := js.Undefined
	if thinks {
		placeholder = ""
	}
	history, _ := js.AsArray(payload.Get("messages"))
	messages := mapObjects(history, func(message *js.Object) *js.Object {
		return replayReasoningContent(message, placeholder)
	})
	choice, effort := payload.Get("tool_choice"), payload.Get("reasoning_effort")
	if isForcedToolChoice(choice) && thinks {
		messages = append([]any{js.Obj("content", forcedToolChoiceInstruction(choice), "role", "system")}, messages...)
		choice = "auto"
	}
	body := payload.Without("reasoning_effort", "thinking", "tool_choice").Set("messages", messages)
	if js.Truthy(choice) {
		body.Set("tool_choice", choice)
	}
	if mode != "disabled" && js.Truthy(effort) {
		body.Set("reasoning_effort", effort)
	}
	if mode == "enabled" || mode == "disabled" {
		body.Set("thinking", js.Obj("type", mode))
	}
	return dropLoneSurrogates(body.Set("stream", defaultStream(payload))), nil
}

// thinkingParts is sanitizeAnthropicThinkingParts.
func thinkingParts(parts []any) (kept []any, hasThinking bool) {
	kept = []any{}
	for _, item := range parts {
		part := js.AsObject(item)
		switch part.Get("type") {
		case "redacted_thinking":
		case "thinking":
			if text := js.AsString(part.Get("thinking")); text != "" {
				kept, hasThinking = append(kept, thinkingBlock(text)), true
			}
		default:
			kept = append(kept, item)
		}
	}
	return kept, hasThinking
}

func thinkingBlock(text any) *js.Object { return js.Obj("thinking", text, "type", "thinking") }

// replayThinkingBlocks puts the stored reasoning in front of assistant content.
// blank is the text of an empty message, js.Undefined to leave it alone.
func replayThinkingBlocks(messages []any, usable func(*js.Object) bool, force, padEmpty bool) []any {
	return mapObjects(messages, func(message *js.Object) *js.Object {
		if message.Get("role") != "assistant" {
			return message
		}
		rest := message.Without("reasoning")
		parts, isList := js.AsArray(message.Get("content"))
		var hasThinking bool
		if isList {
			parts, hasThinking = thinkingParts(parts)
		}
		var lead []any
		if reasoning := js.AsObject(message.Get("reasoning")); !hasThinking && usable(reasoning) {
			lead = []any{thinkingBlock(reasoning.Get("content"))}
		} else if !hasThinking && force {
			lead = []any{thinkingBlock(" ")}
		}
		if isList {
			if parts = append(lead, parts...); len(parts) == 0 {
				parts = []any{textBlock(" ")}
			}
			return rest.Set("content", parts)
		}
		content := message.Get("content")
		empty := js.Nullish(content) || content == ""
		if lead == nil && !(empty && padEmpty) {
			return rest
		}
		if empty {
			content = " "
		}
		return rest.Set("content", append(lead, textBlock(content)))
	})
}

func hasReasoningText(reasoning *js.Object) bool { return js.AsString(reasoning.Get("content")) != "" }

func deepSeekMessagesPayload(c *conversion, payload *js.Object) (*js.Object, error) {
	model := js.AsString(payload.Get("model"))
	given := js.AsObject(payload.Get("thinking"))
	thinking := payload.Get("thinking")
	budget := given.Get("budget_tokens")
	if js.Nullish(budget) {
		budget = 1024.0
	}
	v4, disabled := isDeepSeekV4(model), given.Get("type") == "disabled"
	thinks := model == "deepseek-reasoner" || v4 && !disabled
	if thinks {
		disabled = false
		thinking = js.Obj("budget_tokens", budget, "type", "enabled")
	} else if given.Get("type") == "enabled" && js.IsUndefined(given.Get("budget_tokens")) {
		thinking = js.Obj("budget_tokens", 1024.0, "type", "enabled")
	}

	history, _ := js.AsArray(payload.Get("messages"))
	messages := replayThinkingBlocks(history, hasReasoningText, thinks, false)
	sized := payload.With("messages", messages)
	limit := payload.Get("max_tokens")
	if !js.IsUndefined(limit) {
		if err := c.fitContext(sized, "deepseek"); err != nil {
			return nil, err
		}
	}
	if js.Nullish(limit) {
		var err error
		if limit, err = c.safeMaxTokens(sized, "deepseek"); err != nil {
			return nil, err
		}
	}
	if js.Nullish(limit) {
		limit = c.catalog().AnyMaxOutput("deepseek", model)
	}
	if js.Nullish(limit) {
		limit = 64_000.0
		if js.AsObject(thinking).Get("type") == "enabled" {
			limit = 32_000.0
		}
	}
	effort := js.Undefined
	if disabled {
		thinking = js.Undefined
	} else if effort = payload.Get("effort"); js.Nullish(effort) {
		effort = payload.Get("reasoning_effort")
	}
	body, err := c.defaultMessagesPayload(sized.Set("effort", effort).Set("max_tokens", limit).Set("thinking", thinking))
	if err != nil {
		return nil, err
	}
	if temperature := payload.Get("temperature"); !js.IsUndefined(body.Get("temperature")) && !js.IsUndefined(temperature) {
		body.Set("temperature", temperature)
	}
	if disabled {
		body.Set("thinking", js.Obj("type", "disabled"))
	}
	return dropLoneSurrogates(body), nil
}

// dropLoneSurrogates is sanitizeDeepSeekJsonPayload: DeepSeek's JSON parser
// refuses them in text, while schemas are left alone.
func dropLoneSurrogates(body *js.Object) *js.Object {
	clean := func(value any) any {
		if text, ok := value.(string); ok {
			return js.StripLoneSurrogates(text)
		}
		return value
	}
	var everywhere, content func(any) any
	each := func(items []any, f func(any) any) []any {
		out := make([]any, len(items))
		for i, item := range items {
			out[i] = f(item)
		}
		return out
	}
	everywhere = func(value any) any {
		if items, ok := js.AsArray(value); ok {
			return each(items, everywhere)
		}
		record := js.AsObject(value)
		if record == nil {
			return clean(value)
		}
		out := js.Obj()
		for key, child := range record.All() {
			out.Set(key, everywhere(child))
		}
		return out
	}
	content = func(value any) any {
		if items, ok := js.AsArray(value); ok {
			return each(items, content)
		}
		record := js.AsObject(value)
		if record == nil {
			return clean(value)
		}
		out := record.Clone()
		replaceProperty(out, "text", clean)
		replaceProperty(out, "thinking", clean)
		replaceProperty(out, "content", content)
		if out.Get("type") == "tool_use" {
			replaceProperty(out, "input", everywhere)
		}
		return out
	}
	out := body.Clone()
	replaceProperty(out, "messages", func(value any) any {
		messages, ok := js.AsArray(value)
		if !ok {
			return value
		}
		return mapObjects(messages, func(message *js.Object) *js.Object {
			next := message.Clone()
			replaceProperty(next, "content", content)
			replaceProperty(next, "reasoning_content", clean)
			replaceProperty(next, "tool_calls", func(value any) any {
				calls, ok := js.AsArray(value)
				if !ok {
					return value
				}
				return mapObjects(calls, func(call *js.Object) *js.Object {
					fn := js.AsObject(call.Get("function"))
					if fn == nil {
						return call
					}
					fn = fn.Clone()
					replaceProperty(fn, "arguments", clean)
					return call.With("function", fn)
				})
			})
			return next
		})
	})
	replaceProperty(out, "system", content)
	return out
}
