package modelruntime

import (
	"math"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// Port of the OpenAI-compatible vendors that only shape the payload:
// providers/{zhipu,qwen,xai,meta,volcengine,xiaomimimo}.

var (
	zhipu = openAIRuntime{baseURL: "https://open.bigmodel.cn/api/paas/v4", payload: zhipuPayload, chat: zhipuChat}
	qwen  = openAIRuntime{baseURL: "https://dashscope.aliyuncs.com/compatible-mode/v1", payload: qwenPayload, chat: qwenChat}
	xai   = openAIRuntime{
		baseURL: "https://api.x.ai/v1", useResponses: true, cacheKeyPrefix: "grok-",
		payload: alwaysResponses, responses: xaiResponsesPayload,
	}
	meta = openAIRuntime{
		baseURL: "https://api.meta.ai/v1", useResponses: true, payload: alwaysResponses, responses: metaResponsesPayload,
	}
	volcengine = openAIRuntime{
		baseURL: "https://ark.cn-beijing.volces.com/api/v3", payload: volcenginePayload, responses: volcengineResponsesPayload,
		// Their reasoning comes encrypted, and only the Responses API takes it back.
		defaultResponses: []string{"doubao-seed-", "coze-"},
		prepare: func(body *js.Object) (*js.Object, *js.Object) {
			return body.Without("safety_identifier"), nil
		},
	}
	xiaomi = openAIRuntime{baseURL: "https://api.xiaomimimo.com/v1", payload: xiaomiPayload, supportsAudio: true}
)

func alwaysResponses(_ *conversion, payload *js.Object) (*js.Object, error) {
	return payload.With("apiMode", "responses"), nil
}

var glmPattern = regexp.MustCompile(`^glm-(\d+)(?:\.(\d+))?$`)

// parseGLM returns -1 for a missing part.
func parseGLM(model string) (major, minor int) {
	id := normalizeModelID(model)
	if id == "glm-5.3-flash" {
		id = "glm-5.3"
	}
	match := glmPattern.FindStringSubmatch(id)
	if match == nil {
		return -1, -1
	}
	major, _ = strconv.Atoi(match[1])
	if minor = -1; match[2] != "" {
		minor, _ = strconv.Atoi(match[2])
	}
	return major, minor
}

var (
	thinkingGLM = regexp.MustCompile(`^glm-(\d+)(?:[.p](\d+))?(v)?`)
	namedQwen   = regexp.MustCompile(`^(qwen|kimi-k)(\d+)(?:\.(\d+))?`)
	otherQwen   = regexp.MustCompile(`^(?:deepseek|glm|minimax|qvq|qwq|qwen-)`)
)

// lastName is the model without the path in front of it.
func lastName(model string) string {
	id := js.ToLower(js.Trim(model))
	return id[strings.LastIndex(id, "/")+1:]
}

func atLeast(major, minor string, since, sinceMinor int) bool {
	a, _ := strconv.Atoi(major)
	b, _ := strconv.Atoi(minor)
	return a > since || a == since && b >= sinceMinor
}

// takesClearThinking is supportsClearThinkingParam. A name without a version is
// an alias, so the user's choice counts.
func takesClearThinking(model string) bool {
	id := lastName(model)
	if strings.HasPrefix(id, "glm-z") {
		return false
	}
	version := thinkingGLM.FindStringSubmatch(id)
	return version == nil || version[3] == "" && atLeast(version[1], version[2], 4, 7)
}

// takesPreserveThinking is supportsPreserveThinkingParam.
func takesPreserveThinking(model string) bool {
	id := lastName(model)
	if version := namedQwen.FindStringSubmatch(id); version != nil {
		since := 2
		if version[1] == "qwen" {
			since = 3
		}
		return atLeast(version[2], version[3], since, 6)
	}
	return !otherQwen.MatchString(id)
}

func reasoningHistory(payload *js.Object) []any {
	messages, _ := js.AsArray(payload.Get("messages"))
	return mapObjects(messages, func(message *js.Object) *js.Object {
		return replayReasoningContent(message, js.Undefined)
	})
}

func zhipuPayload(c *conversion, payload *js.Object) (*js.Object, error) {
	model := js.AsString(payload.Get("model"))
	major, minor := parseGLM(model)
	fireworks := strings.Contains(js.AsString(c.option("baseURL")), "fireworks.ai")
	preserve, effort, stream := payload.Get("preserveThinking"), payload.Get("reasoning_effort"), payload.Get("stream")

	var thinking *js.Object
	if given := payload.Get("thinking"); js.Truthy(given) {
		thinking = js.Obj("type", js.AsObject(given).Get("type"))
	}
	keep, chosen := preserve.(bool)
	if chosen = chosen && takesClearThinking(model); chosen {
		thinking = thinking.Clone().Set("clear_thinking", !keep)
	}
	if major > 5 || major == 5 && minor >= 3 {
		thinking = thinking.Clone().Set("type", "enabled")
	}

	tools := payload.Get("tools")
	if js.Truthy(payload.Get("enabledSearch")) {
		engine, _ := c.env("ZHIPU_SEARCH_ENGINE")
		if engine == "" {
			engine = "search_std"
		}
		tools = appendTools(tools, js.Obj("type", "web_search", "web_search", js.Obj(
			"enable", true, "result_sequence", "before", "search_engine", engine, "search_result", true,
		)))
	}
	limit := payload.Get("max_tokens")
	if js.IsUndefined(limit) {
		limit = c.catalog().MaxOutput("zhipu", model)
	}
	if n, ok := limit.(float64); ok {
		if strings.Contains(model, "glm-4v") {
			limit = math.Min(1024, n)
		} else if model == "glm-zero-preview" {
			limit = math.Min(15_300, n)
		}
	}
	rules := samplingRules{halveTemperature: true}
	if model == "glm-4-alltools" {
		rules.temperature, rules.topP = between(0.01, 0.99), between(0.01, 0.99)
	}
	temperature, topP := resolveSampling(payload.Get("temperature"), payload.Get("top_p"), rules)

	body := payload.Without(
		"enabledSearch", "max_tokens", "model", "preserveThinking", "reasoning_effort", "stream", "temperature", "thinking",
		"tools", "top_p",
	)
	for _, p := range []struct {
		key   string
		value any
	}{{"temperature", temperature}, {"top_p", topP}, {"max_tokens", limit}} {
		if !js.Nullish(p.value) {
			body.Set(p.key, p.value)
		}
	}
	// frequency_penalty and presence_penalty are not resolved and stay in place.
	body.Set("messages", reasoningHistory(payload)).Set("model", model)
	disabled := thinking.Get("type") == "disabled"
	if js.Truthy(effort) && !(fireworks && disabled) {
		body.Set("reasoning_effort", effort)
	}
	if fireworks && chosen && keep {
		body.Set("reasoning_history", "preserved")
	}
	sent, toolStream := js.Undefined, js.Undefined
	if thinking != nil && !(fireworks && js.Truthy(effort) && !disabled) {
		sent = thinking
	}
	if !fireworks && !js.Truthy(c.option("disableToolStream")) && js.Truthy(stream) &&
		(major >= 5 || major == 4 && minor >= 6) {
		toolStream = true
	}
	return body.Set("stream", stream).Set("thinking", sent).Set("tool_stream", toolStream).Set("tools", tools), nil
}

var (
	qwenVersioned   = regexp.MustCompile(`^qwen(\d+)(?:\.(\d+))?-([a-z][a-z0-9]*)(?:\b|[-.:])`)
	qwenWithoutRule = []string{
		"qwen-72b-chat", "qwen-14b-chat", "qwen-7b-chat", "qwen-1.8b-chat", "qwen-1.8b-longcontext-chat",
	}
)

// qwenAlwaysThinks is isThinkingForcedQwenModel.
func qwenAlwaysThinks(model string) bool {
	match := qwenVersioned.FindStringSubmatch(normalizeModelID(model))
	if match == nil || match[3] != "max" {
		return false
	}
	major, _ := strconv.Atoi(match[1])
	minor, _ := strconv.Atoi(match[2])
	return major > 3 || major == 3 && minor > 8
}

func qwenPayload(c *conversion, payload *js.Object) (*js.Object, error) {
	model := js.AsString(payload.Get("model"))
	given, effort := payload.Get("thinking"), payload.Get("reasoning_effort")
	thinking := js.AsObject(given)
	mode := thinking.Get("type")
	disabled := mode == "disabled"
	budget := thinking.Get("budget_tokens")
	if strings.HasPrefix(model, "qwen3.8-") && !disabled && js.Truthy(effort) || budget != 0.0 && !js.Truthy(budget) {
		budget = js.Undefined
	}
	body := payload.Without(
		"model", "presence_penalty", "reasoning_effort", "temperature", "thinking", "top_p", "enabledSearch", "preserveThinking",
	)
	setEffort := func(when bool) {
		if when && js.Truthy(effort) {
			body.Set("reasoning_effort", effort)
		}
	}
	switch {
	case strings.HasPrefix(model, "deepseek-v4"):
		if mode == "enabled" || disabled {
			body.Set("enable_thinking", !disabled)
		}
		setEffort(!disabled)
	case qwenAlwaysThinks(model):
		body.Set("enable_thinking", true)
		if !disabled {
			body.Set("thinking_budget", budget)
		}
		setEffort(!disabled)
	case strings.Contains(model, "-thinking"):
		body.Set("enable_thinking", true).Set("thinking_budget", budget)
		setEffort(true)
	case js.Truthy(given):
		if !js.IsUndefined(mode) {
			body.Set("enable_thinking", mode == "enabled")
		}
		body.Set("thinking_budget", budget)
		setEffort(!disabled)
	default:
		setEffort(true)
	}
	if preserve, ok := payload.Get("preserveThinking").(bool); ok && takesPreserveThinking(model) {
		body.Set("preserve_thinking", preserve)
	}
	penalty := js.Undefined
	if n, ok := payload.Get("presence_penalty").(float64); ok {
		if !slices.Contains(qwenWithoutRule, model) {
			n = between(-2, 2).clamp(n)
		}
		penalty = n
	}
	temperature, topP := resolveSampling(payload.Get("temperature"), payload.Get("top_p"), samplingRules{
		temperature: between(0, 2), topP: between(0, 1),
	})
	body.Set("frequency_penalty", js.Undefined).Set("messages", reasoningHistory(payload)).Set("model", model).
		Set("presence_penalty", penalty).Set("stream", true).Set("temperature", temperature).Set("top_p", topP)
	if search := payload.Get("enabledSearch"); js.Truthy(search) {
		strategy, _ := c.env("QWEN_SEARCH_STRATEGY")
		if strategy == "" {
			strategy = "standard"
		}
		body.Set("enable_search", search).Set("search_options", js.Obj("search_strategy", strategy))
	}
	if js.Truthy(payload.Get("tools")) {
		body.Set("parallel_tool_calls", true)
	}
	return body, nil
}

// responsesTextFormat moves response_format to where the Responses API reads it.
func responsesTextFormat(payload *js.Object) any {
	text := payload.Get("text")
	format := js.AsObject(payload.Get("response_format"))
	if format == nil {
		return text
	}
	next := js.Obj("type", format.Get("type"))
	if format.Get("type") == "json_schema" {
		next.Assign(js.AsObject(format.Get("json_schema")))
	}
	return js.AsObject(text).Clone().Set("format", next)
}

func metaResponsesPayload(_ *conversion, payload *js.Object) *js.Object {
	tools := payload.Get("tools")
	if js.Truthy(payload.Get("enabledSearch")) {
		tools = appendTools(tools, js.Obj("type", "web_search"))
	}
	return payload.Without("enabledSearch", "response_format", "text", "tools").
		Set("include", []any{"reasoning.encrypted_content"}).Set("text", responsesTextFormat(payload)).Set("tools", tools)
}

// dropSlashEnums removes the enum values xAI's schema check fails on.
func dropSlashEnums(value any) any {
	if items, ok := js.AsArray(value); ok {
		out := make([]any, len(items))
		for i, item := range items {
			out[i] = dropSlashEnums(item)
		}
		return out
	}
	record := js.AsObject(value)
	if record == nil {
		return value
	}
	out := js.Obj()
	for key, child := range record.All() {
		if options, ok := js.AsArray(child); ok && key == "enum" && slices.ContainsFunc(options, func(option any) bool {
			return strings.Contains(js.AsString(option), "/")
		}) {
			continue
		}
		out.Set(key, dropSlashEnums(child))
	}
	return out
}

func xaiResponsesPayload(_ *conversion, payload *js.Object) *js.Object {
	tools := payload.Get("tools")
	if list, ok := js.AsArray(tools); ok {
		tools = mapObjects(list, func(tool *js.Object) *js.Object {
			fn := js.AsObject(tool.Get("function"))
			if !js.Truthy(fn.Get("parameters")) {
				return tool
			}
			return tool.With("function", fn.With("parameters", dropSlashEnums(fn.Get("parameters"))))
		})
	}
	if js.Truthy(payload.Get("enabledSearch")) {
		tools = appendTools(tools, js.Obj("type", "web_search"), js.Obj("type", "x_search"))
	}
	return payload.Without("enabledSearch", "response_format", "text", "tools", "frequencyPenalty", "presencePenalty").
		Set("stop", js.Undefined).Set("tools", tools).Set("text", responsesTextFormat(payload)).
		Set("include", []any{"reasoning.encrypted_content"})
}

func setVolcengineReasoning(body, payload *js.Object, responses bool) {
	model := strings.ToLower(js.AsString(payload.Get("model")))
	mode, effort := js.AsObject(payload.Get("thinking")).Get("type"), payload.Get("reasoning_effort")
	sent := js.Undefined
	if mode == "enabled" || mode == "disabled" {
		sent = mode
	}
	if matchesAny(model, []string{"deepseek-v4", "glm-5-2"}) {
		if mode == "disabled" {
			effort = "minimal"
		} else if mode == "enabled" || js.Truthy(effort) {
			sent = "enabled"
			if !js.Truthy(effort) || responses && effort == "max" {
				effort = "high"
			}
		}
	}
	if !js.IsUndefined(sent) {
		body.Set("thinking", js.Obj("type", sent))
	}
	if js.Truthy(effort) {
		body.Set("reasoning_effort", effort)
	}
}

func volcenginePayload(_ *conversion, payload *js.Object) (*js.Object, error) {
	if js.Truthy(payload.Get("enabledSearch")) {
		return js.Obj("apiMode", "responses"), nil
	}
	body := payload.Without("deploymentName", "enabledSearch", "model", "thinking", "reasoning_effort").
		Set("model", deployment(payload))
	setVolcengineReasoning(body, payload, false)
	return body, nil
}

func volcengineResponsesPayload(_ *conversion, payload *js.Object) *js.Object {
	tools := payload.Get("tools")
	if js.Truthy(payload.Get("enabledSearch")) {
		tools = appendTools(tools, js.Obj(
			"function", js.Obj("sources", []any{"douyin", "moji", "toutiao"}), "type", "web_search",
		))
	}
	body := payload.Without("deploymentName", "enabledSearch", "model", "response_format", "text", "tools", "thinking", "reasoning_effort").
		Set("model", deployment(payload)).Set("text", responsesTextFormat(payload)).Set("tools", tools)
	setVolcengineReasoning(body, payload, true)
	return body
}

func xiaomiPayload(c *conversion, payload *js.Object) (*js.Object, error) {
	mode := js.AsObject(payload.Get("thinking")).Get("type")
	placeholder := js.Undefined
	if mode == "enabled" {
		placeholder = ""
	}
	messages := []any{}
	history, _ := js.AsArray(payload.Get("messages"))
	for _, item := range history {
		message := replayReasoningContent(js.AsObject(item), placeholder)
		if message.Get("role") == "user" {
			content := message.Get("content")
			text, isText := content.(string)
			parts, isList := js.AsArray(content)
			if isText && js.Trim(text) == "" || isList && len(parts) == 0 || js.Nullish(content) {
				continue
			}
		}
		messages = append(messages, message)
	}
	// The API refuses a request that ends with an assistant message.
	for len(messages) > 0 && js.AsObject(messages[len(messages)-1]).Get("role") == "assistant" {
		messages = messages[:len(messages)-1]
	}
	search, tools := js.Truthy(payload.Get("enabledSearch")), payload.Get("tools")
	if search {
		tools = appendTools(tools, js.Obj("type", "web_search"))
	}
	limit := payload.Get("max_tokens")
	if js.IsUndefined(limit) {
		limit = c.catalog().MaxOutput("xiaomimimo", js.AsString(payload.Get("model")))
	}
	body := payload.Without("enabledSearch", "thinking", "temperature", "tools", "top_p", "max_tokens", "stream").
		Set("max_completion_tokens", limit).Set("messages", messages).Set("stream", defaultStream(payload)).Set("tools", tools)
	if search {
		body.Set("webSearchEnabled", true)
	}
	if n, ok := payload.Get("temperature").(float64); ok {
		body.Set("temperature", between(0, 1.5).clamp(n))
	}
	if n, ok := payload.Get("top_p").(float64); ok {
		body.Set("top_p", between(0.01, 1).clamp(n))
	}
	if mode == "enabled" || mode == "disabled" {
		body.Set("thinking", js.Obj("type", mode))
	}
	return body, nil
}
