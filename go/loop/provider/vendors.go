package provider

import (
	"math"
	"strings"

	"github.com/lobehub/lobehub/go/agent/js"
)

// Port of the vendors under providers/ that createOpenAICompatibleRuntime serves
// with an address, headers and at most a small change to the payload.

const placeholderKey = "placeholder-to-avoid-error"

// compatible holds one runtime per api type.
var compatible = map[string]openAIRuntime{
	"ai21":                 {baseURL: "https://api.ai21.com/studio/v1", payload: ai21Payload},
	"ai302":                {baseURL: "https://api.302.ai/v1", refuse: ai302Failure},
	"ai360":                {baseURL: "https://api.360.cn/v1", payload: ai360Payload},
	"akashchat":            {baseURL: "https://chatapi.akash.network/api/v1", payload: akashPayload},
	"antgroup":             {baseURL: "https://api.ant-ling.com/v1", payload: antGroupPayload},
	"baichuan":             {baseURL: "https://api.baichuan-ai.com/v1", payload: baichuanPayload},
	"bailiancodingplan":    {baseURL: "https://coding.dashscope.aliyuncs.com/v1", payload: bailianPlanPayload, chat: qwenChat},
	"cerebras":             {baseURL: "https://api.cerebras.ai/v1", payload: cerebrasPayload, chat: reasoningChat},
	"cohere":               {baseURL: "https://api.cohere.ai/compatibility/v1", payload: coherePayload, noUsage: true, noUser: true},
	"cometapi":             {baseURL: "https://api.cometapi.com/v1", payload: streamingPayload},
	"fireworksai":          {baseURL: "https://api.fireworks.ai/inference/v1"},
	"giteeai":              {baseURL: "https://ai.gitee.com/v1"},
	"github":               {baseURL: "https://models.github.ai/inference", payload: gitHubPayload, invalidKeyType: "InvalidGithubToken"},
	"glmcodingplan":        {baseURL: "https://open.bigmodel.cn/api/coding/paas/v4", payload: codingPlanPayload},
	"groq":                 {baseURL: "https://api.groq.com/openai/v1", payload: groqPayload, chat: reasoningChat, refuse: groqFailure},
	"higress":              {headers: higressHeaders},
	"hunyuan":              {baseURL: "https://tokenhub.tencentmaas.com/v1", payload: hunyuanPayload},
	"infiniai":             {baseURL: "https://cloud.infini-ai.com/maas/v1", payload: infiniPayload},
	"internlm":             {baseURL: "https://chat.intern-ai.org.cn/api/v1", payload: internLMPayload},
	"jina":                 {baseURL: "https://deepsearch.jina.ai/v1"},
	"lmstudio":             {baseURL: "http://127.0.0.1:1234/v1", apiKey: placeholderKey},
	"longcat":              {baseURL: "https://api.longcat.chat/openai/v1", payload: longCatPayload},
	"magpie":               {baseURL: "http://127.0.0.1:3425/v1", apiKey: placeholderKey, client: magpieClient, plainClient: true},
	"minimaxcodingplan":    {baseURL: "https://api.minimaxi.com/v1", payload: miniMaxPlanPayload},
	"mistral":              {baseURL: "https://api.mistral.ai/v1", payload: mistralPayload, noUsage: true, noUser: true},
	"modelscope":           {baseURL: "https://api-inference.modelscope.cn/v1"},
	"nebius":               {baseURL: "https://api.studio.nebius.com/v1", payload: streamingPayload},
	"novita":               {baseURL: "https://api.novita.ai/v3/openai", headers: js.Obj("X-Novita-Source", "lobechat")},
	"nvidia":               {baseURL: "https://integrate.api.nvidia.com/v1", window: "nvidia", payload: nvidiaPayload},
	"ollamacloud":          {baseURL: "https://ollama.com/v1", payload: modelLastPayload},
	"openrouter":           {baseURL: "https://openrouter.ai/api/v1", payload: openRouterPayload, headers: openRouterHeaders},
	"perplexity":           {baseURL: "https://api.perplexity.ai", payload: perplexityPayload},
	"ppio":                 {baseURL: "https://api.ppinfra.com/v3/openai", headers: js.Obj("X-API-Source", "lobechat")},
	"qiniu":                {baseURL: "https://openai.qiniu.com/v1", apiKey: placeholderKey},
	"sambanova":            {baseURL: "https://api.sambanova.ai/v1"},
	"search1api":           {baseURL: "https://api.search1api.com/v1", payload: search1Payload},
	"sensenova":            {baseURL: "https://token.sensenova.cn/v1", payload: senseNovaPayload},
	"siliconcloud":         {baseURL: "https://api.siliconflow.cn/v1", payload: siliconPayload, refuse: siliconFailure, bareErrors: true},
	"spark":                {baseURL: "https://spark-api-open.xf-yun.com/v1", payload: sparkPayload, chat: sparkChat, noUser: true, rebase: sparkAddress},
	"sparkmaas":            {baseURL: "https://maas-api.cn-huabei-1.xf-yun.com/v2", payload: sparkMaaSPayload, noUser: true},
	"stepfun":              {baseURL: "https://api.stepfun.com/v1", payload: stepfunPayload},
	"straico":              {baseURL: "https://api.straico.com/v0", payload: straicoPayload},
	"streamlake":           {baseURL: "https://wanqing.streamlakeapi.com/api/gateway/v1/endpoints", payload: streamLakePayload},
	"supergrok":            xai,
	"taichu":               {baseURL: "https://cloud.zidongtaichu.com/maas/v1", payload: taichuPayload},
	"tencentcloud":         {baseURL: "https://api.lkeap.cloud.tencent.com/v1"},
	"togetherai":           {baseURL: "https://api.together.xyz/v1", headers: togetherHeaders},
	"unsloth":              {baseURL: "http://127.0.0.1:8888/v1", apiKey: placeholderKey},
	"upstage":              {baseURL: "https://api.upstage.ai/v1/solar"},
	"v0":                   {baseURL: "https://api.v0.dev/v1"},
	"vercelaigateway":      {baseURL: "https://ai-gateway.vercel.sh/v1", payload: vercelPayload, headers: vercelHeaders},
	"vllm":                 {baseURL: "http://localhost:8000/v1"},
	"volcenginecodingplan": {baseURL: "https://ark.cn-beijing.volces.com/api/coding/v3", payload: codingPlanPayload},
	"wenxin":               {baseURL: "https://qianfan.baidubce.com/v2", payload: wenxinPayload},
	"xinference":           {baseURL: "http://localhost:9997/v1"},
	"zeroone":              {baseURL: "https://api.lingyiwanwu.com/v1"},
}

