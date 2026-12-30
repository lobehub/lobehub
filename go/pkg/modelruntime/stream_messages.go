package modelruntime

import "github.com/lobehub/lobehub/go/pkg/js"

// Port of core/protocols/anthropicMessages/{stream,nonStreamToStream}.ts and
// the error side of core/anthropicCompatible.

func (s *modelStream) openMessages(accept func()) {
	if s.body.status < 200 || s.body.status > 299 {
		thrown := s.statusError(func(document any) any { return document })
		thrown.requestID = nil
		if id := s.body.header.Get("request-id"); id != "" {
			thrown.requestID = id
		}
		panic(thrown.anthropic())
	}
	s.needsEnd = true
	if s.streaming {
		accept()
		s.messageEvents()
		return
	}
	chunks := messageChunks(s.document())
	accept()
	s.enableStreaming = false
	for _, chunk := range chunks {
		s.messagesChunk(chunk)
	}
}

// messageEvents is the Anthropic SDK's stream iterator, which only knows
// events by name.
func (s *modelStream) messageEvents() {
	var failure *ModelError
	lost := serverEvents(s.body.source, func(event serverEvent) bool {
		switch event.Name {
		case "completion", "message_start", "message_delta", "message_stop",
			"content_block_start", "content_block_delta", "content_block_stop":
			chunk, err := js.Parse(event.Data)
			if err != nil {
				failure = &ModelError{Name: "SyntaxError", Message: err.Error()}
				return false
			}
			s.messagesChunk(chunk)
		case "error":
			body, err := js.Parse(event.Data)
			if err != nil || js.Nullish(body) {
				body = event.Data
			}
			failure = apiError(0, body, "", js.Undefined).anthropic()
			return false
		}
		return s.stop == nil
	})
	if failure == nil {
		failure = lost
	}
	if failure != nil && s.stop == nil {
		s.fail(failure, nil)
	}
}

// messageChunks is transformMessageToStream.
func messageChunks(message any) []any {
	blocks := get(message, "content")
	out := []any{js.Obj("message", message, "type", "message_start")}
	add := func(kind, key string, value any, index int) {
		out = append(out, js.Obj(key, value, "index", float64(index), "type", kind))
	}
	if !js.Nullish(blocks) {
		for i, block := range items(blocks, "message.content?", "forEach") {
			switch get(block, "type") {
			case "tool_use", "server_tool_use":
				add("content_block_start", "content_block", block, i)
				input := js.Coalesce(get(block, "input"), js.Obj())
				add("content_block_delta", "delta", js.Obj("partial_json", string(js.Stringify(input)), "type", "input_json_delta"), i)
			case "thinking", "redacted_thinking":
				add("content_block_start", "content_block", block, i)
			case "text":
				add("content_block_delta", "delta", js.Obj("text", get(block, "text"), "type", "text_delta"), i)
			}
		}
	}
	usage := js.Obj()
	for _, key := range []string{"cache_creation_input_tokens", "cache_read_input_tokens", "input_tokens", "output_tokens", "server_tool_use"} {
		value := js.Coalesce(maybe(get(message, "usage"), key), nil)
		if key == "output_tokens" {
			value = js.Coalesce(value, 0.0)
		}
		usage.Set(key, value)
	}
	delta := js.Obj("stop_reason", get(message, "stop_reason"), "stop_sequence", js.Coalesce(get(message, "stop_sequence"), nil))
	return append(out, js.Obj("delta", delta, "type", "message_delta", "usage", usage), js.Obj("type", "message_stop"))
}

func (s *modelStream) messagesChunk(chunk any) {
	get(chunk, "toString")
	s.recordCost(chunk)
	s.send(s.messagesEvents(chunk)...)
}

