package provider

import (
	"regexp"
	"strings"

	"github.com/lobehub/lobehub/go/agent/js"
)

// Port of createStreamCallbackDispatcher, parseToolCalls and the parts of
// ServerCallLlmAttempt that decide what a response amounts to.

// Part is a piece of a multimodal answer: text, or an image as a data URI.
type Part struct{ Text, Image string }

// Completion is what a response has added up to so far.
type Completion struct {
	// Content and Thinking are the visible answer and reasoning.
	Content, Thinking string
	// ContentParts and ReasoningParts keep the order of text and images. They
	// are empty for a plain text answer.
	ContentParts, ReasoningParts []Part
	// ToolCalls are the merged calls: {id, type, function, thoughtSignature}.
	ToolCalls []*js.Object
	// Usage includes cost when the model has a price.
	Usage        *js.Object
	Speed        *js.Object
	Grounding    *js.Object
	FinishReason string
	// Reasoning is stored for replay: {content, responseItems, signature}.
	Reasoning *js.Object
	// CacheSeconds is how long the vendor keeps the prompt cached, 0 if unknown.
	CacheSeconds float64
	// AnswerFromThinking marks an answer the model only gave as reasoning.
	AnswerFromThinking bool
	// CacheTTL is the lifetime the request asked for, "" when it did not.
	CacheTTL string
	// ReportedCost is what an aggregator says it charged, Undefined otherwise.
	ReportedCost any
	// SafetyRatings are the highest ratings of the response. Never shown to users.
	SafetyRatings []any
	// UsageMissing explains a response without usage.
	UsageMissing *js.Object

	text, thinking string
	signature      any
	responseItems  []any
	streamError    any
	finished       bool
	// called is set by any tool_calls event, an empty one too.
	called bool
}

// add is what one event does to the completion.
func (c *Completion) add(event Event) {
	data := event.Data
	if !js.Truthy(data) {
		return
	}
	switch event.Type {
	case "text":
		text := js.ToString(data)
		c.text, c.Content = js.Concat(c.text, text), js.Concat(c.Content, text)
	case "reasoning":
		text := js.ToString(data)
		c.thinking, c.Thinking = js.Concat(c.thinking, text), js.Concat(c.Thinking, text)
	case "reasoning_signature":
		if text, ok := data.(string); ok {
			c.signature = text
		}
	case "reasoning_response_item":
		c.responseItems = append(c.responseItems, data)
	case "base64_image":
		image, ok := data.(string)
		if !ok {
			image = js.ToString(get(get(data, "image"), "data"))
		}
		c.ContentParts = append(c.ContentParts, Part{Image: image})
	case "content_part":
		c.Content, c.ContentParts = addPart(c.Content, c.ContentParts, data)
	case "reasoning_part":
		c.Thinking, c.ReasoningParts = addPart(c.Thinking, c.ReasoningParts, data)
	case "usage":
		c.Usage = js.AsObject(data)
	case "speed":
		c.Speed = js.AsObject(data)
	case "grounding":
		c.Grounding = js.AsObject(data)
	case "tool_calls":
		c.called = true
		c.ToolCalls = mergeToolCalls(c.ToolCalls, items(data, "value", "forEach"))
	case "stop":
		if text, ok := data.(string); ok && c.FinishReason == "" {
			c.FinishReason = text
		}
	case "error":
		c.streamError = data
	}
}

func addPart(text string, parts []Part, data any) (string, []Part) {
	content := js.ToString(get(data, "content"))
	if get(data, "partType") == "image" {
		mime := js.ToString(js.Or(get(data, "mimeType"), "image/png"))
		return text, append(parts, Part{Image: "data:" + mime + ";base64," + content})
	}
	if last := len(parts) - 1; last >= 0 && parts[last].Image == "" {
		parts[last].Text = js.Concat(parts[last].Text, content)
	} else {
		parts = append(parts, Part{Text: content})
	}
	return js.Concat(text, content), parts
}

func newToolCall(item any) *js.Object {
	call := js.AsObject(item)
	if function := js.AsObject(call.Get("function")); function != nil && js.Nullish(function.Get("name")) {
		call = call.With("function", function.With("name", ""))
	}
	return checkToolCall(call)
}

// checkToolCall is MessageToolCallSchema.parse: it keeps the known fields and
// refuses a value of the wrong type with zod's message.
func checkToolCall(call *js.Object) *js.Object {
	var issues []any
	check := func(value any, want string, at ...any) {
		got := jsonType(value)
		if got != want {
			issues = append(issues, js.Obj("expected", want, "code", "invalid_type", "path", at,
				"message", "Invalid input: expected "+want+", received "+got))
		}
	}
	function := js.AsObject(call.Get("function"))
	if function == nil {
		check(call.Get("function"), "object", "function")
	} else {
		check(function.Get("arguments"), "string", "function", "arguments")
		check(function.Get("name"), "string", "function", "name")
	}
	check(call.Get("id"), "string", "id")
	for _, key := range []string{"namespace", "thoughtSignature"} {
		if value := call.Get(key); !js.IsUndefined(value) {
			check(value, "string", key)
		}
	}
	check(call.Get("type"), "string", "type")
	if len(issues) > 0 {
		throw("ZodError", js.Indented(issues))
	}
	out := js.Obj("function", js.Obj("arguments", function.Get("arguments"), "name", function.Get("name")), "id", call.Get("id"))
	for _, key := range []string{"namespace", "thoughtSignature"} {
		if value := call.Get(key); !js.IsUndefined(value) {
			out.Set(key, value)
		}
	}
	return out.Set("type", call.Get("type"))
}