var (
	// The TypeScript code counts the request id once per process, not per request.
	higressHeaders = js.Obj(
		"HTTP-Referer", "https://lobehub.com", "X-Title", "LobeHub", "x-Request-Id", "lobe-chat-1",
	)
	openRouterHeaders = js.Obj(
		"HTTP-Referer", "https://lobehub.com", "X-OpenRouter-Categories", "personal-agent,general-chat",
		"X-OpenRouter-Title", "LobeHub",
	)
	togetherHeaders = js.Obj("HTTP-Referer", "https://chat-preview.lobehub.com", "X-Title", "Lobe Chat")
	vercelHeaders   = js.Obj("http-referer", "https://lobehub.com", "x-title", "LobeHub")
)

// withoutChat are the providers that make images, speech or decisions only.
var withoutChat = map[string]bool{
	"bfl": true, "comfyui": true, "doubaospeech": true, "elevenlabs": true, "fal": true, "fishaudio": true, "typesafe": true,
}

// APITypeOf is the api type that serves a provider configured with its own key.
// The runtime maps of the TypeScript code name the two Azure runtimes differently.
func APITypeOf(provider string) string {
	switch provider {
	case "azure":
		return "azureopenai"
	case "azureai":
		return "azure"
	case "router":
		return "newapi"
	case "anthropic", "bedrock", "chatgpt", "cloudflare", "deepseek", "githubcopilot", "google", "huggingface",
		"kimicodingplan", "meta", "minimax", "moonshot", "ollama", "qwen", "replicate", "vertexai", "volcengine", "xai",
		"xiaomimimo", "zhipu":
		return provider
	}
	if _, ok := compatible[provider]; ok || withoutChat[provider] || vendorRouters[provider] != nil {
		return provider
	}
	return "openai"
}

func magpieClient(c *conversion, configured *js.Object) *js.Object {
	if c.Version == "" {
		c.lack("version")
	}
	return js.Obj("User-Agent", "lobehub/"+c.Version).Assign(configured)
}

// optional is the value when keep holds and undefined otherwise.
func optional(keep bool, value any) any {
	if keep {
		return value
	}
	return js.Undefined
}

// thinkingFlag is the thinking mode as a boolean, undefined for any other.
func thinkingFlag(payload *js.Object) any {
	switch js.AsObject(payload.Get("thinking")).Get("type") {
	case "enabled":
		return true
	case "disabled":
		return false
	}
	return js.Undefined
}

