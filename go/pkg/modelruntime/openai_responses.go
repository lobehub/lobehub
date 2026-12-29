package modelruntime

import (
	"regexp"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// Port of core/protocols/openaiResponses, the request side.

const incrementalToolsNotice = "This is an incremental tools update. Previously declared tools remain available, and the tools declared next are available in addition to them."

const (
	additionalTools = "additional_tools"
	toolSearch      = "tool_search"
)

// responsesAnchoringFor is resolveOpenAIToolAnchoring.
func (c *conversion) responsesAnchoringFor(base, model, variable string) string {
	if !anchorsGPTTools(model) {
		return ""
	}
	override := c.option("responsesToolAnchoring")
	if js.Nullish(override) {
		override, _ = c.env(variable)
	}
	switch strings.ToLower(js.Trim(js.AsString(override))) {
	case "0", "false", "off":
		return ""
	case "1", "true", additionalTools:
		return additionalTools
	case toolSearch:
		return toolSearch
	}
	if officialAnchoring(base, "", "api.openai.com") {
		return additionalTools
	}
	return ""
}

func (c *conversion) openAIResponses(runtime openAIRuntime, payload, plan *js.Object, base string) (*Request, error) {
	logical := js.AsString(payload.Get("model"))
	handled := payload
	if runtime.responses != nil {
		handled = runtime.responses(c, payload)
	}
	rest := handled.Without(
		"messages", "reasoning_effort", "tools", "responsesTools", "reasoning", "responseMode", "max_tokens",
	)
	messages, _ := js.AsArray(handled.Get("messages"))
	tools, _ := js.AsArray(handled.Get("tools"))
	requestTools := handled.Get("tools")
	upstream := js.AsString(c.requestModelValue(rest.Get("model"), logical))

	native := handled.Get("responsesTools")
	mode := ""
	if !js.Truthy(native) && runtime.responsesAnchoring != nil {
		mode = runtime.responsesAnchoring(c, base, upstream)
	}
	var anchored map[int][]any
	if mode != "" {
		messages = applyActivationPlan(messages, tools, plan)
		var left []any
		if anchored, left = splitAnchoredTools(messages, tools, true); len(anchored) > 0 {
			if requestTools = js.Undefined; left != nil {
				requestTools = left
			}
		}
	}
	input, err := c.responsesInput(runtime, upstream, messages, mode, anchored)
	if err != nil {
		return nil, err
	}

	body := rest.Without("apiMode", "frequency_penalty", "presence_penalty", "dropMismatchedThinking", "preserveThinking")
	reasoning, effort := handled.Get("reasoning"), handled.Get("reasoning_effort")
	if js.Truthy(reasoning) || js.Truthy(effort) {
		next := js.AsObject(reasoning).Clone()
		if js.Truthy(effort) {
			next.Set("effort", effort)
		}
		body.Set("reasoning", next)
	}
	body.Set("input", input)
	if choice := js.AsObject(rest.Get("tool_choice")); choice != nil {
		body.Set("tool_choice", js.Obj("name", chosenTool(choice), "type", "function"))
	}
	if limit := handled.Get("max_tokens"); js.Truthy(limit) {
		body.Set("max_output_tokens", limit)
	}
	stream := js.Undefined
	if payload.Get("stream") != false {
		stream = true
	}
	body.Set("store", false).Set("stream", stream)
	if js.Nullish(native) {
		native = requestTools
		if list, ok := js.AsArray(requestTools); ok {
			native = mapObjects(list, responsesTool)
		}
	}
	body.Set("tools", native)
	c.setCacheKey(runtime, body)
	body.Set("safety_identifier", c.user())
	body = withModelSampling(body)
	body.Set("model", c.requestModelValue(body.Get("model"), logical))
	var extra *js.Object
	if runtime.prepare != nil {
		body, extra = runtime.prepare(body)
	}
	request, err := c.openAIRequest(runtime, base, "/responses", "", body, extra)
	if err != nil {
		return nil, err
	}
	request.reading = c.openAIReading(runtime, base)
	request.reading.streaming = stream == true
	request.reading.reasoningScope = c.signatureScope("reasoning", upstream, "responses")
	request.reading.open = (*modelStream).openResponses
	return request, nil
}

// responsesInput is convertOpenAIResponseInputs with strict tool pairing.
func (c *conversion) responsesInput(runtime openAIRuntime, model string, messages []any, mode string, anchored map[int][]any) ([]any, error) {
	scope := c.signatureScope("reasoning", model, "responses").fingerprint()
	paired, custom := pairedOutputs(messages), map[string]bool{}
	for _, item := range messages {
		if message := js.AsObject(item); message.Get("role") == "assistant" {
			for _, call := range toolCalls(message) {
				if record := js.AsObject(call); record.Get("type") == "custom" {
					custom[js.AsString(record.Get("id"))] = true
				}
			}
		}
	}
	input := []any{}
	var pending []any
	for i, item := range messages {
		message := js.AsObject(item)
		items, err := c.responsesItems(runtime, message, scope, paired, custom)
		if err != nil {
			return nil, err
		}
		input = append(input, items...)
		if tools := anchored[i]; len(tools) > 0 {
			id := message.Get("tool_call_id")
			if js.Nullish(id) {
				id = "message_" + string(js.AppendNumber(nil, float64(i)))
			}
			pending = append(pending, declareTools(mode, tools, js.AsString(id))...)
		}
		// The results of one batch stay together.
		if i+1 < len(messages) && message.Get("role") == "tool" && js.AsObject(messages[i+1]).Get("role") == "tool" {
			continue
		}
		input, pending = append(input, pending...), nil
	}
	return input, nil
}

var notWord = regexp.MustCompile(`[^\w-]`)

func declareTools(mode string, tools []any, anchor string) []any {
	declared := mapObjects(tools, responsesTool)
	if mode == additionalTools {
		return []any{
			js.Obj("content", incrementalToolsNotice, "role", "developer"),
			js.Obj("role", "developer", "tools", declared, "type", additionalTools),
		}
	}
	var names []string
	for i, tool := range tools {
		names = append(names, functionName(tool))
		declared[i] = js.AsObject(declared[i]).Set("defer_loading", true)
	}
	// JavaScript replaces each UTF-16 unit, so a character beyond the BMP gives two.
	var units strings.Builder
	for r := range js.CodePoints(anchor) {
		if r > 0xFFFF {
			units.WriteByte('_')
		}
		if r > 0x7F {
			r = '_'
		}
		units.WriteRune(r)
	}
	id := notWord.ReplaceAllString(units.String(), "_")
	id = "lobe_tool_load_" + id[:min(len(id), 48)]
	return []any{
		js.Obj(
			"arguments", js.Obj("limit", float64(len(names)), "query", strings.Join(names, " ")), "call_id", id,
			"execution", "client", "status", "completed", "type", "tool_search_call",
		),
		js.Obj(
			"call_id", id, "execution", "client", "status", "completed", "tools", declared, "type", "tool_search_output",
		),
	}
}

// replayedReasoning is the reasoning a stateless request carries for a message.
func replayedReasoning(reasoning *js.Object, scope string) []any {
	if items, _ := js.AsArray(reasoning.Get("responseItems")); len(items) > 0 {
		resolved := make([]any, 0, len(items))
		for _, item := range items {
			record := js.AsObject(item)
			if !js.Truthy(record.Get("encrypted_content")) {
				resolved = append(resolved, record.Without("id"))
				continue
			}
			// One item of another scope makes OpenAI refuse the request.
			content := resolveSignature(record.Get("encrypted_content"), scope, "reasoning")
			if content == "" {
				resolved = nil
				break
			}
			resolved = append(resolved, record.With("encrypted_content", content))
		}
		if resolved != nil {
			return resolved
		}
	}
	encrypted, summary := js.Undefined, []any{}
	if content := resolveSignature(reasoning.Get("signature"), scope, "reasoning"); content != "" {
		encrypted = content
	}
	if text := reasoning.Get("content"); js.Truthy(text) {
		summary = append(summary, js.Obj("text", text, "type", "summary_text"))
	} else if js.IsUndefined(encrypted) {
		return nil
	}
	return []any{js.Obj("encrypted_content", encrypted, "summary", summary, "type", "reasoning")}
}

func (c *conversion) responsesItems(runtime openAIRuntime, message *js.Object, scope string, paired, custom map[string]bool) ([]any, error) {
	if tools := message.Get("responsesTools"); js.Truthy(tools) {
		return []any{js.Obj("type", additionalTools, "role", "developer", "tools", tools)}, nil
	}
	items := replayedReasoning(js.AsObject(message.Get("reasoning")), scope)
	role := message.Get("role")
	if calls := toolCalls(message); role == "assistant" && len(calls) > 0 {
		for _, item := range calls {
			call := js.AsObject(item)
			if !paired[js.AsString(call.Get("id"))] {
				continue
			}
			fn := js.AsObject(call.Get("function"))
			out := js.Obj("call_id", call.Get("id"), "name", fn.Get("name"))
			if namespace := call.Get("namespace"); js.Truthy(namespace) {
				out.Set("namespace", namespace)
			}
			if call.Get("type") == "custom" {
				out.Set("input", fn.Get("arguments")).Set("type", "custom_tool_call")
			} else {
				out.Set("arguments", fn.Get("arguments")).Set("type", "function_call")
			}
			items = append(items, out)
		}
		return items, nil
	}
	switch role {
	case "tool":
		return c.responsesOutput(runtime, message, items, paired, custom)
	case "system":
		return append(items, message.Without("toolsAdded").Set("role", "developer")), nil
	}

	content := message.Get("content")
	if _, isText := content.(string); !isText {
		parts, _ := js.AsArray(content)
		converted := []any{}
		for _, item := range parts {
			part, err := c.responsesPart(runtime, js.AsObject(item), role == "assistant")
			if err != nil {
				return nil, err
			}
			if part != nil {
				converted = append(converted, part)
			}
		}
		if role == "assistant" && len(converted) == 0 {
			return items, nil
		}
		content = converted
	}
	return append(items, message.Without("model", "provider", "reasoning", "toolsAdded").Set("content", content)), nil
}

func (c *conversion) responsesOutput(runtime openAIRuntime, message *js.Object, items []any, paired, custom map[string]bool) ([]any, error) {
	id := message.Get("tool_call_id")
	if !paired[js.AsString(id)] {
		return items, nil
	}
	kind := "function_call_output"
	if custom[js.AsString(id)] {
		kind = "custom_tool_call_output"
	}
	if output := message.Get("responsesOutput"); !js.IsUndefined(output) {
		return append(items, js.Obj("call_id", id, "output", output, "type", kind)), nil
	}
	output := message.Get("content")
	var images []any
	if parts, ok := js.AsArray(output); ok {
		found := false
		for _, item := range parts {
			part := js.AsObject(item)
			if part.Get("type") != "image_url" {
				continue
			}
			found = true
			image, err := c.responsesPart(runtime, part, false)
			if err != nil {
				return nil, err
			}
			if image != nil {
				images = append(images, image)
			}
		}
		output = joinTexts(parts, found)
	}
	items = append(items, js.Obj("call_id", id, "output", output, "type", kind))
	if len(images) > 0 {
		label := js.Obj("text", "Image output of tool call "+js.ToString(id)+":", "type", "input_text")
		items = append(items, js.Obj("content", append([]any{label}, images...), "role", "user", "type", "message"))
	}
	return items, nil
}

// responsesPart returns nil for a part that is not sent.
func (c *conversion) responsesPart(runtime openAIRuntime, part *js.Object, assistant bool) (*js.Object, error) {
	kind := js.AsString(part.Get("type"))
	switch {
	case kind == "thinking":
		return nil, nil
	case kind == "text" && assistant:
		return part.With("type", "output_text"), nil
	case kind == "text":
		return part.With("type", "input_text"), nil
	case assistant:
		return nil, nil
	case kind == "audio_url":
		return nil, badInput("OpenAI raw audio input requires the Chat Completions API")
	}
	converted, err := c.completionPart(runtime, part)
	if err != nil {
		return nil, err
	}
	if kind == "video_url" {
		if uri := js.AsObject(converted.Get("video_url")).Get("url"); js.Truthy(uri) {
			return js.Obj("video_url", uri, "type", "input_video"), nil
		}
		return nil, nil
	}
	image := js.AsObject(converted.Get("image_url"))
	if !js.Truthy(image.Get("url")) {
		return nil, nil
	}
	out := js.Obj("image_url", image.Get("url"), "type", "input_image")
	if detail := image.Get("detail"); js.Truthy(detail) {
		out.Set("detail", detail)
	}
	return out, nil
}