func jsonType(value any) string {
	switch v := value.(type) {
	case nil:
		return "null"
	case bool:
		return "boolean"
	case string:
		return "string"
	case float64:
		if isNaN(v) {
			return "NaN"
		}
		return "number"
	case []any:
		return "array"
	case *js.Object:
		return "object"
	}
	return "undefined"
}

// MergeToolCalls adds the data of a tool_calls event to the calls so far.
func MergeToolCalls(calls []*js.Object, data any) []*js.Object {
	return mergeToolCalls(calls, items(data, "value", "forEach"))
}

// mergeToolCalls is parseToolCalls.
func mergeToolCalls(calls []*js.Object, chunk []any) []*js.Object {
	if len(calls) == 0 {
		for _, item := range chunk {
			calls = append(calls, newToolCall(item))
		}
		return calls
	}
	calls = append([]*js.Object(nil), calls...)
	merge := func(at int, item *js.Object) {
		function, delta := js.AsObject(calls[at].Get("function")), js.AsObject(item.Get("function"))
		if text := delta.Get("arguments"); js.Truthy(text) {
			function = function.With("arguments", js.Add(function.Get("arguments"), text))
		}
		if name := delta.Get("name"); js.Truthy(name) && !js.Truthy(function.Get("name")) {
			function = function.With("name", name)
		}
		calls[at] = calls[at].With("function", function)
	}
	for _, value := range chunk {
		item := js.AsObject(value)
		id := item.Get("id")
		same := -1
		if js.Truthy(id) {
			for i, call := range calls {
				if call.Get("id") == id {
					same = i
					break
				}
			}
		}
		index := js.ToNumber(item.Get("index"))
		inside := index >= 0 && index < float64(len(calls)) && index == float64(int(index))
		switch {
		case same >= 0:
			merge(same, item)
		case !inside:
			at := len(calls)
			if isNaN(index) {
				at = 0
			} else if index < 0 {
				at = max(0, len(calls)+int(index))
			} else if index < float64(len(calls)) {
				at = int(index)
			}
			next := newToolCall(item)
			calls = append(calls[:at:at], append([]*js.Object{next}, calls[at:]...)...)
		case js.Truthy(id) && calls[int(index)].Get("id") != id:
			calls = append(calls, newToolCall(item))
		default:
			merge(int(index), item)
		}
	}
	return calls
}

// close is the dispatcher's finish: it settles what is stored for replay.
func (c *Completion) close(r *reading) {
	var summaries []string
	for _, item := range c.responseItems {
		summary, _ := js.AsArray(path(item, "summary"))
		for _, part := range summary {
			if text := get(part, "text"); js.Truthy(text) {
				summaries = append(summaries, js.ToString(text))
			}
		}
	}
	thinking := c.thinking
	if thinking == "" {
		thinking = strings.Join(summaries, "\n")
	}
	c.thinking = thinking
	if thinking != "" || js.Truthy(c.signature) || len(c.responseItems) > 0 {
		c.Reasoning = js.Obj("content", js.Undefined)
		if thinking != "" {
			c.Reasoning.Set("content", thinking)
		}
		if len(c.responseItems) > 0 {
			c.Reasoning.Set("responseItems", c.responseItems)
		}
		if c.signature != nil {
			c.Reasoning.Set("signature", c.signature)
		}
	}
	if c.Usage != nil {
		c.UsageMissing = nil
	}
	c.CacheTTL = r.cacheTTL
	c.CacheSeconds = cacheTTLSeconds(r.cacheTTL)
	if c.CacheSeconds == 0 && js.Truthy(c.Usage.Get("inputCachedTokens")) {
		c.CacheSeconds = implicitCacheSeconds(r.model)
	}
	c.finished = true
}

// Record is the completion as LobeHub's onCompletion callback receives it.
func (c *Completion) Record() *js.Object {
	out := js.Obj("error", js.Undefined, "finishReason", js.Undefined, "grounding", js.Undefined, "speed", js.Undefined, "text", c.text)
	set := func(key string, value any, present bool) {
		if present {
			out.Set(key, value)
		}
	}
	set("error", c.streamError, c.streamError != nil)
	set("finishReason", c.FinishReason, c.FinishReason != "")
	set("grounding", c.Grounding, c.Grounding != nil)
	set("speed", c.Speed, c.Speed != nil)
	set("thinking", c.thinking, c.thinking != "")
	set("toolsCalling", objects(c.ToolCalls), c.called)
	set("usage", c.Usage, c.Usage != nil)
	set("reasoning", c.Reasoning, c.Reasoning != nil)
	set("usageMissingDiagnostics", c.UsageMissing, c.UsageMissing != nil)
	set("providerReportedCost", c.ReportedCost, !js.IsUndefined(c.ReportedCost))
	set("pricingOptions", js.Obj("lookupParams", js.Obj("ttl", c.CacheTTL)), c.CacheTTL != "")
	set("safetyRatings", c.SafetyRatings, len(c.SafetyRatings) > 0)
	return out
}