func ai21Payload(_ *conversion, payload *js.Object) (*js.Object, error) {
	return payload.With("stream", !js.Truthy(payload.Get("tools"))), nil
}

func ai360Payload(_ *conversion, payload *js.Object) (*js.Object, error) {
	tools := payload.Get("tools")
	if js.Truthy(payload.Get("enabledSearch")) {
		tools = appendTools(tools, js.Obj("type", "web_search", "web_search", js.Obj("search_mode", "auto")))
	}
	return payload.Without("enabledSearch", "tools").Set("stream", !js.Truthy(tools)).Set("tools", tools), nil
}

func akashPayload(_ *conversion, payload *js.Object) (*js.Object, error) {
	model := payload.Get("model")
	body := payload.Without("model", "thinking").Set("allowed_openai_params", []any{"reasoning_effort"}).
		Set("cache", js.Obj("no-cache", true)).Set("model", model)
	if model == "DeepSeek-V3-1" {
		body.Set("chat_template_kwargs", js.Obj("thinking", thinkingFlag(payload)))
	}
	return body, nil
}

func antGroupPayload(_ *conversion, payload *js.Object) (*js.Object, error) {
	body := payload.Without("enabledSearch", "reasoning_effort", "thinking")
	if effort := payload.Get("reasoning_effort"); js.Truthy(effort) {
		body.Set("reasoning", js.Obj("effort", effort))
	}
	if mode := js.AsObject(payload.Get("thinking")).Get("type"); js.Truthy(mode) {
		body.Set("thinking", js.Obj("type", mode))
	}
	if js.Truthy(payload.Get("enabledSearch")) {
		body.Set("enable_search", true)
	}
	return body, nil
}

func (c *conversion) envOr(name, fallback string) string {
	if value, _ := c.env(name); value != "" {
		return value
	}
	return fallback
}

func baichuanPayload(c *conversion, payload *js.Object) (*js.Object, error) {
	tools := payload.Get("tools")
	if js.Truthy(payload.Get("enabledSearch")) {
		tools = appendTools(tools, js.Obj("type", "web_search", "web_search", js.Obj(
			"enable", true, "search_mode", c.envOr("BAICHUAN_SEARCH_MODE", "performance_first"),
		)))
	}
	model := payload.Get("model")
	temperature, _ := resolveSampling(payload.Get("temperature"), js.Undefined, samplingRules{halveTemperature: true})
	body := payload.Without("model", "enabledSearch", "temperature", "thinking", "tools").
		Set("model", model).Set("temperature", temperature).Set("tools", tools)
	if strings.HasPrefix(js.AsString(model), "Baichuan-M") {
		body.Set("frequency_penalty", js.Undefined).Set("presence_penalty", js.Undefined)
	}
	if budget := js.AsObject(payload.Get("thinking")).Get("budget_tokens"); !js.IsUndefined(budget) {
		if budget != 0.0 {
			budget = js.Or(math.Min(js.ToNumber(budget), 1024), js.Undefined)
		}
		body.Set("budget_tokens", budget)
	}
	return body, nil
}

// planThinking is what the coding plans take in place of thinking.
func planThinking(body, payload *js.Object) *js.Object {
	thinking := js.AsObject(payload.Get("thinking"))
	if budget := thinking.Get("budget_tokens"); thinking.Get("type") == "enabled" && budget != 0.0 {
		body.Set("enable_thinking", true).Set("thinking_budget", js.Or(budget, js.Undefined))
	}
	return body
}

func parallelTools(body, payload *js.Object) *js.Object {
	if js.Truthy(payload.Get("tools")) {
		body.Set("parallel_tool_calls", true)
	}
	return body
}

func codingPlanPayload(_ *conversion, payload *js.Object) (*js.Object, error) {
	body := planThinking(payload.Without("model", "thinking"), payload)
	return parallelTools(body.Set("model", payload.Get("model")).Set("stream", true), payload), nil
}

func bailianPlanPayload(_ *conversion, payload *js.Object) (*js.Object, error) {
	temperature, topP := resolveSampling(payload.Get("temperature"), payload.Get("top_p"), samplingRules{
		temperature: between(0, 2), topP: between(0, 1),
	})
	body := planThinking(payload.Without("model", "presence_penalty", "temperature", "thinking", "top_p"), payload).
		Set("frequency_penalty", js.Undefined).Set("model", payload.Get("model")).
		Set("presence_penalty", between(-2, 2).apply(payload.Get("presence_penalty"))).Set("stream", true).
		Set("temperature", temperature).Set("top_p", topP)
	return parallelTools(body, payload), nil
}

