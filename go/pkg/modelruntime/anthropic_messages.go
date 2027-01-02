package modelruntime

import (
	"encoding/base64"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// Port of packages/model-runtime/src/core/protocols/anthropicMessages/messages.ts.

func ephemeral() *js.Object { return js.Obj("type", "ephemeral") }

func supportedClaudeImage(mime string) bool {
	switch strings.ToLower(mime) {
	case "image/jpeg", "image/jpg", "image/png", "image/gif", "image/webp":
		return true
	}
	return false
}

func base64Block(kind, mime, data string) *js.Object {
	return js.Obj("source", js.Obj("data", data, "media_type", mime, "type", "base64"), "type", kind)
}

// splitDataURI is parseDataUri for a data URI with a non-empty base64 payload.
func splitDataURI(uri string) (mime, data string, ok bool) {
	if !strings.HasPrefix(uri, "data:") {
		return "", "", false
	}
	i := strings.Index(uri, ";base64,")
	if i <= len("data:") {
		return "", "", false
	}
	mime, data = uri[len("data:"):i], uri[i+len(";base64,"):]
	return mime, data, data != ""
}

// anthropicBlock returns nil for a part Claude cannot take.
func (c *conversion) anthropicBlock(part *js.Object) (*js.Object, error) {
	switch part.Get("type") {
	case "redacted_thinking", "thinking":
		return part.Clone(), nil
	case "text":
		if js.Truthy(part.Get("text")) {
			return part.Clone(), nil
		}
		return nil, nil
	case "image_url":
		uri := js.AsString(js.AsObject(part.Get("image_url")).Get("url"))
		if mime, data, ok := splitDataURI(uri); ok {
			mime = resolveBase64ImageType(mime, data)
			if !supportedClaudeImage(mime) {
				return nil, nil
			}
			return base64Block("image", mime, data), nil
		}
		if !isURL(uri) {
			return nil, &RefusedError{Type: "ProviderBizError", Message: "Invalid image URL: " + uri}
		}
		// Remote images were inlined with the budget. What is left is mostly a
		// file without content, which is dropped unless it is declared a picture.
		source, err := c.download(uri, wholeFile)
		if source == nil {
			return nil, err
		}
		mime := FileType(source.MIME, source.Data)
		if !supportedClaudeImage(mime) {
			return nil, nil
		}
		return base64Block("image", mime, base64.StdEncoding.EncodeToString(source.Data)), nil
	case "video_url":
		uri := js.AsString(js.AsObject(part.Get("video_url")).Get("url"))
		if mime, data, ok := splitDataURI(uri); ok && !strings.HasPrefix(uri, "mm_file://") {
			if !strings.HasPrefix(strings.ToLower(mime), "video/") {
				return nil, nil
			}
			return base64Block("video", mime, data), nil
		}
		if !strings.HasPrefix(uri, "mm_file://") && !isURL(uri) {
			return nil, &RefusedError{Type: "ProviderBizError", Message: "Invalid video URL: " + uri}
		}
		return js.Obj("source", js.Obj("type", "url", "url", uri), "type", "video"), nil
	}
	return nil, nil
}

func (c *conversion) anthropicContent(parts []any) ([]any, error) {
	out := []any{}
	for _, part := range parts {
		block, err := c.anthropicBlock(js.AsObject(part))
		if err != nil {
			return nil, err
		}
		if block != nil {
			out = append(out, block)
		}
	}
	return out, nil
}

func textBlock(text any) *js.Object { return js.Obj("text", text, "type", "text") }

func (c *conversion) anthropicToolResult(message *js.Object) (*js.Object, error) {
	content := []any{}
	if parts, ok := js.AsArray(message.Get("content")); ok {
		var err error
		if content, err = c.anthropicContent(parts); err != nil {
			return nil, err
		}
	} else if text := js.AsString(message.Get("content")); js.Trim(text) != "" {
		content = []any{textBlock(text)}
	}
	if len(content) == 0 {
		content = []any{textBlock("<empty_content>")}
	}
	return js.Obj("content", content, "tool_use_id", message.Get("tool_call_id"), "type", "tool_result"), nil
}

func toolUseInput(arguments any) *js.Object {
	text, ok := arguments.(string)
	if !ok {
		return js.Obj()
	}
	parsed, err := js.Parse(text)
	if err != nil {
		return js.Obj()
	}
	if input := js.AsObject(parsed); input != nil {
		return input
	}
	// A model sometimes wraps the arguments in an array.
	if items, ok := js.AsArray(parsed); ok && len(items) > 0 {
		if input := js.AsObject(items[0]); input != nil {
			return input
		}
	}
	return js.Obj()
}

// anthropicMessage returns nil for a message that is not sent.
func (c *conversion) anthropicMessage(message *js.Object, calls []any) (*js.Object, error) {
	content := message.Get("content")
	parts, isArray := js.AsArray(content)
	switch message.Get("role") {
	case "system":
		return js.Obj("content", content, "role", "user"), nil
	case "function":
		return js.Obj("content", content, "role", "assistant"), nil
	case "user":
		if isArray {
			blocks, err := c.anthropicContent(parts)
			if err != nil || len(blocks) == 0 {
				return nil, err
			}
			return js.Obj("content", blocks, "role", "user"), nil
		}
		if js.Trim(js.AsString(content)) == "" {
			return nil, nil
		}
		return js.Obj("content", content, "role", "user"), nil
	case "assistant":
		text := js.AsString(content)
		if len(calls) > 0 {
			if !isArray {
				parts = nil
				if js.Trim(text) != "" {
					parts = []any{textBlock(text)}
				}
			}
			blocks, err := c.anthropicContent(parts)
			if err != nil {
				return nil, err
			}
			for _, call := range calls {
				tool := js.AsObject(call)
				fn := js.AsObject(tool.Get("function"))
				blocks = append(blocks, js.Obj(
					"id", tool.Get("id"), "input", toolUseInput(fn.Get("arguments")),
					"name", fn.Get("name"), "type", "tool_use",
				))
			}
			return js.Obj("content", blocks, "role", "assistant"), nil
		}
		if isArray {
			blocks, err := c.anthropicContent(parts)
			if err != nil || len(blocks) == 0 {
				return nil, err
			}
			return js.Obj("content", blocks, "role", "assistant"), nil
		}
		if text = js.Trim(text); text == "" {
			return nil, nil
		}
		return js.Obj("content", text, "role", "assistant"), nil
	}
	return nil, nil
}

func toolCalls(message *js.Object) []any {
	calls, _ := js.AsArray(message.Get("tool_calls"))
	return calls
}

// anthropicHistory is buildAnthropicMessages: every tool_use is followed at once
// by its result, whatever order the messages came in.
func (c *conversion) anthropicHistory(input []any, caching bool, budget imageBudget) ([]any, error) {
	// One dead link must not end the call: the image stays in the history, so
	// every later turn would end as well.
	budget.omitUnavailable = true
	messages, err := c.inlineImages(input, budget)
	if err != nil {
		return nil, err
	}

	known := map[string]bool{}
	for _, item := range messages {
		message := js.AsObject(item)
		if message.Get("role") != "assistant" {
			continue
		}
		for _, call := range toolCalls(message) {
			if id := js.AsString(js.AsObject(call).Get("id")); id != "" {
				known[id] = true
			}
		}
	}
	results := map[string]*js.Object{}
	for _, item := range messages {
		message := js.AsObject(item)
		id := js.AsString(message.Get("tool_call_id"))
		if message.Get("role") != "tool" || !known[id] {
			continue
		}
		block, err := c.anthropicToolResult(message)
		if err != nil {
			return nil, err
		}
		results[id] = block
	}

	out := []any{}
	for _, item := range messages {
		message := js.AsObject(item)
		var paired, blocks []any
		switch message.Get("role") {
		case "assistant":
			for _, call := range toolCalls(message) {
				if block := results[js.AsString(js.AsObject(call).Get("id"))]; block != nil {
					paired = append(paired, call)
					blocks = append(blocks, block)
				}
			}
		case "tool":
			if known[js.AsString(message.Get("tool_call_id"))] {
				continue
			}
			content := message.Get("content")
			if _, ok := js.AsArray(content); ok {
				content = string(js.Stringify(content))
			} else if !js.Truthy(content) {
				content = "<empty_content>"
			}
			out = append(out, js.Obj("content", content, "role", "user"))
			continue
		}
		built, err := c.anthropicMessage(message, paired)
		if err != nil {
			return nil, err
		}
		if built != nil {
			out = append(out, built)
		}
		if len(blocks) > 0 {
			out = append(out, js.Obj("content", blocks, "role", "user"))
		}
	}
	if caching {
		markCacheBreakpoint(out)
	}
	return out, nil
}

func markCacheBreakpoint(messages []any) {
	for i, item := range messages {
		message := js.AsObject(item)
		content := message.Get("content")
		text, isText := content.(string)
		if i < len(messages)-1 {
			if isText && message.Get("role") == "user" {
				message.Set("content", []any{textBlock(text)})
			}
			continue
		}
		if isText {
			message.Set("content", []any{js.Obj("cache_control", ephemeral(), "text", text, "type", "text")})
			continue
		}
		if blocks, _ := js.AsArray(content); len(blocks) > 0 {
			last := js.AsObject(blocks[len(blocks)-1])
			if kind := last.Get("type"); kind != "thinking" && kind != "redacted_thinking" {
				last.Set("cache_control", ephemeral())
			}
		}
	}
}

// anthropicTools is buildAnthropicTools. It returns nil when no tools are sent.
func anthropicTools(value any, caching bool) []any {
	tools, ok := js.AsArray(value)
	if !ok {
		return nil
	}
	out := make([]any, len(tools))
	for i, tool := range tools {
		fn := js.AsObject(js.AsObject(tool).Get("function"))
		cache := js.Undefined
		if caching && i == len(tools)-1 {
			cache = ephemeral()
		}
		out[i] = js.Obj(
			"cache_control", cache, "description", fn.Get("description"),
			"input_schema", normalizeAnthropicToolSchema(fn.Get("parameters")), "name", fn.Get("name"),
		)
	}
	return out
}

func stripAssistantPrefill(model string, messages []any) []any {
	if dropsAssistantPrefill(model) {
		for len(messages) > 0 && js.AsObject(messages[len(messages)-1]).Get("role") == "assistant" {
			messages = messages[:len(messages)-1]
		}
	}
	return messages
}
