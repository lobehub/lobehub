package modelruntime

import (
	"errors"
	"math"
	"regexp"
	"slices"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// Port of core/protocols/anthropicMessages/{payload,chat}.ts and the request
// side of core/anthropicCompatible.

// messagesRuntime is one runtime built by createAnthropicCompatibleRuntime.
type messagesRuntime struct {
	baseURL string
	// lobeClient marks runtimes that use createDefaultAnthropicClient, which adds
	// LobeHub's user-agent and ANTHROPIC_BETA_HEADERS.
	lobeClient bool
	// anthropicCache marks Anthropic's own prompt cache.
	anthropicCache bool
	payload        func(*conversion, *js.Object) (*js.Object, error)
	// anchorTools decides tool placement when the channel does not.
	anchorTools func(c *conversion, baseURL string) bool
}

var anthropicRuntime = messagesRuntime{
	baseURL:    "https://api.anthropic.com",
	lobeClient: true, anthropicCache: true,
	payload: func(c *conversion, payload *js.Object) (*js.Object, error) {
		model := js.AsString(payload.Get("model"))
		messages, _ := js.AsArray(payload.Get("messages"))
		return c.defaultMessagesPayload(payload.With(
			"effort", resolveAnthropicEffort(model, payload.Get("effort"), payload.Get("reasoning_effort")),
			"messages", replayClaudeThinking(messages),
		))
	},
}

var messagesPath = regexp.MustCompile(`/v1(?:/messages)?/?$`)

func (c *conversion) anthropicMessages(runtime messagesRuntime, payload, plan *js.Object) (*Request, error) {
	if c.key = js.Trim(c.Route.APIKey); c.key == "" {
		return nil, errNoKey()
	}
	base := stripPath(js.Trim(js.AsString(c.option("baseURL"))), messagesPath)
	if base == "" {
		base = runtime.baseURL
	}
	if plan != nil {
		anchor, set := c.channelAnchoring(js.AsString(payload.Get("model")))
		if !set && runtime.anchorTools != nil {
			anchor = runtime.anchorTools(c, base)
		}
		if anchor {
			payload = anchorToolsInResults(payload, plan)
		}
	}
	model := js.AsString(payload.Get("model"))
	if messages, ok := js.AsArray(payload.Get("messages")); ok {
		payload = payload.With("messages", withAcceptedToolUseIDs(messages, model, c.mappedModel(model)))
	}
	canonical, err := runtime.payload(c, payload)
	if err != nil {
		// The runtime's error mapping knows these two kinds, and none for a file it
		// could not load.
		var refused *RefusedError
		if errors.As(err, &refused) && refused.Type != inputTooLarge && refused.Type != contextTooLong {
			err = &RefusedError{Type: "ProviderBizError", Message: refused.Message}
		}
		return nil, err
	}

	// Another address may refuse a cache lifetime or ignore it.
	if runtime.anthropicCache && base == runtime.baseURL {
		ttl := payload.Get("contextCachingTTL")
		if ttl == "1h" && !supportsClaudeCache(c.mappedModel(model)) {
			ttl = "5m"
		}
		canonical = withLongStepCache(canonical, ttl)
	}

	var headers headerSet
	headers.set("accept", "application/json")
	headers.set("anthropic-version", "2023-06-01")
	headers.set("content-type", "application/json")
	headers.set("x-api-key", c.key)
	if runtime.lobeClient {
		if c.Version == "" {
			c.lack("version")
		}
		headers.set("user-agent", "lobehub/"+c.Version)
	}
	configured := js.AsObject(c.option("defaultHeaders"))
	headers.setAll(configured)
	if runtime.lobeClient {
		if beta, _ := c.env("ANTHROPIC_BETA_HEADERS"); beta != "" {
			headers.set("anthropic-beta", beta)
		}
	}
	headers.setAll(c.requestHeaders)
	body, beta := c.inlineToolChanges(payload, canonical, base)
	if beta != "" {
		headers.set("anthropic-beta", beta)
	}

	stream := body.Get("stream")
	if js.Nullish(stream) {
		stream = payload.Get("stream")
	}
	if js.Nullish(stream) {
		stream = true
	}
	body = body.With("stream", stream)
	if mapped := c.mappedModel(model); body.Get("model") == model && mapped != model {
		body.Set("model", mapped)
	}
	// The mapped model can be a Claude the logical id did not reveal.
	upstream := js.AsString(body.Get("model"))
	if messages, ok := js.AsArray(body.Get("messages")); ok {
		body.Set("messages", stripAssistantPrefill(upstream, messages))
	}
	if js.AsObject(body.Get("thinking")).Get("type") == "disabled" && IsAlwaysThinkingClaude(upstream) {
		body.Delete("thinking")
	}
	// After everything that rewrites the thinking, so the field and its beta go together.
	if js.Truthy(payload.Get("dropMismatchedThinking")) && dropMismatched(body) {
		requested := beta
		if requested == "" {
			requested = betaHeader(c.requestHeaders)
		}
		headers.set("anthropic-beta", c.withBetas(betaHeader(configured), requested, thinkingBindingBeta))
	}
	metadata := js.Undefined
	if c.Options.User != "" {
		metadata = js.Obj("user_id", c.Options.User)
	}
	body.Set("metadata", metadata)

	asked := js.AsString(c.Payload.Get("model"))
	r := &reading{
		provider: c.Route.Provider, model: asked, price: c.price(c.Route.Provider, asked),
		cacheTTL: requestedCacheTTL(payload, body, runtime.anthropicCache), streaming: js.Truthy(stream),
		endpoint: base, address: base, unreachable: unreachableMessages, open: (*modelStream).openMessages,
	}
	if base != anthropicRuntime.baseURL {
		r.endpoint = desensitizeURL(base)
	}
	r.refuse = r.messagesFailure
	target := strings.TrimSuffix(base, "/") + "/v1/messages"
	return &Request{
		Client: AnthropicClient, Method: "POST", URL: target, Headers: headers, reading: r,
		Body: js.Stringify(c.Route.Rewrites.apply(target, body)),
	}, nil
}

// withLongStepCache is withLongStepCacheTTL: a step at the highest efforts can
// outlast the usual 5 minutes, and the next one would write the cache again.
func withLongStepCache(body *js.Object, ttl any) *js.Object {
	effort := js.AsObject(body.Get("output_config")).Get("effort")
	tools, _ := js.AsArray(body.Get("tools"))
	auto := (effort == "xhigh" || effort == "max") && js.AsObject(body.Get("thinking")).Get("type") != "disabled" &&
		slices.ContainsFunc(tools, func(tool any) bool { return js.AsObject(tool).Has("input_schema") })
	if ttl != "1h" && (!js.IsUndefined(ttl) || !auto) {
		return body
	}
	hour := func(item any) any {
		block := js.AsObject(item)
		control := js.AsObject(block.Get("cache_control"))
		if control == nil {
			return item
		}
		return block.With("cache_control", control.With("ttl", "1h"))
	}
	messages, _ := js.AsArray(body.Get("messages"))
	body = body.With("tools", mapped(tools, hour), "messages", mapped(messages, func(item any) any {
		if content, ok := js.AsArray(js.AsObject(item).Get("content")); ok {
			return js.AsObject(item).With("content", mapped(content, hour))
		}
		return item
	}))
	if system, ok := js.AsArray(body.Get("system")); ok {
		body.Set("system", mapped(system, hour))
	}
	return body
}

var smallContextClaude = regexp.MustCompile(`claude-3-opus-20240229|claude-3-haiku-20240307|claude-v2(:1)?$`)

func resolveMessagesMaxTokens(c *conversion, payload *js.Object, model, vendor string) any {
	limit := payload.Get("max_tokens")
	if js.Nullish(limit) {
		limit = c.catalog().MaxOutput(vendor, model)
	}
	if js.Truthy(limit) {
		return limit
	}
	switch js.AsObject(payload.Get("thinking")).Get("type") {
	case "enabled":
		return 32_000.0
	case "adaptive":
		return 64_000.0
	}
	if smallContextClaude.MatchString(model) {
		return 4096.0
	}
	return 64_000.0
}

// resolveClaudeThinking returns nil when the request carries no thinking field.
// upstream is the model a channel maps to, where the caller resolves it.
func resolveClaudeThinking(thinking *js.Object, maxTokens any, model, upstream string) *js.Object {
	display := js.Obj()
	if value := thinking.Get("display"); js.Truthy(value) {
		display.Set("display", value)
	} else if omitsThinkingDisplay(model) {
		display.Set("display", "summarized")
	}
	switch thinking.Get("type") {
	case "enabled":
		// How much these models think is set by the effort.
		if rejectsThinkingBudget(model) || rejectsThinkingBudget(upstream) {
			return js.Obj("type", "adaptive").Assign(display)
		}
		budget, _ := thinking.Get("budget_tokens").(float64)
		if budget == 0 {
			budget = 1024
		}
		limit, _ := maxTokens.(float64)
		return js.Obj("budget_tokens", math.Min(budget, limit-1), "type", "enabled").Assign(display)
	case "adaptive":
		return js.Obj("type", "adaptive").Assign(display)
	case "disabled":
		if !IsAlwaysThinkingClaude(model) && !IsAlwaysThinkingClaude(upstream) && isAdaptiveThinkingDefault(model) {
			return js.Obj("type", "disabled")
		}
		return nil
	}
	if isAdaptiveThinkingDefault(model) {
		return js.Obj("type", "adaptive").Assign(display)
	}
	return nil
}

func isForcedToolChoice(choice any) bool {
	return js.Truthy(choice) && choice != "auto" && choice != "none"
}

func chosenTool(choice any) any {
	return js.AsObject(js.AsObject(choice).Get("function")).Get("name")
}

func forcedToolChoiceInstruction(choice any) string {
	if js.AsObject(choice) != nil {
		return "You must respond by calling the `" + js.AsString(chosenTool(choice)) + "` tool. Do not reply with plain text."
	}
	return "You must respond by calling one of the provided tools. Do not reply with plain text."
}

func anthropicToolChoice(choice any) *js.Object {
	if js.AsObject(choice) != nil {
		return js.Obj("name", chosenTool(choice), "type", "tool")
	}
	if choice == "required" {
		return js.Obj("type", "any")
	}
	return js.Obj("type", choice)
}

func systemPrompt(messages []any) string {
	var prompts []string
	for _, item := range messages {
		message := js.AsObject(item)
		text, ok := message.Get("content").(string)
		if message.Get("role") == "system" && ok && js.Trim(text) != "" {
			prompts = append(prompts, text)
		}
	}
	return strings.Join(prompts, "\n\n")
}

// defaultMessagesPayload is buildDefaultAnthropicPayload.
func (c *conversion) defaultMessagesPayload(payload *js.Object) (*js.Object, error) {
	model := js.AsString(payload.Get("model"))
	messages, _ := js.AsArray(payload.Get("messages"))
	caching := true
	if value := payload.Get("enabledContextCaching"); !js.IsUndefined(value) {
		caching = js.Truthy(value)
	}
	maxTokens := resolveMessagesMaxTokens(c, payload, model, "anthropic")
	thinking := resolveClaudeThinking(js.AsObject(payload.Get("thinking")), maxTokens, model, "")
	thinks := thinking != nil && thinking.Get("type") != "disabled"

	tools := anthropicTools(payload.Get("tools"), caching)
	choice := payload.Get("tool_choice")
	refused := isForcedToolChoice(choice) && (thinks || rejectsForcedToolChoice(model))
	var toolChoice *js.Object
	if js.Truthy(choice) && len(tools) > 0 {
		if toolChoice = anthropicToolChoice(choice); refused {
			toolChoice = js.Obj("type", "auto")
		}
	}

	prompt := systemPrompt(messages)
	if toolChoice != nil && refused {
		if prompt != "" {
			prompt += "\n\n"
		}
		prompt += forcedToolChoiceInstruction(choice)
	}
	system := js.Undefined
	if prompt != "" {
		cache := js.Undefined
		if caching {
			cache = ephemeral()
		}
		system = []any{js.Obj("cache_control", cache, "text", prompt, "type", "text")}
	}

	var conversation []any
	for _, item := range messages {
		if js.AsObject(item).Get("role") != "system" {
			conversation = append(conversation, item)
		}
	}
	history, err := c.anthropicHistory(conversation, caching, defaultImageBudget)
	if err != nil {
		return nil, err
	}
	history = stripAssistantPrefill(model, history)

	requestTools := js.Undefined
	if js.Truthy(payload.Get("enabledSearch")) {
		tools = append(tools, c.webSearchTool())
	}
	if tools != nil {
		requestTools = tools
	}

	effort := payload.Get("effort")
	body := js.Obj("max_tokens", maxTokens, "messages", history, "model", model)
	if thinks {
		if js.Truthy(effort) {
			body.Set("output_config", js.Obj("effort", effort))
		}
		body.Set("system", system).Set("thinking", thinking)
		if toolChoice != nil {
			body.Set("tool_choice", toolChoice)
		}
		return body.Set("tools", requestTools), nil
	}

	temperature, topP := resolveModelSampling(model, payload.Get("temperature"), payload.Get("top_p"), true)
	body.Set("system", system).Set("temperature", temperature)
	if toolChoice != nil {
		body.Set("tool_choice", toolChoice)
	}
	body.Set("tools", requestTools)
	if thinking != nil {
		body.Set("thinking", thinking)
	}
	body.Set("top_p", topP)
	if js.Truthy(effort) && !(thinking != nil && rejectsDisabledThinkingAtEffort(model, effort)) {
		body.Set("output_config", js.Obj("effort", effort))
	}
	return body, nil
}

func (c *conversion) webSearchTool() *js.Object {
	tool := js.Obj("name", "web_search", "type", "web_search_20250305")
	if value, ok := c.env("ANTHROPIC_MAX_USES"); ok {
		if n, ok := js.Number(value); ok && n > 0 && n == math.Trunc(n) && !math.IsInf(n, 0) {
			tool.Set("max_uses", n)
		}
	}
	return tool
}

// withdrawnThinking is a block whose signature the stream could not keep.
func withdrawnThinking(part any) bool {
	p := js.AsObject(part)
	return p.Get("type") == "thinking" && p.Get("signature") == ""
}

// replayClaudeThinking is normalizeClaudeThinkingHistoryMessages: Claude only
// accepts signed thinking it produced itself.
func replayClaudeThinking(messages []any) []any {
	signed := func(part any) bool {
		p := js.AsObject(part)
		return p.Get("type") == "thinking" && js.Truthy(p.Get("signature"))
	}
	return mapObjects(messages, func(message *js.Object) *js.Object {
		if message.Get("role") != "assistant" {
			return message
		}
		content, _ := js.AsArray(message.Get("content"))
		hasContent := content != nil
		if text := js.AsString(message.Get("content")); js.Trim(text) != "" {
			content, hasContent = []any{textBlock(text)}, true
		}
		hasSigned := false
		for _, part := range content {
			hasSigned = hasSigned || signed(part)
		}
		var fromClaude bool
		if model := js.AsString(message.Get("model")); model != "" {
			fromClaude = isThinkingWithToolClaude(withoutClaudePrefix(model))
		} else {
			provider := message.Get("provider")
			fromClaude = provider == "anthropic" || provider == "bedrock"
		}
		if fromClaude && slices.ContainsFunc(content, withdrawnThinking) {
			return message.With("content", filter(content, func(part any) bool { return !withdrawnThinking(part) }))
		}
		if !fromClaude && hasSigned {
			kept := []any{}
			for _, part := range content {
				if !signed(part) {
					kept = append(kept, part)
				}
			}
			return message.With("content", kept)
		}
		reasoning := js.AsObject(message.Get("reasoning"))
		if !fromClaude || !js.Truthy(reasoning.Get("content")) || !js.Truthy(reasoning.Get("signature")) ||
			hasContent && hasSigned {
			return message
		}
		return message.With("content", append([]any{js.Obj(
			"signature", reasoning.Get("signature"), "thinking", reasoning.Get("content"), "type", "thinking",
		)}, content...))
	})
}