func miniMaxPlanPayload(c *conversion, payload *js.Object) (*js.Object, error) {
	if !miniMaxAlwaysThinks(js.AsString(payload.Get("model"))) {
		return codingPlanPayload(c, payload)
	}
	body, err := miniMaxPayload(c, payload)
	if err != nil {
		return nil, err
	}
	return body.Set("stream", true), nil
}

// openEffort maps LobeHub's efforts to the three gpt-oss knows.
var openEffort = map[any]any{
	"low": "low", "minimal": "low", "medium": "medium", "high": "high", "xhigh": "high", "max": "high",
}

func askedEffort(payload *js.Object) any {
	return js.Or(js.Or(payload.Get("reasoning_effort"), js.AsObject(payload.Get("reasoning")).Get("effort")), payload.Get("effort"))
}

func cerebrasPayload(_ *conversion, payload *js.Object) (*js.Object, error) {
	model := strings.ToLower(js.AsString(payload.Get("model")))
	mode, effort := js.AsObject(payload.Get("thinking")).Get("type"), askedEffort(payload)
	disabled := mode == "disabled" || effort == "none"
	glm, oss := strings.Contains(model, "glm"), strings.Contains(model, "gpt-oss")
	format := js.Or(payload.Get("reasoning_format"), "parsed")
	body := payload.Without(
		"frequency_penalty", "presence_penalty", "model", "thinking", "reasoning", "reasoning_effort", "effort", "reasoning_format",
	)
	switch {
	case glm && disabled:
		body.Set("reasoning_effort", "none")
	case glm:
		body.Set("reasoning_format", format)
	case strings.Contains(model, "gemma-4"):
		if disabled {
			body.Set("reasoning_effort", "none")
		} else if mode == "enabled" || js.Truthy(effort) {
			body.Set("reasoning_effort", "medium").Set("reasoning_format", "parsed")
		}
		oss = false
	case oss && disabled:
		body.Set("reasoning_format", "hidden")
	case oss:
		mapped, ok := openEffort[effort]
		if !ok {
			mapped = "medium"
		}
		body.Set("reasoning_effort", mapped).Set("reasoning_format", format)
	}
	return body.Set("messages", withReasoningField(payload)).Set("model", payload.Get("model")), nil
}

func coherePayload(_ *conversion, payload *js.Object) (*js.Object, error) {
	body := payload.Without("frequency_penalty", "presence_penalty", "top_p")
	for _, key := range []string{"top_p", "frequency_penalty", "presence_penalty"} {
		if value := between(0, 1).apply(payload.Get(key)); !js.IsUndefined(value) {
			body.Set(key, value)
		}
	}
	return body, nil
}

func modelLastPayload(_ *conversion, payload *js.Object) (*js.Object, error) {
	return payload.Without("model").Set("model", payload.Get("model")), nil
}

func streamingPayload(_ *conversion, payload *js.Object) (*js.Object, error) {
	return payload.Without("model").Set("model", payload.Get("model")).Set("stream", true), nil
}

func straicoPayload(_ *conversion, payload *js.Object) (*js.Object, error) {
	return payload.Without("model").Set("model", payload.Get("model")).Set("stream", false), nil
}

func gitHubPayload(_ *conversion, payload *js.Object) (*js.Object, error) {
	model := js.AsString(payload.Get("model"))
	if strings.HasPrefix(model, "o1") || strings.HasPrefix(model, "o3") {
		return pruneReasoning(payload).Set("stream", false), nil
	}
	if model == "xai/grok-3-mini" {
		return payload.With("frequency_penalty", js.Undefined, "presence_penalty", js.Undefined), nil
	}
	return payload.With("stream", defaultStream(payload)), nil
}

func groqPayload(_ *conversion, payload *js.Object) (*js.Object, error) {
	model := strings.ToLower(js.AsString(payload.Get("model")))
	disabled := js.AsObject(payload.Get("thinking")).Get("type") == "disabled"
	effort := askedEffort(payload)
	body := payload.Without("temperature", "thinking", "reasoning", "reasoning_effort", "effort")
	if matchesAny(model, []string{"deepseek-r1", "qwen3"}) {
		format := "parsed"
		if disabled {
			format = "hidden"
		}
		body.Set("reasoning_format", format)
	}
	if strings.Contains(model, "qwen3.6-27b") {
		if disabled || effort == "none" {
			body.Set("reasoning_effort", "none")
		} else {
			body.Set("reasoning_effort", "default")
		}
	} else if mapped, ok := openEffort[effort]; ok && strings.Contains(model, "gpt-oss-") {
		body.Set("reasoning_effort", mapped)
	}
	temperature := payload.Get("temperature")
	if js.Nullish(temperature) {
		temperature = js.Undefined
	}
	return body.Set("messages", withReasoningField(payload)).Set("stream", defaultStream(payload)).Set("temperature", positive(temperature)), nil
}

