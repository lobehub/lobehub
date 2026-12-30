package modelruntime

import (
	"errors"
	"net/url"
	"regexp"
	"slices"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// Port of providers/openai and providers/azureOpenai.

var openAI = openAIRuntime{
	baseURL: "https://api.openai.com/v1", window: "openai", supportsAudio: true,
	payload: openAIPayload, responses: openAIResponsesPayload,
	responsesAnchoring: func(c *conversion, base, model string) string {
		return c.responsesAnchoringFor(base, model, "OPENAI_RESPONSES_TOOL_ANCHORING")
	},
}

func hasAudio(payload *js.Object) bool {
	messages, _ := js.AsArray(payload.Get("messages"))
	for _, message := range messages {
		parts, _ := js.AsArray(js.AsObject(message).Get("content"))
		for _, part := range parts {
			if js.AsObject(part).Get("type") == "audio_url" {
				return true
			}
		}
	}
	return false
}

// flexTier adds the service tier the operator asked for.
func (c *conversion) flexTier(body *js.Object, model string) {
	if !supportsFlexTier(model) {
		return
	}
	if flag, _ := c.env("OPENAI_SERVICE_TIER_FLEX"); flag == "1" {
		body.Set("service_tier", "flex")
	}
}

func (c *conversion) searchContextSize() any {
	if size, _ := c.env("OPENAI_SEARCH_CONTEXT_SIZE"); size != "" {
		return size
	}
	return js.Undefined
}

func (c *conversion) openAISearchTool() *js.Object {
	tool := js.Obj("type", "web_search")
	if size := c.searchContextSize(); size != js.Undefined {
		tool.Set("search_context_size", size)
	}
	return tool
}

// appendTools is `[...(tools || []), ...extra]`.
func appendTools(tools any, extra ...any) any {
	list, _ := js.AsArray(tools)
	return append(slices.Clone(list), extra...)
}

func openAIPayload(c *conversion, payload *js.Object) (*js.Object, error) {
	model, search := js.AsString(payload.Get("model")), payload.Get("enabledSearch")
	audio := hasAudio(payload)
	body := payload.Without("enabledSearch", "model")
	if !audio && (isResponsesModel(model) || js.Truthy(search)) {
		return body.Set("apiMode", "responses"), nil
	}
	if isOpenAIReasoningModel(model) {
		if audio {
			body.Set("apiMode", "chatCompletion")
		}
		return pruneReasoning(body.Set("model", model)), nil
	}
	if strings.Contains(model, "-search-") {
		body.Set("frequency_penalty", js.Undefined).Set("model", model).Set("presence_penalty", js.Undefined).
			Set("stream", defaultStream(payload)).Set("temperature", js.Undefined).Set("top_p", js.Undefined)
		c.flexTier(body, model)
		if size := c.searchContextSize(); size != js.Undefined {
			body.Set("web_search_options", js.Obj("search_context_size", size))
		}
		return body, nil
	}
	if audio {
		body.Set("apiMode", "chatCompletion")
	}
	body.Set("model", model)
	c.flexTier(body, model)
	return body.Set("stream", defaultStream(payload)), nil
}

// pruneReasoning is pruneReasoningPayload.
func pruneReasoning(payload *js.Object) *js.Object {
	model := js.AsString(payload.Get("model"))
	stream := !slices.Contains(noStreamModels, model)
	effort := js.AsObject(payload.Get("reasoning")).Get("effort")
	if !js.Truthy(effort) {
		effort = payload.Get("reasoning_effort")
	}
	role := "developer"
	if slices.Contains(noDeveloperRoleModels, model) {
		role = "user"
	}
	messages, _ := js.AsArray(payload.Get("messages"))
	body := payload.Without("stream_options", "logprobs", "top_logprobs").
		Set("frequency_penalty", 0.0).
		Set("messages", mapObjects(messages, func(message *js.Object) *js.Object {
			if message.Get("role") == "system" {
				return message.With("role", role)
			}
			return message
		})).
		Set("presence_penalty", 0.0).Set("stream", stream)
	if options := payload.Get("stream_options"); stream && js.Truthy(options) {
		body.Set("stream_options", options)
	}
	for _, key := range []string{"logprobs", "temperature", "top_logprobs", "top_p"} {
		value := js.Undefined
		if effort == "none" {
			value = payload.Get(key)
		}
		body.Set(key, value)
	}
	return body
}

func automaticSummary(payload *js.Object) *js.Object {
	return js.AsObject(payload.Get("reasoning")).Clone().Set("summary", "auto")
}

func openAIResponsesPayload(c *conversion, payload *js.Object) *js.Object {
	model, tools := js.AsString(payload.Get("model")), payload.Get("tools")
	if js.Truthy(payload.Get("enabledSearch")) {
		tools = appendTools(tools, c.openAISearchTool())
	}
	body := payload.Without("enabledSearch", "model", "tools", "verbosity").Set("model", model)
	if !isOpenAIReasoningModel(model) {
		c.flexTier(body, model)
		return body.Set("stream", defaultStream(payload)).Set("tools", tools)
	}
	reasoning := automaticSummary(payload)
	if isGPTPro(model) {
		reasoning.Set("effort", "high")
	}
	body.Set("reasoning", reasoning)
	c.flexTier(body, model)
	body.Set("stream", defaultStream(payload)).Set("tools", tools)
	if isComputerUse(model) {
		body.Set("truncation", "auto")
	}
	text := js.Undefined
	if verbosity := payload.Get("verbosity"); js.Truthy(verbosity) {
		text = js.Obj("verbosity", verbosity)
	}
	return pruneReasoning(body.Set("text", text))
}

var azureReasoning = regexp.MustCompile(`gpt-[5-9](?:$|[.-])`)

func isAzureReasoningModel(model string) bool {
	return azureReasoning.MatchString(model) || strings.Contains(model, "o1") || strings.Contains(model, "o3")
}

func azureMessages(payload *js.Object, model string) []any {
	role := "developer"
	if matchesAny(model, noDeveloperRoleModels) {
		role = "user"
	}
	messages, _ := js.AsArray(payload.Get("messages"))
	return mapObjects(messages, func(message *js.Object) *js.Object {
		if message.Get("role") == "system" && isAzureReasoningModel(model) {
			return message.With("role", role)
		}
		return message
	})
}

// deployment is `payload.deploymentName ?? payload.model`.
func deployment(payload *js.Object) any {
	if name := payload.Get("deploymentName"); !js.Nullish(name) {
		return name
	}
	return payload.Get("model")
}

func (c *conversion) azureOpenAI(payload, plan *js.Object) (*Request, error) {
	base := c.option("baseURL")
	if js.Nullish(base) {
		base = c.option("endpoint")
	}
	u, err := url.Parse(js.Trim(js.AsString(base)))
	if err != nil || u.Host == "" {
		return nil, badInput("the Azure endpoint is missing or invalid")
	}
	path := strings.TrimRight(u.Path, "/")
	if slices.Contains(strings.Split(path, "/"), "openai") {
		path = ""
	}
	u.Path, u.RawPath, u.RawQuery, u.Fragment = path+"/openai/v1", "", "", ""
	request, err := c.openAI(openAIRuntime{
		baseURL: u.String(), fixedBase: true, useResponsesModels: responsesOnlyModels,
		payload: azurePayload, responses: azureResponsesPayload, refuse: azureFailure,
		responsesAnchoring: func(c *conversion, base, model string) string {
			return c.responsesAnchoringFor(base, model, "AZURE_OPENAI_RESPONSES_TOOL_ANCHORING")
		},
	}, payload, plan)
	// The vendor's error mapping knows no kind for a file over the limit.
	var refused *RefusedError
	if errors.As(err, &refused) && refused.Type == inputTooLarge {
		err = badInput(refused.Message)
	}
	return request, err
}

func azurePayload(c *conversion, payload *js.Object) (*js.Object, error) {
	model := js.AsString(payload.Get("model"))
	body := payload.Without("deploymentName", "enabledSearch", "model", "dropMismatchedThinking", "preserveThinking")
	if isResponsesModel(model) || js.Truthy(payload.Get("enabledSearch")) {
		return body.Set("apiMode", "responses"), nil
	}
	sampling := []string{
		"frequency_penalty", "logit_bias", "logprobs", "max_tokens", "presence_penalty", "temperature", "top_logprobs", "top_p",
	}
	body = body.Without(append(sampling, "reasoning_effort")...)
	if !isAzureReasoningModel(model) {
		for _, key := range sampling {
			body.Set(key, payload.Get(key))
		}
	}
	effort := payload.Get("reasoning_effort")
	if effort == "minimal" {
		effort = "low"
	}
	stream := any(false)
	if !strings.Contains(model, "o1") {
		stream = defaultStream(payload)
	}
	return body.Set("messages", azureMessages(payload, model)).Set("model", deployment(payload)).
		Set("reasoning_effort", effort).Set("stream", stream), nil
}

func azureResponsesPayload(c *conversion, payload *js.Object) *js.Object {
	model, tools, text := js.AsString(payload.Get("model")), payload.Get("tools"), payload.Get("text")
	if js.Truthy(payload.Get("enabledSearch")) {
		tools = appendTools(tools, c.openAISearchTool())
	}
	if verbosity := payload.Get("verbosity"); js.Truthy(verbosity) {
		text = js.AsObject(text).Clone().Set("verbosity", verbosity)
	}
	body := payload.Without("deploymentName", "enabledSearch", "model", "dropMismatchedThinking", "preserveThinking", "tools", "verbosity").
		Set("messages", azureMessages(payload, model)).Set("model", deployment(payload))
	if !isAzureReasoningModel(model) {
		return body.Set("text", text).Set("tools", tools)
	}
	return pruneReasoning(body.Set("reasoning", automaticSummary(payload)).
		Set("stream", defaultStream(payload)).Set("text", text).Set("tools", tools))
}