// messagesEvents is transformAnthropicStream. What it throws ends the stream.
func (s *modelStream) messagesEvents(chunk any) []Event {
	has(chunk, "_isFirstChunkError")
	event := func(kind string, data any) Event { return Event{Type: kind, ID: s.id, Data: data} }
	field := func(key string) any { return get(chunk, key) }
	kind := field("type")
	if kind == "error" {
		reported := js.Coalesce(field("error"), js.Obj())
		message := js.Or(js.Or(get(reported, "message"), get(reported, "type")), "The provider reported an error mid-stream.")
		return []Event{event("error", js.Obj("body", chunk, "message", message, "type", "ProviderBizError"))}
	}
	if _, choices := js.AsArray(field("choices")); choices || field("object") == "chat.completion.chunk" {
		return []Event{event("error", js.Obj("body", chunk, "message",
			"The provider answered an Anthropic-format request with OpenAI chat-completions chunks. Check that this provider is configured with the API format its endpoint actually serves.",
			"type", "UpstreamMalformedResponse"))}
	}
	missing := func(pairs ...any) {
		s.completed.UsageMissing = js.Obj(
			"apiMode", "messages", "hasUsageMetadata", false, "model", s.model, "provider", s.provider,
			"source", "anthropic_messages", "terminalEventType", kind,
		).With(pairs...)
	}

	switch kind {
	case "message_start":
		message := field("message")
		s.id = js.ToString(get(message, "id"))
		s.cite()
		s.usage = anthropicStartUsage(js.AsObject(get(message, "usage")))
		return []Event{event("data", message)}

	case "content_block_start":
		if events := s.messagesBlock(field("content_block"), event); events != nil {
			return events
		}

	case "content_block_delta":
		if events := s.messagesDelta(field("delta"), event); events != nil {
			return events
		}

	case "message_delta":
		usage := s.anthropicDeltaUsage(s.usage, js.AsObject(field("usage")))
		if usage != nil {
			s.usage = usage
		}
		reason := get(field("delta"), "stop_reason")
		if usage != nil && js.ToNumber(js.Coalesce(usage.Get("totalTokens"), 0.0)) > 0 {
			s.completed.UsageMissing = nil
			return []Event{event("stop", reason), event("usage", usage)}
		}
		missing("finishReason", reason, "hasUsageMetadata", js.Truthy(field("usage")))
		return []Event{event("stop", reason)}

	case "message_stop":
		if s.usage == nil && s.completed.UsageMissing == nil {
			missing()
		}
		var events []Event
		if len(s.citations) > 0 {
			events = append(events, event("grounding", s.cited()))
		}
		return append(events, event("stop", "message_stop"))
	}
	return []Event{event("data", chunk)}
}

// withdrawn counts the thinking blocks of a Claude reply. It is stored with one
// text and one signature, and Claude wants each block back as it was: from the
// second one on the signature is taken back, and the reply is replayed without.
func (s *modelStream) withdrawn(event func(string, any) Event) []Event {
	if parseClaudeModel(withoutClaudePrefix(s.model)) == nil {
		return nil
	}
	if s.thinkingBlocks++; s.thinkingBlocks < 2 {
		return nil
	}
	return []Event{event("reasoning_signature", "")}
}

func (s *modelStream) messagesBlock(block any, event func(string, any) Event) []Event {
	switch get(block, "type") {
	case "redacted_thinking":
		return append([]Event{event("flagged_reasoning_signature", get(block, "data"))}, s.withdrawn(event)...)
	case "text":
		return []Event{event("data", get(block, "text"))}
	case "server_tool_use", "tool_use":
		tool := responseTool{id: get(block, "id"), name: get(block, "name"), index: s.nextTool()}
		s.lastTool = &tool
		return []Event{event("tool_calls", []any{js.Obj(
			"function", js.Obj("arguments", "", "name", tool.name), "id", tool.id, "index", tool.index, "type", "function",
		)})}
	case "thinking":
		text, signature := get(block, "thinking"), get(block, "signature")
		if withdrawn := s.withdrawn(event); withdrawn != nil {
			return append([]Event{event("reasoning", js.Coalesce(text, ""))}, withdrawn...)
		}
		if js.Truthy(signature) {
			return []Event{event("reasoning", text), event("reasoning_signature", signature)}
		}
		if _, ok := text.(string); ok {
			return []Event{event("reasoning", text)}
		}
		return []Event{event("data", block)}
	}
	return nil
}