func hunyuanPayload(c *conversion, payload *js.Object) (*js.Object, error) {
	model := payload.Get("model")
	placeholder := js.Undefined
	if model == "hy3-preview" || model == "hy3" {
		placeholder = ""
	}
	history, _ := js.AsArray(payload.Get("messages"))
	messages := mapObjects(history, func(message *js.Object) *js.Object { return replayReasoningContent(message, placeholder) })
	thinking := js.Undefined
	if given := payload.Get("thinking"); js.Truthy(given) {
		thinking = js.Obj("type", js.AsObject(given).Get("type"))
	}
	body := payload.Without("enabledSearch", "model", "thinking").Set("frequency_penalty", js.Undefined).
		Set("stream", defaultStream(payload)).Set("thinking", thinking).Set("messages", messages).Set("model", model).
		Set("presence_penalty", js.Undefined)
	if js.Truthy(payload.Get("enabledSearch")) {
		fast, _ := c.env("HUNYUAN_ENABLE_SPEED_SEARCH")
		body.Set("citation", true).Set("enable_enhancement", true).Set("enable_speed_search", fast == "1").Set("search_info", true)
	}
	return body, nil
}

func infiniPayload(_ *conversion, payload *js.Object) (*js.Object, error) {
	return payload.Without("model", "thinking").Set("enable_thinking", thinkingFlag(payload) == true).
		Set("model", payload.Get("model")), nil
}

func internLMPayload(_ *conversion, payload *js.Object) (*js.Object, error) {
	body := payload.Without("thinking")
	if mode := js.AsObject(payload.Get("thinking")).Get("type"); !js.IsUndefined(mode) {
		body.Set("thinking_mode", mode == "enabled")
	}
	return body, nil
}

func longCatPayload(c *conversion, payload *js.Object) (*js.Object, error) {
	temperature, _ := resolveSampling(payload.Get("temperature"), js.Undefined, samplingRules{
		halveTemperature: true, temperature: between(0, 1),
	})
	limit := payload.Get("max_tokens")
	if js.IsUndefined(limit) {
		limit = c.catalog().maxOutput("longcat", js.AsString(payload.Get("model")))
	}
	body := payload.Without("frequency_penalty", "max_tokens", "presence_penalty", "temperature", "thinking").
		Set("max_tokens", limit).Set("stream", true).Set("temperature", temperature)
	if js.Truthy(payload.Get("thinking")) {
		mode := "disabled"
		if thinkingFlag(payload) == true {
			mode = "enabled"
		}
		body.Set("thinking", js.Obj("type", mode))
	}
	return body, nil
}

func mistralPayload(_ *conversion, payload *js.Object) (*js.Object, error) {
	temperature, topP := resolveSampling(payload.Get("temperature"), payload.Get("top_p"), samplingRules{halveTemperature: true})
	body := js.Obj("temperature", temperature, "top_p", topP)
	if limit := payload.Get("max_tokens"); !js.Nullish(limit) {
		body.Set("max_tokens", limit)
	}
	body.Set("messages", mistralMessages(payload)).Set("model", payload.Get("model"))
	effort := payload.Get("reasoning_effort")
	if !js.Truthy(effort) {
		switch thinkingFlag(payload) {
		case true:
			effort = "high"
		case false:
			effort = "none"
		}
	}
	if js.Truthy(effort) {
		body.Set("reasoning_effort", effort)
	}
	body.Set("stream", true)
	if tools := payload.Get("tools"); js.Truthy(tools) {
		body.Set("tools", tools)
	}
	return body, nil
}

// mistralMessages puts earlier reasoning in a part of its own before the text.
func mistralMessages(payload *js.Object) []any {
	history, _ := js.AsArray(payload.Get("messages"))
	return mapObjects(history, func(message *js.Object) *js.Object {
		text := reasoningText(message)
		if !js.Truthy(text) {
			return message
		}
		rest := message.Without("reasoning", "reasoning_content")
		content := rest.Get("content")
		if parts, ok := js.AsArray(content); ok {
			content = outgoingParts(rest, parts)
		}
		said, isList := js.AsArray(content)
		if !isList && js.Truthy(content) {
			said = []any{js.Obj("text", content, "type", "text")}
		}
		thought := js.Obj("thinking", []any{js.Obj("text", text, "type", "text")}, "type", "thinking")
		return rest.Set("content", append([]any{thought}, said...))
	})
}

