package modelruntime

import (
	"regexp"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// Port of core/protocols/openaiChatCompletions/stream.ts and nonStreamToStream.ts.

// chatReader reads Chat Completions. chunk handles one chunk, failed an error
// thrown while the stream was read.
type chatReader struct {
	chunk  func(s *modelStream, chunk any)
	failed func(s *modelStream, e *ModelError)
	// chunks is what a single document becomes, chatChunks by default.
	chunks func(document any) []any
	// alwaysTimed measures a single document like a stream.
	alwaysTimed bool
	// untimed is for a stream LobeHub does not measure.
	untimed bool
}

func openAIChat(classify func(*js.Object) string) chatReader {
	return chatReader{
		chunk:  func(s *modelStream, chunk any) { s.recordCost(chunk); s.send(s.chatChunk(chunk)...) },
		failed: func(s *modelStream, e *ModelError) { s.fail(e, classify) },
	}
}

func firstChunkError(data *js.Object) Event {
	return Event{Type: "error", ID: "first_chunk_error", Data: js.Obj("body", data, "message", data.Get("message"), "type", data.Get("errorType"))}
}

func (reader chatReader) open(s *modelStream, accept func()) {
	if s.body.status < 200 || s.body.status > 299 {
		panic(s.statusError(s.nested))
	}
	s.measured = !reader.untimed && !s.untimed
	if s.streaming {
		accept()
		s.sdkEvents(observeChatChunk(), func(chunk any) { reader.chunk(s, chunk) }, func(e *ModelError) { reader.failed(s, e) })
		return
	}
	document := s.document()
	observeChatDocument(document)
	split := chatChunks
	if reader.chunks != nil {
		split = reader.chunks
	}
	chunks := split(document)
	accept()
	s.enableStreaming = reader.alwaysTimed
	for _, chunk := range chunks {
		reader.chunk(s, chunk)
	}
}

// sdkEvents is the OpenAI SDK's stream iterator. observe is what the
// diagnostics do with a chunk first, which fails for some malformed ones.
func (s *modelStream) sdkEvents(observe, handle func(any), failed func(*ModelError)) {
	var failure *ModelError
	done := false
	lost := serverEvents(s.body.source, func(event serverEvent) bool {
		if done {
			return true
		}
		if strings.HasPrefix(event.Data, "[DONE]") {
			done = true
			return true
		}
		chunk, err := js.Parse(event.Data)
		if err != nil {
			failure = &ModelError{Name: "SyntaxError", Message: err.Error()}
			return false
		}
		if strings.HasPrefix(event.Name, "thread.") {
			chunk = js.Obj("event", event.Name, "data", chunk)
		} else if reported := maybe(chunk, "error"); js.Truthy(reported) {
			failure = apiError(0, reported, "", js.Undefined)
			return false
		}
		if !s.unobserved {
			if failure = try(func() { observe(chunk) }); failure != nil {
				return false
			}
		}
		handle(chunk)
		return s.stop == nil
	})
	if failure == nil {
		failure = lost
	}
	if failure != nil && s.stop == nil {
		failed(failure)
	}
}

// document is the parsed body of a response that is not a stream.
func (s *modelStream) document() any {
	if s.body.status == 204 {
		return nil
	}
	media, _, _ := strings.Cut(s.body.header.Get("content-type"), ";")
	media = js.Trim(media)
	isJSON := strings.Contains(media, "application/json") || strings.HasSuffix(media, "+json")
	if isJSON && s.body.header.Get("content-length") == "0" {
		return js.Undefined
	}
	text, lost := s.body.text()
	if lost != nil {
		panic(lost)
	}
	if !isJSON {
		return text
	}
	value, err := js.Parse(text)
	if err != nil {
		throw("SyntaxError", err.Error())
	}
	return value
}

// observeChatChunk is recordOpenAIChatCompletionChunk reduced to the chunks it
// trips over. What it throws fails the call.
func observeChatChunk() func(any) {
	named, modeled := false, false
	return func(chunk any) {
		if !named {
			named = !js.Nullish(get(chunk, "id"))
		}
		if !modeled {
			modeled = !js.Nullish(get(chunk, "model"))
		}
		get(chunk, "usage")
		choices, _ := js.AsArray(get(chunk, "choices"))
		for _, choice := range choices {
			delta := get(choice, "delta")
			get(delta, "content")
			for _, call := range listed(get(delta, "tool_calls")) {
				get(call, "id")
			}
		}
	}
}

func observeText(content any) {
	if _, ok := content.(string); !ok {
		get(content, "trim")
		throw("TypeError", "content.trim is not a function")
	}
}

// observeChatDocument is recordOpenAIChatCompletionResponse, likewise.
func observeChatDocument(document any) {
	get(document, "id")
	choices, _ := js.AsArray(get(document, "choices"))
	for _, choice := range choices {
		message := get(choice, "message")
		get(message, "content")
		for _, call := range listed(get(message, "tool_calls")) {
			if get(call, "type") == "function" {
				observeText(get(get(call, "function"), "arguments"))
			}
		}
	}
}

// chatChunks is transformResponseToStream.
func chatChunks(data any) []any {
	field := func(key string) any { return get(data, key) }
	choices := js.Or(field("choices"), []any{})
	first := get(choices, "0")
	message := js.Coalesce(maybe(first, "message"), js.Obj())
	chunk := func(choices []any, extra ...any) any {
		return js.Obj("choices", choices, "created", field("created"), "id", field("id"), "model", field("model"),
			"object", "chat.completion.chunk").With(extra...)
	}
	var out []any
	if text, _ := get(message, "reasoning_content").(string); text != "" {
		out = append(out, chunk([]any{js.Obj(
			"delta", js.Obj("content", nil, "reasoning_content", text, "role", "assistant"),
			"finish_reason", nil,
			"index", js.Coalesce(maybe(first, "index"), 0.0),
			"logprobs", js.Coalesce(maybe(first, "logprobs"), nil),
		)}))
	}
	list := items(choices, "choices", "map")
	out = append(out, chunk(mapped(list, answerChoice)))
	if usage := field("usage"); js.Truthy(usage) {
		out = append(out, chunk([]any{}, "usage", usage))
	}
	return append(out, chunk(mapped(list, finalChoice), "system_fingerprint", field("system_fingerprint")))
}

// answerChoice is a choice of a whole answer as the delta that carries it.
func answerChoice(choice any) any {
	message := get(choice, "message")
	calls := js.Undefined
	if value := get(message, "tool_calls"); !js.Nullish(value) {
		calls = mapped(items(value, "choice.message.tool_calls?", "map"), func(call any) any {
			return js.Obj("function", get(call, "function"), "id", get(call, "id"), "index", js.Undefined, "type", get(call, "type"))
		})
		for i, call := range calls.([]any) {
			call.(*js.Object).Set("index", float64(i))
		}
	}
	delta := js.Obj("content", get(message, "content"))
	if refusal := get(message, "refusal"); js.Truthy(refusal) {
		delta.Set("refusal", refusal)
	}
	return js.Obj("delta", delta.Set("role", get(message, "role")).Set("tool_calls", calls),
		"finish_reason", nil, "index", get(choice, "index"), "logprobs", get(choice, "logprobs"))
}

func finalChoice(choice any) any {
	return js.Obj("delta", js.Obj("content", nil, "role", get(get(choice, "message"), "role")),
		"finish_reason", get(choice, "finish_reason"), "index", get(choice, "index"), "logprobs", get(choice, "logprobs"))
}

var markdownImage = regexp.MustCompile(`!\[[^\]]*\]\(` + jsSpace + `*(data:image/[\d+.A-Za-z-]+;base64,[^\t\n\v\f\r \x{00a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff})]+)` + jsSpace + `*\)`)

// inlineImages takes images written as markdown data URIs out of a text.
func inlineImages(text string) (rest string, urls []string) {
	for _, m := range markdownImage.FindAllStringSubmatch(text, -1) {
		urls = append(urls, m[1])
	}
	return js.Trim(markdownImage.ReplaceAllString(text, "")), urls
}

func validCitations(list []any) *js.Object {
	return js.Obj("citations", filter(list, func(citation any) bool { return js.Truthy(maybe(citation, "url")) }))
}

func citationsOf(value any, title, url func(item any) any) *js.Object {
	return validCitations(mapped(items(value, "citations", "map"), func(item any) any {
		return js.Obj("title", title(item), "url", url(item))
	}))
}

func itself(item any) any { return item }

var minimaxErrors = map[float64]string{
	1004: "InvalidProviderAPIKey", 2049: "InvalidProviderAPIKey", 1008: "InsufficientQuota",
	1002: "QuotaLimitReached", 1041: "QuotaLimitReached", 2045: "QuotaLimitReached", 1039: "ExceededContextWindow",
}

// chatChunk is transformOpenAIStream.
func (s *modelStream) chatChunk(chunk any) (events []Event) {
	s.index++
	get(chunk, "toString")
	has(chunk, "_isFirstChunkError")
	id := get(chunk, "id")
	event := func(kind string, data any) Event { return textEvent(kind, id, data) }

	if base := get(chunk, "base_resp"); js.Truthy(base) {
		if code, ok := isNumber(get(base, "status_code")); ok && code != 0 {
			kind := minimaxErrors[code]
			if kind == "" {
				kind = "ProviderBizError"
			}
			message := js.Or(js.Or(get(base, "status_msg"), get(base, "message")), "MiniMax provider error")
			return []Event{event("error", js.Obj("body", js.AsObject(base).With("provider", "minimax"), "message", message, "type", kind))}
		}
	}

	if thrown := try(func() { events = s.chatEvents(chunk, event) }); thrown != nil {
		return []Event{event("error", chunkError(brokenChunk, thrown, chunk))}
	}
	return events
}

func chunkError(message string, thrown *ModelError, chunk any) *js.Object {
	return js.Obj("body", js.Obj("message", message, "context",
		js.Obj("error", js.Obj("message", thrown.Message, "name", thrown.Name), "chunk", chunk)), "type", "StreamChunkError")
}

func (s *modelStream) usageEvent(event func(string, any) Event, usage any) Event {
	s.completed.UsageMissing = nil
	return event("usage", s.openAIUsage(usage))
}

func (s *modelStream) usageMissing(finish, id any) {
	s.completed.UsageMissing = js.Obj(
		"apiMode", "chat_completions", "chunkIndex", float64(s.index), "finishReason", finish,
		"hasUsageMetadata", false, "includeUsageRequested", s.includeUsage, "model", s.named(s.model), "provider", s.named(s.provider),
		"responseId", id, "source", "openai_chat_completions", "terminalEventType", "chat.completion.chunk",
	)
	if s.unnamed || s.unobserved {
		s.completed.UsageMissing.Set("includeUsageRequested", js.Undefined)
	}
}

func (s *modelStream) chatEvents(chunk any, event func(string, any) Event) []Event {
	usage := get(chunk, "usage")
	choices, _ := js.AsArray(get(chunk, "choices"))
	if len(choices) == 0 {
		if js.Truthy(usage) {
			return []Event{s.usageEvent(event, usage)}
		}
		return []Event{event("data", chunk)}
	}
	item := choices[0]
	if delta := js.AsObject(maybe(item, "delta")); js.Truthy(delta.Get("refusal")) && !js.Truthy(delta.Get("content")) {
		// A refusal has a field of its own. With content beside it, it is the same text.
		item = js.AsObject(item).With("delta", delta.With("content", delta.Get("refusal")))
	}
	if js.Truthy(item) {
		if calls, ok := js.AsArray(maybe(get(item, "delta"), "tool_calls")); ok && len(calls) > 0 {
			if events := s.chatToolCalls(calls, event); events != nil {
				return events
			}
		}
	}
	delta := get(item, "delta")
	if js.Truthy(delta) {
		if list, ok := js.AsArray(get(delta, "images")); ok && len(list) > 0 {
			events := []Event{}
			for _, image := range list {
				url := js.Or(maybe(maybe(image, "image_url"), "url"), js.Or(maybe(maybe(maybe(image, "image_url"), "image_url"), "url"), maybe(image, "url")))
				if text, ok := image.(string); ok && !js.Truthy(url) {
					url = text
				}
				if js.Truthy(url) {
					events = append(events, event("base64_image", url))
				}
			}
			return events
		}
	}
	if finish := get(item, "finish_reason"); js.Truthy(finish) {
		return s.chatFinish(chunk, item, delta, finish, usage, event)
	}
	if s.index == 0 && js.Truthy(delta) {
		if list, ok := js.AsArray(get(delta, "annotations")); ok && len(list) > 0 {
			return []Event{event("grounding", citationsOf(list,
				func(item any) any { return get(item, "title") }, func(item any) any { return get(item, "url") }))}
		}
	}
	if js.Truthy(delta) {
		if events := s.chatDelta(chunk, delta, usage, event); events != nil {
			return events
		}
		if get(delta, "content") == nil {
			return []Event{event("data", delta)}
		}
	}
	if js.Truthy(usage) {
		return []Event{s.usageEvent(event, usage)}
	}
	return []Event{event("data", js.Obj("delta", delta, "id", get(chunk, "id"), "index", get(item, "index")))}
}

func (s *modelStream) rememberTool(index, id any) {
	if s.tools == nil {
		s.tools = map[string]any{}
	}
	s.tools[js.ToString(index)] = id
}

func (s *modelStream) chatToolCalls(calls []any, event func(string, any) Event) []Event {
	valid := false
	for _, call := range calls {
		index := get(call, "index")
		valid = valid || js.ToNumber(index) >= 0 || js.IsUndefined(index)
	}
	if !valid {
		return nil
	}
	for _, call := range calls {
		if get(call, "function") == nil {
			throw("Error", "Invalid tool call: function is null")
		}
	}
	return []Event{event("tool_calls", s.toolDeltas(calls, false))}
}

// toolDeltas fills in what vendors leave out of a tool call delta. An id never
// comes from another index: that would merge two calls of one batch.
func (s *modelStream) toolDeltas(calls []any, qwen bool) []any {
	out := make([]any, len(calls))
	for i, call := range calls {
		index := get(call, "index")
		if js.IsUndefined(index) {
			index = float64(i)
		}
		id, name := get(call, "id"), maybe(get(call, "function"), "name")
		if js.Truthy(id) && (!qwen || js.Truthy(name)) {
			s.rememberTool(index, id)
		}
		if !js.Truthy(id) {
			id = js.Coalesce(js.Or(s.tools[js.ToString(index)], js.Undefined), js.Undefined)
		}
		if !js.Truthy(id) {
			at := any(float64(i))
			if qwen {
				at = index
			}
			id = s.toolID(name, at)
		}
		delta := js.Obj(
			"function", js.Obj("arguments", js.Coalesce(maybe(get(call, "function"), "arguments"), ""), "name", js.Coalesce(name, nil)),
			"id", id, "index", index, "type", js.Or(get(call, "type"), "function"),
		)
		if signature, ok := get(call, "thoughtSignature").(string); ok && !qwen {
			delta.Set("thoughtSignature", scopedState(signature, s.thoughtScope))
		}
		out[i] = delta
	}
	return out
}

func (s *modelStream) chatFinish(chunk, item, delta, finish, usage any, event func(string, any) Event) []Event {
	if BlockedByFilter(item) {
		return []Event{event("error", js.Obj(
			"body", js.Obj("chunk", chunk, "finishReason", finish, "model", s.named(s.model), "provider", s.named(s.provider)),
			"message", "Provider blocked the response due to content policy.",
			"type", "ProviderContentPolicyViolation",
		))}
	}
	var billed []Event
	if js.Truthy(usage) {
		billed = []Event{event("usage", s.openAIUsage(usage))}
	} else {
		s.usageMissing(finish, get(chunk, "id"))
	}
	with := func(events ...Event) []Event {
		if billed != nil {
			s.completed.UsageMissing = nil
		}
		return append(events, billed...)
	}
	if text, _ := maybe(delta, "content").(string); text != "" {
		if get(delta, "role") == "tool" {
			// MiniMax's built-in search answers with its sources first.
			return with(event("text", nil))
		}
		if rest, urls := inlineImages(text); len(urls) > 0 {
			return with(imageEvents(rest, urls, event)...)
		}
		return with(event("text", text))
	}
	if annotations := maybe(delta, "annotations"); js.Truthy(annotations) && longer(annotations, 0) {
		return with(event("grounding", citationsOf(annotations,
			func(item any) any { return maybe(get(item, "url_citation"), "title") },
			func(item any) any { return maybe(get(item, "url_citation"), "url") })))
	}
	if messages := get(item, "messages"); js.Truthy(messages) && longer(messages, 0) {
		list := items(messages, "item.messages", "at")
		url := func(item any) any { return get(item, "url") }
		return with(event("grounding", citationsOf(get(list[len(list)-1], "annotations"), url, url)))
	}
	if billed != nil {
		return with()
	}
	if citations := get(chunk, "citations"); js.Truthy(citations) {
		return []Event{event("grounding", citationsOf(citations, itself, itself))}
	}
	return []Event{event("stop", finish)}
}

func imageEvents(text string, urls []string, event func(string, any) Event) []Event {
	var events []Event
	if text != "" {
		events = append(events, event("text", text))
	}
	for _, url := range urls {
		events = append(events, event("base64_image", url))
	}
	return events
}

// deltaReasoning finds the reasoning under the names vendors give it.
func deltaReasoning(delta any) any {
	for _, key := range []string{"reasoning_content", "reasoning_text", "reasoning"} {
		if has(delta, key) {
			return get(delta, key)
		}
	}
	text := func(item any) any { return get(item, "text") }
	if has(delta, "reasoning_details") {
		switch details := get(delta, "reasoning_details").(type) {
		case []any:
			return joinText(mapped(filter(details, func(item any) bool { return js.Truthy(text(item)) }), text))
		case string:
			return details
		case *js.Object:
			if details.Has("text") {
				return details.Get("text")
			}
		}
		return ""
	}
	if blocks, ok := js.AsArray(get(delta, "content")); ok {
		return joinText(mapped(filter(blocks, func(block any) bool {
			_, ok := js.AsArray(get(block, "thinking"))
			return ok && get(block, "type") == "thinking"
		}), func(block any) any {
			return joinText(mapped(filter(get(block, "thinking").([]any), func(item any) bool {
				return get(item, "type") == "text" && js.Truthy(text(item))
			}), text))
		}))
	}
	return nil
}

// chatCitations finds the sources some vendors repeat on every chunk.
func chatCitations(chunk any) any {
	found := get(chunk, "citations")
	if !js.Truthy(found) {
		found = maybe(get(chunk, "search_info"), "search_results")
	}
	return js.Or(found, js.Or(get(chunk, "search_results"), get(chunk, "web_search")))
}

// chatDelta returns nil when the delta holds neither text nor reasoning.
func (s *modelStream) chatDelta(chunk, delta, usage any, event func(string, any) Event) []Event {
	reasoning, content := deltaReasoning(delta), any(nil)
	if has(delta, "content") {
		content = get(delta, "content")
	}
	text, isText := content.(string)
	thought, isThought := reasoning.(string)
	if isText && isThought {
		if text == "" && thought == "" {
			isText = false
		} else if thought == "" {
			isThought = false
		}
	}
	var events []Event
	if isThought {
		events = append(events, event("reasoning", thought))
		if !isText || text == "" {
			return events
		}
	}
	if !isText {
		return nil
	}
	if text == "" && js.Truthy(usage) {
		return []Event{s.usageEvent(event, usage)}
	}
	if before, after, found := strings.Cut(text, "</think>"); found {
		s.thinkingInContent = false
		none := true
		if before = strings.ReplaceAll(before, "<think>", ""); before != "" {
			events, none = append(events, event("reasoning", before)), false
		}
		if after != "" {
			events, none = append(events, event("text", after)), false
		}
		if none {
			events = append(events, event("text", ""))
		}
		return events
	}
	if strings.Contains(text, "<think>") {
		s.thinkingInContent = true
		text = strings.ReplaceAll(text, "<think>", "")
	}
	kind := "text"
	if s.thinkingInContent {
		kind = "reasoning"
	}
	if !s.returnedCitations {
		if citations := chatCitations(chunk); js.Truthy(citations) {
			s.returnedCitations = true
			return append(events, event("grounding", citationsOf(citations, func(item any) any {
				if _, ok := item.(string); ok {
					return item
				}
				return get(item, "title")
			}, func(item any) any {
				if _, ok := item.(string); ok {
					return item
				}
				return js.Or(get(item, "url"), get(item, "link"))
			})), event(kind, text))
		}
	}
	if kind == "text" {
		if rest, urls := inlineImages(text); len(urls) > 0 {
			return append(events, imageEvents(rest, urls, event)...)
		}
	}
	return append(events, event(kind, text))
}