func (s *modelStream) messagesDelta(delta any, event func(string, any) Event) []Event {
	switch get(delta, "type") {
	case "text_delta":
		return []Event{event("text", get(delta, "text"))}
	case "input_json_delta":
		index := 0.0
		if s.lastTool != nil {
			index = s.lastTool.index
		}
		return []Event{event("tool_calls", []any{js.Obj(
			"function", js.Obj("arguments", get(delta, "partial_json")), "index", index, "type", "function",
		)})}
	case "signature_delta":
		if s.thinkingBlocks > 1 {
			return []Event{event("reasoning_signature", "")}
		}
		return []Event{event("reasoning_signature", get(delta, "signature"))}
	case "thinking_delta":
		return []Event{event("reasoning", get(delta, "thinking"))}
	case "citations_delta":
		citation := get(delta, "citation")
		if s.citations != nil {
			s.addCitation(js.Obj("title", get(citation, "title"), "url", get(citation, "url")))
		}
		return []Event{event("text", nil)}
	}
	return nil
}

// anthropic marks an error of the Anthropic SDK, which keeps only the body.
func (e *ModelError) anthropic() *ModelError {
	e.bodyOnly, e.code = true, js.Undefined
	return e
}

func unreachableMessages(err error) *ModelError { return unreachable(err).anthropic() }

// messagesFailure is handleDefaultAnthropicError.
func (r *reading) messagesFailure(e *ModelError) *Failure {
	fail := func(kind string, body, message any) *Failure {
		detail := js.Obj("endpoint", r.endpoint, "error", body, "errorType", kind)
		if !js.IsUndefined(message) {
			detail.Set("message", message)
		}
		return &Failure{Type: kind, Name: e.Name, Message: e.Message, Detail: detail.Set("provider", r.provider)}
	}
	switch e.status {
	case 401:
		return fail(r.invalidKey(), e.object(), js.Undefined)
	case 403:
		return fail("LocationNotSupportError", e.object(), js.Undefined)
	case 413:
		return fail("RequestBodyTooLarge", e.object(), js.Undefined)
	}
	result := any(js.Obj("headers", js.Undefined, "status", js.Undefined))
	if js.Truthy(e.body) {
		if result = e.body; has(result, "error") {
			result = get(result, "error")
		}
	} else if e.status != 0 {
		result = js.Obj("headers", js.Obj(), "status", float64(e.status))
	}
	message := any(e.Message)
	if e.Message == "" {
		message = maybe(result, "message")
	}
	said := js.Or(get(result, "message"), maybe(get(result, "error"), "message"))
	kind := classify(messageText(said))
	switch kind {
	case "AccountDeactivated", "InsufficientQuota", "ExceededContextWindow":
	case "RateLimitExceeded":
		kind = "QuotaLimitReached"
	default:
		kind = r.bizError()
	}
	return fail(kind, result, message)
}

// messageText is the message the error patterns look through, which trips over
// one that is not text.
func messageText(said any) string {
	if !js.Truthy(said) {
		return ""
	}
	text, ok := said.(string)
	if !ok {
		if _, list := js.AsArray(said); list {
			throw("TypeError", "input.message.toLowerCase is not a function")
		}
		throw("TypeError", "input.message.includes is not a function")
	}
	return text
}

// requestedCacheTTL is resolveCacheTTL. byDefault is for Anthropic's own
// cache, which keeps a block without a lifetime for five minutes.
func requestedCacheTTL(payload, body *js.Object, byDefault bool) string {
	cached := false
	var blocks []any
	system, _ := js.AsArray(body.Get("system"))
	blocks = append(blocks, system...)
	messages, _ := js.AsArray(body.Get("messages"))
	for _, message := range messages {
		content, _ := js.AsArray(js.AsObject(message).Get("content"))
		blocks = append(blocks, content...)
	}
	tools, _ := js.AsArray(body.Get("tools"))
	blocks = append(blocks, tools...)
	for _, block := range blocks {
		control := js.AsObject(js.AsObject(block).Get("cache_control"))
		if control == nil {
			continue
		}
		cached = true
		if ttl := control.Get("ttl"); js.Truthy(ttl) {
			return js.ToString(ttl)
		}
	}
	if byDefault && cached || !byDefault && js.Truthy(payload.Get("enabledContextCaching")) {
		return defaultCacheTTL
	}
	return ""
}