func nvidiaPayload(_ *conversion, payload *js.Object) (*js.Object, error) {
	model, messages := payload.Get("model"), payload.Get("messages")
	if history, ok := js.AsArray(messages); ok {
		messages = mapObjects(history, func(message *js.Object) *js.Object {
			text := js.AsObject(message.Get("reasoning")).Get("content")
			if message.Get("role") != "assistant" || !js.Truthy(text) {
				return message
			}
			return message.Without("reasoning").Set("reasoning_content", text)
		})
	}
	body := payload.Without("model", "thinking", "messages").Set("model", model).Set("messages", messages)
	if flag := thinkingFlag(payload); !js.IsUndefined(flag) {
		switch model {
		case "z-ai/glm4.7", "z-ai/glm5":
			body.Set("chat_template_kwargs", js.Obj("enable_thinking", flag, "clear_thinking", false))
		case "qwen/qwen3.5-397b-a17b":
			body.Set("chat_template_kwargs", js.Obj("enable_thinking", flag))
		default:
			body.Set("chat_template_kwargs", js.Obj("thinking", flag))
		}
	}
	return body, nil
}

func openRouterPayload(_ *conversion, payload *js.Object) (*js.Object, error) {
	model := js.AsString(payload.Get("model"))
	thinking := js.AsObject(payload.Get("thinking"))
	mode, budget := thinking.Get("type"), thinking.Get("budget_tokens")
	var reasoning *js.Object
	switch effort, level := payload.Get("reasoning_effort"), payload.Get("thinkingLevel"); {
	case mode == "disabled":
		reasoning = js.Obj("enabled", false)
	case !js.IsUndefined(budget):
		reasoning = js.Obj("max_tokens", budget)
	case js.Truthy(effort):
		reasoning = js.Obj("effort", effort)
	case js.Truthy(level):
		reasoning = js.Obj("effort", level)
	}

	paints := matchesAny(model, []string{"-image", "flux"}) || parseGoogleModel(model).family == "nanoBanana"
	config, modalities := payload.Get("image_config"), payload.Get("modalities")
	if js.Nullish(modalities) && paints {
		modalities = []any{"image", "text"}
	}
	if js.Nullish(config) && paints {
		image := js.Obj()
		if ratio := payload.Get("imageAspectRatio"); js.Truthy(ratio) && ratio != "auto" {
			image.Set("aspect_ratio", ratio)
		}
		if size := payload.Get("imageResolution"); size == "512" {
			image.Set("image_size", "0.5K")
		} else if js.Truthy(size) {
			image.Set("image_size", size)
		}
		if image.Len() > 0 {
			config = image
		}
	}
	body := payload.Without(
		"reasoning_effort", "thinking", "reasoning", "thinkingLevel", "imageAspectRatio", "imageResolution", "model",
	)
	if js.Truthy(config) {
		body.Set("image_config", config)
	}
	if js.Truthy(modalities) {
		body.Set("modalities", modalities)
	}
	if js.Truthy(payload.Get("enabledSearch")) {
		model += ":online"
	}
	body.Set("model", model)
	if reasoning != nil {
		body.Set("reasoning", reasoning)
	}
	return body.Set("stream", defaultStream(payload)), nil
}

// below2 drops a temperature of 2 and more.
func below2(temperature any) any {
	return optional(!(js.ToNumber(temperature) >= 2), temperature)
}

func undefinedOr(value, fallback any) any {
	if js.IsUndefined(value) {
		return fallback
	}
	return value
}

func perplexityPayload(_ *conversion, payload *js.Object) (*js.Object, error) {
	presence, frequency := payload.Get("presence_penalty"), js.Undefined
	if presence == 0.0 {
		presence, frequency = js.Undefined, js.Or(payload.Get("frequency_penalty"), 1.0)
	}
	temperature := payload.Get("temperature")
	if js.Nullish(temperature) {
		temperature = js.Undefined
	}
	if js.Nullish(presence) {
		presence = js.Undefined
	}
	return payload.Without("presence_penalty", "frequency_penalty", "stream", "temperature").
		Set("frequency_penalty", frequency).Set("presence_penalty", presence).
		Set("stream", undefinedOr(payload.Get("stream"), true)).Set("temperature", below2(temperature)), nil
}

