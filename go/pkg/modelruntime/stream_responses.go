package modelruntime

import "github.com/lobehub/lobehub/go/pkg/js"

// Port of core/protocols/openaiResponses/{stream,nonStreamToStream}.ts.

// responseTool is a tool call of the Responses API while its arguments stream.
type responseTool struct {
	id, name any
	index    float64
}

const brokenChunk = "chat response streaming chunk parse error, please contact your API Provider to fix it."

func (s *modelStream) openResponses(accept func()) {
	if s.body.status < 200 || s.body.status > 299 {
		panic(s.statusError(s.nested))
	}
	failed := func(e *ModelError) { s.fail(e, s.classifyStream) }
	if s.streaming {
		accept()
		s.sdkEvents(func(chunk any) { get(chunk, "type") }, s.responsesChunk, failed)
		return
	}
	document := s.document()
	if has(document, "object") && get(document, "object") == "response" {
		addOutputText(js.AsObject(document))
	}
	if !s.unobserved {
		get(document, "status")
	}
	chunks := responseChunks(document)
	accept()
	s.enableStreaming = false
	for _, chunk := range chunks {
		s.responsesChunk(chunk)
	}
}

// each is a for…of loop over value; name is how the source calls it.
func each(value any, name string) []any {
	if list, ok := js.AsArray(value); ok {
		return list
	}
	throw("TypeError", name+" is not iterable")
	return nil
}

func addOutputText(response *js.Object) {
	var texts []any
	for _, output := range each(response.Get("output"), "rsp.output") {
		if get(output, "type") != "message" {
			continue
		}
		for _, content := range each(get(output, "content"), "output.content") {
			if get(content, "type") == "output_text" {
				texts = append(texts, get(content, "text"))
			}
		}
	}
	response.Set("output_text", joinText(texts))
}

// responseChunks is transformResponseAPIToStream.
func responseChunks(document any) []any {
	var out []any
	list, _ := js.AsArray(get(document, "output"))
	for i, output := range list {
		item := func(kind string) any {
			return js.Obj("item", output, "output_index", float64(i), "sequence_number", float64(i), "type", kind)
		}
		switch get(output, "type") {
		case "message":
			parts, _ := js.AsArray(get(output, "content"))
			for at, part := range parts {
				switch text := get(part, "text"); {
				case get(part, "type") == "output_text" && js.Truthy(text):
					out = append(out, js.Obj("delta", text, "type", "response.output_text.delta"))
				case get(part, "type") == "refusal":
					out = append(out, js.Obj("content_index", float64(at), "item_id", get(output, "id"), "output_index", float64(i),
						"refusal", get(part, "refusal"), "sequence_number", float64(i), "type", "response.refusal.done"))
				}
			}
		case "reasoning":
			if js.Truthy(get(output, "encrypted_content")) {
				out = append(out, item("response.output_item.done"))
			}
		case "custom_tool_call", "function_call":
			out = append(out, item("response.output_item.added"))
		}
	}
	return append(out, js.Obj("response", document, "sequence_number", 999.0, "type", "response.completed"))
}

func (s *modelStream) responsesChunk(chunk any) {
	s.recordCost(chunk)
	get(chunk, "toString")
	has(chunk, "_isFirstChunkError")
	var events []Event
	if thrown := try(func() { events = s.responsesEvents(chunk) }); thrown != nil {
		events = []Event{{Type: "error", ID: s.id, Data: chunkError(brokenChunk, thrown, chunk)}}
	}
	s.send(events...)
}

func (s *modelStream) responsesEvents(chunk any) []Event {
	event := func(kind string, data any) Event { return Event{Type: kind, ID: s.id, Data: data} }
	field := func(key string) any { return get(chunk, key) }
	item := func(kind string, data any) []Event { return []Event{textEvent(kind, field("item_id"), data)} }

	switch kind := field("type"); kind {
	case "response.created":
		s.id = js.ToString(get(field("response"), "id"))
		s.cite()
		return []Event{event("data", get(field("response"), "status"))}

	case "response.output_item.added":
		return s.responseItemAdded(field("item"), field("output_index"), event)

	case "response.custom_tool_call_input.delta", "response.function_call_arguments.delta":
		tool := s.lastTool
		if known, ok := s.responseTools[mapKey(field("output_index"))]; ok {
			tool = &known
		}
		function := js.Obj("arguments", field("delta"))
		call := js.Obj("function", function)
		if tool != nil {
			function.Set("name", tool.name)
			call.Set("id", tool.id).Set("index", tool.index)
		}
		call.Set("type", "function")
		if kind != "response.function_call_arguments.delta" {
			call.Set("type", "custom")
		}
		return []Event{event("tool_calls", []any{call})}

	case "response.output_text.delta":
		return item("text", field("delta"))

	case "response.refusal.delta", "response.refusal.done":
		text := field("delta")
		if kind == "response.refusal.done" {
			text = field("refusal")
		}
		if !js.Truthy(text) {
			return []Event{}
		}
		// The end repeats the whole refusal. It counts only for a part without deltas.
		part := js.ToString(field("item_id")) + ":" + js.ToString(field("content_index"))
		if kind == "response.refusal.done" && s.refused[part] {
			return []Event{}
		}
		if s.refused == nil {
			s.refused = map[string]bool{}
		}
		s.refused[part] = true
		return item("text", text)

	case "response.reasoning_summary_part.added":
		if !s.reasoned {
			s.reasoned = true
			return item("reasoning", "")
		}
		return item("reasoning", "\n")

	case "response.reasoning_summary_text.delta", "response.reasoning_text.delta":
		return item("reasoning", field("delta"))

	case "response.output_text.annotation.added":
		annotation := field("annotation")
		if s.citations != nil {
			s.addCitation(js.Obj("title", get(annotation, "title"), "url", get(annotation, "url")))
		}
		return item("text", nil)

	case "response.output_item.done":
		return s.responseItemDone(field("item"))

	case "response.completed":
		response := field("response")
		if usage := get(response, "usage"); js.Truthy(usage) {
			s.completed.UsageMissing = nil
			return []Event{textEvent("usage", get(response, "id"), s.responsesUsage(usage))}
		}
		s.completed.UsageMissing = js.Obj(
			"apiMode", "responses", "hasUsageMetadata", false, "model", s.model, "provider", s.provider,
			"responseId", get(response, "id"), "source", "openai_responses", "terminalEventType", kind,
			"terminalStatus", get(response, "status"),
		)
		return []Event{event("data", chunk)}

	case "response.failed":
		reported, usage := s.ending(field("response"), "error")
		if js.Nullish(reported) {
			reported = js.Obj("message", "The provider reported the response as failed.")
		}
		return s.billed(usage, event, event("error", reportedError(reported)))

	case "error":
		return []Event{event("error", reportedError(chunk))}

	case "response.incomplete":
		details, usage := s.ending(field("response"), "incomplete_details")
		reason := maybe(details, "reason")
		if reason == "max_output_tokens" {
			reason = "length"
		}
		return s.billed(usage, event, event("stop", js.Coalesce(reason, "incomplete")))
	}
	return []Event{event("data", chunk)}
}