func objects(list []*js.Object) []any {
	out := make([]any, len(list))
	for i, item := range list {
		out[i] = item
	}
	return out
}

func images(parts []Part) int {
	n := 0
	for _, part := range parts {
		if part.Image != "" {
			n++
		}
	}
	return n
}

var refusals = regexp.MustCompile(`^(?:blocklist|content_filter|prohibited_content|refusal|safety|sensitive|spii)$`)

// settle decides whether a response that ended counts as an answer.
func (c *Completion) settle(r *reading, options ReadOptions) *Failure {
	if js.Truthy(c.streamError) {
		return streamExecutionError(c.streamError)
	}
	refused := refusals.MatchString(strings.ToLower(c.FinishReason))
	blank := js.Trim(c.Content) == "" && (refused || js.Trim(c.Thinking) == "") &&
		len(c.ToolCalls) == 0 && images(c.ContentParts) == 0
	if blank && c.Grounding != nil {
		// Citations without text are an answer when the vendor counted output.
		if tokens, ok := isNumber(c.Usage.Get("totalOutputTokens")); ok && tokens > 1 {
			blank = false
		}
	}
	// Thinking that used up the limit is not an answer, shown or not.
	limit := strings.ToLower(c.FinishReason)
	limited := (limit == "length" || limit == "max_tokens") && js.Trim(c.Content) == "" &&
		len(c.ToolCalls) == 0 && images(c.ContentParts) == 0
	if blank || limited {
		reason := js.Undefined
		if c.FinishReason != "" {
			reason = c.FinishReason
		}
		diagnostics := js.Obj(
			"attempt", float64(options.Attempt),
			"contentLength", float64(js.Units(c.Content)),
			"cost", c.Usage.Get("cost"),
			"finishReason", reason,
			"imageCount", 0.0,
			"maxAttempts", float64(options.MaxAttempts),
			"model", r.model,
			"outputTokens", c.Usage.Get("totalOutputTokens"),
			"provider", options.Provider,
			"reasoningLength", float64(js.Units(c.Thinking)),
			"toolCallCount", 0.0,
		)
		failure := &Failure{Type: "ModelEmptyCompletion", Name: "ModelEmptyError", Message: "The model provider returned an empty completion."}
		if refused {
			failure = &Failure{Type: "ModelRefusal", Name: "ModelRefusalError", Message: "The model declined to answer this request."}
		} else if limited {
			failure = &Failure{Type: "ModelOutputLimitReached", Name: "ModelOutputLimitError", Message: "The model used up its output limit before writing an answer."}
		}
		failure.Detail = js.Obj("errorType", failure.Type, "name", failure.Name, "diagnostics", diagnostics)
		return failure
	}
	if (c.FinishReason == "end_turn" || c.FinishReason == "stop") && len(c.ToolCalls) == 0 &&
		js.Trim(c.Content) == "" && js.Trim(c.Thinking) != "" && images(c.ReasoningParts) == 0 {
		c.Content, c.Thinking, c.AnswerFromThinking = c.Thinking, "", true
	}
	return nil
}

// streamExecutionError is createStreamExecutionError: an error event as the
// error LobeHub throws.
func streamExecutionError(data any) *Failure {
	record := js.AsObject(data)
	body, nested := js.AsObject(record.Get("body")), js.AsObject(record.Get("error"))
	var message any
	for _, source := range []*js.Object{record, body, nested} {
		if text, ok := source.Get("message").(string); ok {
			message = text
			break
		}
	}
	if message == nil {
		if text, ok := data.(string); ok {
			message = text
		} else {
			message = string(js.Stringify(data))
		}
	}
	failure := &Failure{Name: "Error", Message: "LLM stream error: " + js.ToString(js.Or(message, "LLM stream failed"))}
	if record == nil {
		return failure
	}
	failure.Detail = record.Without("message")
	if name, ok := record.Get("name").(string); ok {
		failure.Name = name
	}
	kind, ok := record.Get("errorType").(string)
	if !ok {
		kind = js.AsString(record.Get("type"))
	}
	if !errorCodes().codes[kind] {
		return failure
	}
	failure.Type = kind
	failure.Detail.Set("errorType", kind)
	if body == nil && nested != nil {
		body = js.Obj("error", nested)
		if provider := record.Get("provider"); !js.IsUndefined(provider) {
			body.Set("provider", provider)
		}
	}
	if body != nil {
		failure.Detail.Set("_responseBody", body)
	}
	return failure
}