func search1Payload(_ *conversion, payload *js.Object) (*js.Object, error) {
	body := payload.Without("presence_penalty", "frequency_penalty", "stream", "temperature")
	if presence := payload.Get("presence_penalty"); presence != 0.0 {
		body.Set("presence_penalty", presence)
	} else {
		body.Set("frequency_penalty", js.Or(payload.Get("frequency_penalty"), 1.0))
	}
	return body.Set("stream", undefinedOr(payload.Get("stream"), true)).Set("temperature", below2(payload.Get("temperature"))), nil
}

func senseNovaPayload(_ *conversion, payload *js.Object) (*js.Object, error) {
	body := payload.Without("frequency_penalty", "presence_penalty", "temperature", "top_p")
	for _, key := range []string{"frequency_penalty", "presence_penalty", "temperature"} {
		n, ok := payload.Get(key).(float64)
		body.Set(key, optional(ok && n > 0 && n <= 2, n))
	}
	n, ok := payload.Get("top_p").(float64)
	return body.Set("top_p", optional(ok && n > 0 && n < 1, n)), nil
}

func siliconPayload(_ *conversion, payload *js.Object) (*js.Object, error) {
	thinking := js.AsObject(payload.Get("thinking"))
	limit := payload.Get("max_tokens")
	if !js.IsUndefined(limit) {
		limit = between(1, 16_384).clamp(js.ToNumber(limit))
	}
	body := payload.Without("max_tokens", "model", "thinking", "reasoning_effort").Set("max_tokens", limit).
		Set("model", payload.Get("model"))
	if mode := thinking.Get("type"); thinking != nil && !js.IsUndefined(mode) {
		body.Set("enable_thinking", mode == "enabled")
	}
	budget := thinking.Get("budget_tokens")
	if budget == 0.0 {
		budget = 1.0
	}
	if js.Truthy(budget) {
		body.Set("thinking_budget", between(128, 32_768).clamp(js.ToNumber(budget)))
	}
	if effort := payload.Get("reasoning_effort"); thinking.Get("type") != "disabled" && js.Truthy(effort) {
		body.Set("reasoning_effort", effort)
	}
	return body, nil
}

// sparkAddress is where a Spark model is served, whatever address is configured.
func sparkAddress(model string) string {
	switch model {
	case "spark-x2-flash":
		return "https://spark-api-open.xf-yun.com/agent/v1"
	case "spark-x2":
		return "https://spark-api-open.xf-yun.com/x2"
	case "spark-x1.5":
		return "https://spark-api-open.xf-yun.com/v2"
	}
	return "https://spark-api-open.xf-yun.com/v1"
}

func sparkPayload(c *conversion, payload *js.Object) (*js.Object, error) {
	tools := payload.Get("tools")
	if js.Truthy(payload.Get("enabledSearch")) {
		tools = appendTools(tools, js.Obj("type", "web_search", "web_search", js.Obj(
			"enable", true, "search_mode", c.envOr("SPARK_SEARCH_MODE", "normal"),
		)))
	}
	return payload.Without("deploymentName", "enabledSearch", "model", "thinking", "tools").Set("model", deployment(payload)).
		Set("thinking", js.Obj("type", js.AsObject(payload.Get("thinking")).Get("type"))).Set("tools", tools), nil
}

func sparkMaaSPayload(_ *conversion, payload *js.Object) (*js.Object, error) {
	body := payload.Without("apiMode", "enabledSearch", "reasoning_effort", "thinking", "top_k").
		Set("stream", defaultStream(payload)).Set("temperature", 1.0)
	if typ := js.AsObject(payload.Get("thinking")).Get("type"); js.Truthy(typ) {
		body.Set("thinking", js.Obj("type", typ))
	}
	return body.Set("top_p", 0.95), nil
}

func stepfunPayload(_ *conversion, payload *js.Object) (*js.Object, error) {
	tools := payload.Get("tools")
	if js.Truthy(payload.Get("enabledSearch")) {
		tools = appendTools(tools, js.Obj(
			"function", js.Obj("description", "use web_search to search information on the internet"), "type", "web_search",
		))
	}
	return payload.Without("enabledSearch", "stream", "tools").Set("stream", defaultStream(payload)).Set("tools", tools), nil
}

func streamLakePayload(_ *conversion, payload *js.Object) (*js.Object, error) {
	return payload.Without("thinking").Set("enable_thinking", thinkingFlag(payload)), nil
}