// ending takes a field and the usage out of the response in a final event.
func (s *modelStream) ending(response any, key string) (value, usage any) {
	if js.Nullish(response) {
		throw("TypeError", "Cannot destructure property '"+key+"' of 'chunk.response' as it is "+js.ToString(response)+".")
	}
	return get(response, key), get(response, "usage")
}

// billed puts the usage of a response that ended early before its last event.
func (s *modelStream) billed(usage any, event func(string, any) Event, last Event) []Event {
	if !js.Truthy(usage) {
		return []Event{last}
	}
	return []Event{event("usage", s.responsesUsage(usage)), last}
}

// reportedError is toResponsesError.
func reportedError(body any) *js.Object {
	message := js.Or(js.Or(get(body, "message"), get(body, "code")), "The provider reported an error mid-stream.")
	return js.Obj("body", body, "message", message, "type", "ProviderBizError")
}

// mapKey makes a JSON value a map key. No two lists or objects are the same key.
func mapKey(value any) any {
	if list, ok := value.([]any); ok {
		return &list
	}
	return value
}

func (s *modelStream) responseItemAdded(item, at any, event func(string, any) Event) []Event {
	kind := get(item, "type")
	if kind != "custom_tool_call" && kind != "function_call" {
		return []Event{event("data", item)}
	}
	tool := s.startTool(at, get(item, "call_id"), get(item, "name"))
	input, called := "arguments", "function"
	if kind == "custom_tool_call" {
		input, called = "input", "custom"
	}
	given := get(item, input)
	if js.Nullish(given) {
		// Volcengine leaves the field out here and sends only the deltas.
		given = ""
	}
	call := js.Obj("function", js.Obj("arguments", given, "name", tool.name))
	if namespace := get(item, "namespace"); js.Truthy(namespace) {
		call.Set("namespace", namespace)
	}
	return []Event{event("tool_calls", []any{call.Set("id", tool.id).Set("index", tool.index).Set("type", called)})}
}

func (s *modelStream) responseItemDone(item any) []Event {
	event := func(kind string, data any) Event { return textEvent(kind, get(item, "id"), data) }
	if get(item, "type") != "reasoning" {
		if len(s.citations) > 0 {
			return []Event{event("grounding", s.cited())}
		}
		return []Event{event("text", nil)}
	}
	encrypted := scopedState(get(item, "encrypted_content"), s.reasoningScope)
	summarized := false
	if summary := get(item, "summary"); !js.Nullish(summary) {
		for _, part := range items(summary, "chunk.item.summary?", "some") {
			if js.Nullish(part) {
				throw("TypeError", "Cannot destructure property 'text' of 'object "+js.ToString(part)+"' as it is "+js.ToString(part)+".")
			}
			if js.Truthy(get(part, "text")) {
				summarized = true
				break
			}
		}
	}
	if js.IsUndefined(encrypted) {
		// Reasoning that cannot be tied to its account is not stored.
		if !summarized {
			return []Event{event("text", nil)}
		}
		return []Event{event("reasoning_response_item", js.AsObject(item).With("encrypted_content", js.Undefined))}
	}
	return []Event{
		event("reasoning_response_item", js.AsObject(item).With("encrypted_content", encrypted)),
		event("reasoning_signature", encrypted),
	}
}

// startTool maps a provider's block or output index to a zero-based tool call.
func (s *modelStream) startTool(at, id, name any) responseTool {
	tool := responseTool{id: id, name: name}
	if s.lastTool != nil {
		tool.index = s.lastTool.index + 1
	}
	s.lastTool = &tool
	if s.responseTools == nil {
		s.responseTools = map[any]responseTool{}
	}
	s.responseTools[mapKey(at)] = tool
	return tool
}

// cite starts an empty list of citations. LobeHub passes the list by
// reference, so what is added after it was sent still shows in the result.
func (s *modelStream) cite() { s.citations, s.grounded = []any{}, false }

func (s *modelStream) addCitation(citation any) {
	s.citations = append(s.citations, citation)
	if s.grounded {
		s.completed.Grounding = s.cited()
	}
}

func (s *modelStream) cited() *js.Object {
	s.grounded = true
	return js.Obj("citations", append([]any(nil), s.citations...))
}