func taichuPayload(_ *conversion, payload *js.Object) (*js.Object, error) {
	temperature, topP := payload.Get("temperature"), payload.Get("top_p")
	if !js.IsUndefined(temperature) {
		temperature = math.Max(js.ToNumber(temperature)/2, 0.01)
	}
	if !js.IsUndefined(topP) {
		topP = between(0.1, 9.9).clamp(js.ToNumber(topP) / 2)
	}
	return payload.Without("temperature", "top_p").Set("temperature", temperature).Set("top_p", topP), nil
}

func vercelPayload(_ *conversion, payload *js.Object) (*js.Object, error) {
	effort, verbosity := payload.Get("reasoning_effort"), payload.Get("verbosity")
	thinking := js.AsObject(payload.Get("thinking"))
	var reasoning *js.Object
	if budget := thinking.Get("budget_tokens"); thinking.Get("type") == "disabled" {
		reasoning = js.Obj("enabled", false)
	} else if !js.IsUndefined(budget) {
		reasoning = js.Obj("enabled", true, "max_tokens", budget)
	} else if js.Truthy(effort) {
		reasoning = js.Obj("enabled", true)
	}
	options := js.Obj()
	if model := js.AsString(payload.Get("model")); strings.Contains(model, "openai") && (js.Truthy(verbosity) || reasoning != nil) {
		own := js.Obj()
		if js.Truthy(effort) {
			own.Set("reasoningEffort", effort).Set("reasoningSummary", "auto")
		}
		if js.Truthy(verbosity) {
			own.Set("textVerbosity", verbosity)
		}
		options.Set("openai", own)
	}
	body := payload.Without("reasoning_effort", "thinking", "reasoning", "verbosity")
	if reasoning != nil {
		body.Set("reasoning", reasoning)
	}
	return body.Set("providerOptions", options), nil
}

func wenxinPayload(_ *conversion, payload *js.Object) (*js.Object, error) {
	body := payload.Without("enabledSearch", "thinking").Set("stream", true)
	if js.Truthy(payload.Get("enabledSearch")) {
		body.Set("web_search", js.Obj("enable", true, "enable_citation", true, "enable_trace", true))
	}
	if given := payload.Get("thinking"); js.Truthy(given) {
		thinking := js.AsObject(given)
		mode, budget := thinking.Get("type"), thinking.Get("budget_tokens")
		body.Set("enable_thinking", optional(js.Truthy(mode), mode != "disabled"))
		if !js.IsUndefined(budget) && budget != 0.0 {
			body.Set("thinking_budget", between(100, 16_384).clamp(js.ToNumber(budget)))
		}
	}
	return body, nil
}

// ai302Failure only recognizes a refused key and names no other error.
func ai302Failure(r *reading, e *ModelError) *Failure {
	if e.status == 401 {
		return r.failure(e, "InvalidProviderAPIKey", js.Obj("error", 401.0, "errorType", "InvalidProviderAPIKey"))
	}
	return r.failure(e, "", js.Obj("error", e.object()))
}

func (r *reading) failure(e *ModelError, kind string, detail *js.Object) *Failure {
	return &Failure{Type: kind, Name: e.Name, Message: e.Message, Detail: detail.Set("provider", r.provider)}
}

func groqFailure(r *reading, e *ModelError) *Failure {
	if e.status == 403 {
		return r.failure(e, "LocationNotSupportError", js.Obj("error", e.object(), "errorType", "LocationNotSupportError"))
	}
	return r.openAIFailure(e)
}

func siliconFailure(r *reading, e *ModelError) *Failure {
	switch e.status {
	case 401:
		return r.failure(e, "InvalidProviderAPIKey", js.Obj("error", 401.0, "errorType", "InvalidProviderAPIKey"))
	case 403:
		return r.failure(e, "ProviderBizError", js.Obj(
			"error", 403.0, "errorType", "ProviderBizError",
			"message", "Please check if your API Key balance is sufficient, or if you are using an unverified API Key to access models that require verification.",
		))
	}
	var code, data any = js.Undefined, js.Undefined
	var message any
	if inner := js.Or(maybe(e.body, "error"), e.body); e.api && js.Truthy(inner) {
		code, message, data = get(inner, "code"), get(inner, "message"), get(inner, "data")
	} else {
		message = e.Message
		if e.code != nil && !e.api {
			code = e.code
		}
	}
	if !js.Truthy(code) && !js.Truthy(message) && !js.Truthy(data) {
		return r.failure(e, "", js.Obj("error", e.object()))
	}
	return r.failure(e, "ProviderBizError", js.Obj(
		"error", js.Obj("code", code, "data", data, "message", message), "errorType", "ProviderBizError",
	))
}
