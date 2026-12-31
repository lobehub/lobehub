package modelruntime

import (
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// Port of core/streams/google and the response side of @google/genai.

func (s *modelStream) openGoogle(vertex bool, accept func()) {
	if s.body.status < 200 || s.body.status > 299 {
		panic(s.googleStatusError())
	}
	accept()
	s.needsEnd = true
	s.id = "chat_" + s.options.newID()
	s.body.source.serverSent()
	seen, parts := false, answerParts{}
	if failure := s.readGoogle(&parts, func(document any) {
		response := parts.observe(googleResponse(document, vertex))
		observeGoogle(response)
		seen = true
		s.send(s.googleChunk(response)...)
	}); failure != nil && s.stop == nil {
		s.send(Event{Type: "error", ID: s.id, Data: s.googleStreamError(failure, seen)})
	}
}

func googleError(message string, status int) *ModelError {
	return &ModelError{Name: "ApiError", Message: message, status: status}
}

func (s *modelStream) googleStatusError() *ModelError {
	text, lost := s.body.text()
	if lost != nil {
		return lost
	}
	var body any
	if strings.Contains(s.body.header.Get("content-type"), "application/json") {
		var err error
		if body, err = js.Parse(text); err != nil {
			return &ModelError{Name: "SyntaxError", Message: err.Error()}
		}
	} else {
		body = js.Obj("error", js.Obj("message", text, "code", float64(s.body.status), "status", s.body.statusText))
	}
	return googleError(string(js.Stringify(body)), s.body.status)
}

// reportedGoogleError is throwIfStreamErrorChunk.
func reportedGoogleError(text string) *ModelError {
	if !strings.Contains(text, `"error"`) && !strings.Contains(text, `\`) {
		return nil
	}
	document, err := js.Parse(text)
	if err != nil {
		return nil
	}
	reported := js.AsObject(document).Get("error")
	if js.AsObject(reported) == nil {
		return nil
	}
	code, ok := isNumber(get(reported, "code"))
	if !ok || code < 400 || code >= 600 {
		return nil
	}
	return googleError("got status: "+js.ToString(get(reported, "status"))+". "+string(js.Stringify(document)), int(code))
}

// incomplete is how many bytes at the end of b begin a character that the next
// read completes.
func incomplete(b []byte) int {
	for n := 1; n <= min(3, len(b)); n++ {
		if c := b[len(b)-n]; utf8.RuneStart(c) {
			if c >= utf8.RuneSelf && !utf8.FullRune(b[len(b)-n:]) {
				return n
			}
			return 0
		}
	}
	return 0
}

// googleEvents is ApiClient.processStreamResponse. It only knows events whose
// first line is the data. An error can also be a whole read of its own.
type googleEvents struct {
	source *byteSource
	// marked says that the model gateway marks where another part begins.
	marked bool

	held, buffer []byte
	scanned      int
	started      bool
	// next is set where another part begins, refused when the vendor gave none,
	// and over at the end of the body.
	next, refused, over bool
}

// read yields the events up to the next part, the end or an error, after which it
// can go on.
func (g *googleEvents) read(stopped func() bool, yield func(document any)) *ModelError {
	g.next = false
	for {
		for {
			end := afterBlankLine(g.buffer, g.scanned)
			if end < 0 {
				g.scanned = max(0, len(g.buffer)-3)
				break
			}
			event := js.Trim(string(g.buffer[:end]))
			g.buffer, g.scanned = g.buffer[end:], 0
			if g.marked {
				for _, mark := range []string{continued, refused} {
					if before, found := strings.CutSuffix(event, mark); found && (before == "" || strings.ContainsAny(before[len(before)-1:], "\r\n")) {
						g.next, g.refused = true, mark == refused
						return nil
					}
				}
			}
			data, ok := strings.CutPrefix(event, "data:")
			if !ok {
				continue
			}
			data = js.Trim(data)
			if reported := reportedGoogleError(data); reported != nil {
				return reported
			}
			document, err := js.Parse(data)
			if err != nil {
				return &ModelError{Name: "SyntaxError", Message: err.Error()}
			}
			if thrown := try(func() { yield(document) }); thrown != nil {
				if thrown.observed {
					return thrown
				}
				panic(thrown)
			}
			if stopped() {
				return nil
			}
		}

		read, lost := g.source.next()
		if lost != nil {
			g.over = true
			return lost
		}
		if read == nil {
			g.over = true
			if js.Trim(string(g.buffer)) != "" {
				return &ModelError{Name: "Error", Message: "Incomplete JSON segment at the end"}
			}
			return nil
		}
		g.held = append(g.held, read...)
		if !g.started && len(g.held) < 3 && strings.HasPrefix("\xEF\xBB\xBF", string(g.held)) {
			continue
		}
		keep := len(g.held) - incomplete(g.held)
		text := js.DecodeUTF8(g.held[:keep])
		if !g.started {
			text, g.started = strings.TrimPrefix(text, "\uFEFF"), true
		}
		g.held = append(g.held[:0], g.held[keep:]...)
		if reported := reportedGoogleError(text); reported != nil {
			return reported
		}
		g.buffer = append(g.buffer, text...)
	}
}

var googleResponseFields = []string{"candidates", "modelVersion", "promptFeedback", "responseId", "usageMetadata"}

// googleResponse keeps what the SDK does. The Gemini API's candidates lose
// their finish message.
func googleResponse(document any, vertex bool) *js.Object {
	source, out := js.AsObject(document), js.Obj()
	for _, key := range googleResponseFields {
		value := source.Get(key)
		if js.Nullish(value) {
			continue
		}
		if list, ok := js.AsArray(value); ok && key == "candidates" {
			value = mapped(list, func(item any) any { return googleCandidate(item, vertex) })
		}
		out.Set(key, value)
	}
	return out
}

func googleCandidate(item any, vertex bool) any {
	source := js.AsObject(item)
	if !vertex {
		out := js.Obj()
		for _, key := range []string{"content", "finishReason", "groundingMetadata", "safetyRatings", "continuationToken"} {
			if value := source.Get(key); !js.Nullish(value) {
				out.Set(key, value)
			}
		}
		source = out
	} else if source == nil {
		return item
	}
	return source
}

// observeGoogle is recordGoogleGenerateContentResponse reduced to the
// responses it trips over.
func observeGoogle(response *js.Object) {
	thrown := try(func() {
		for _, candidate := range listed(response.Get("candidates")) {
			get(candidate, "finishReason")
			for _, part := range listed(maybe(get(candidate, "content"), "parts")) {
				get(part, "text")
			}
		}
	})
	if thrown != nil {
		thrown.observed = true
		panic(thrown)
	}
}

// googleStreamError is what createEnhancedStream reports when reading failed.
func (s *modelStream) googleStreamError(e *ModelError, seen bool) *js.Object {
	if googleAborted(e) {
		if seen {
			return js.Obj("body", js.Obj("name", "Stream cancelled", "provider", s.provider, "reason", "aborted"),
				"message", "Stream cancelled", "name", "Stream cancelled", "type", "StreamChunkError")
		}
		return js.Obj("body", js.Obj("message", e.Message, "name", "AbortError", "provider", s.provider),
			"message", e.Message, "name", "AbortError", "type", "StreamChunkError")
	}
	if isUpstreamStreamDisconnect(e) {
		message := js.Or(e.Message, "Stream interrupted")
		name := js.Or(e.Name, "TypeError")
		body := js.Obj()
		if e.Cause != nil && e.Cause.Message != "" {
			body.Set("cause", e.Cause.Message)
		}
		body.Set("message", message).Set("name", name).Set("provider", s.provider)
		return js.Obj("body", body, "message", message, "name", name, "type", "ProviderStreamInterrupted")
	}
	parsed, kind := parseGoogleError(e.Message)
	body := js.Obj()
	if list, ok := js.AsArray(parsed); ok {
		for i, item := range list {
			body.Set(strconv.Itoa(i), item)
		}
	} else {
		body = js.AsObject(parsed).Clone()
	}
	message := js.Or(js.Or(maybe(parsed, "message"), e.Message), "Stream parsing error")
	if kind == "ProviderBizError" {
		kind = midStreamErrorType(e, js.AsString(message), s.provider)
	}
	return js.Obj("body", body.Set("provider", s.provider), "message", message, "name", "Stream parsing error", "type", kind)
}

func googleAborted(e *ModelError) bool {
	text := strings.ToLower(e.Message)
	return e.Name == "AbortError" || strings.Contains(text, "abort") || strings.Contains(text, "cancelled") ||
		strings.Contains(text, "error reading from the stream")
}

// googleFailure is LobeGoogleAI's catch.
func (r *reading) googleFailure(e *ModelError) *Failure {
	parsed, kind := parseGoogleError(e.Message)
	if googleAborted(e) {
		parsed, kind = js.Obj("message", "Request was cancelled"), "ProviderBizError"
	}
	return &Failure{Type: kind, Name: e.Name, Message: e.Message, Detail: js.Obj("error", parsed, "errorType", kind, "provider", r.provider)}
}

func unreachableGoogle(err error) *ModelError {
	return &ModelError{Name: "TypeError", Message: "fetch failed", Cause: &ModelError{Name: "Error", Message: err.Error()}}
}

var blankLines = regexp.MustCompile(`\n+`)
var leadingStar = regexp.MustCompile(`^\*` + jsSpace + `*`)

// parseGoogleErrorJSON is parseJsonRecursively. nil stands for no JSON.
func parseGoogleErrorJSON(text string, depth int) any {
	if depth <= 0 {
		return nil
	}
	parsed, err := js.Parse(text)
	if err != nil {
		return nil
	}
	record := js.AsObject(parsed)
	info := js.AsObject(record.Get("error"))
	if message, ok := info.Get("message").(string); ok {
		message = strings.ReplaceAll(leadingStar.ReplaceAllString(message, ""), `\n`, "\n")
		message = js.Trim(blankLines.ReplaceAllString(message, " "))
		info.Set("message", message)
		inner := js.AsObject(parseGoogleErrorJSON(message, depth-1)).Get("error")
		if js.Truthy(inner) && js.Truthy(get(inner, "code")) {
			return js.Obj("error", inner)
		}
	}
	return parsed
}

// parseGoogleError is parseGoogleErrorMessage.
func parseGoogleError(message string) (any, string) {
	plain := func(kind string) (any, string) { return js.Obj("message", message), kind }
	if strings.Contains(message, "location is not supported") {
		return plain("LocationNotSupportError")
	}
	lower := strings.ToLower(message)
	for _, text := range []string{"no image generated", "no image data", "returned text instead of an image"} {
		if strings.Contains(lower, text) {
			return plain("ProviderNoImageGenerated")
		}
	}
	switch classify(message) {
	case "ExceededContextWindow":
		return plain("ExceededContextWindow")
	case "RateLimitExceeded":
		return plain("QuotaLimitReached")
	}

	format := func(reported any, status string) (any, string) {
		code, text := js.Or(get(reported, "code"), nil), js.Or(get(reported, "message"), message)
		out := js.Obj("code", code)
		var details []any
		list, _ := js.AsArray(get(reported, "details"))
		for _, item := range list {
			reason, ok := maybe(item, "reason").(string)
			if !ok || maybe(item, "@type") != "type.googleapis.com/google.rpc.ErrorInfo" {
				continue
			}
			detail := js.Obj("@type", get(item, "@type"))
			if domain, ok := get(item, "domain").(string); ok {
				detail.Set("domain", domain)
			}
			details = append(details, detail.Set("reason", reason))
		}
		if len(details) > 0 {
			out.Set("details", details)
		}
		out.Set("message", text).Set("status", js.Or(get(reported, "status"), status))
		switch code {
		case 400.0:
			said, ok := text.(string)
			if !ok {
				throw("TypeError", "message.includes is not a function")
			}
			if strings.Contains(said, "API key not valid") {
				return out, "InvalidProviderAPIKey"
			}
		case 429.0:
			return out, "QuotaLimitReached"
		}
		return out, "ProviderBizError"
	}

	if _, after, ok := strings.Cut(message, "got status: "); ok {
		if status, rest, ok := strings.Cut(after, "."); ok {
			rest = js.Trim(rest)
			if at := strings.Index(rest, "{"); at >= 0 {
				if reported := js.AsObject(parseGoogleErrorJSON(rest[at:], 5)).Get("error"); js.Truthy(reported) {
					return format(reported, js.Trim(status))
				}
			}
		}
	}
	if reported := js.AsObject(parseGoogleErrorJSON(message, 5)).Get("error"); js.Truthy(reported) {
		return format(reported, "")
	}
	if at := strings.LastIndex(message, "["); at >= 0 {
		if value, err := js.Parse(message[at:]); err == nil {
			if list, _ := js.AsArray(value); len(list) > 0 && maybe(list[0], "reason") == "API_KEY_INVALID" {
				return plain("InvalidProviderAPIKey")
			}
			return value, "ProviderBizError"
		}
	}
	if details := bracketedStatus(message); details != nil {
		return details, "ProviderBizError"
	}
	return plain("ProviderBizError")
}

var leadingNumber = regexp.MustCompile(`^` + jsSpace + `*([+-]?\d+)`)

// bracketedStatus is extractStatusCodeFromError: "[429 Too Many] message".
func bracketedStatus(message string) any {
	for start := 0; ; {
		open := strings.Index(message[start:], "[")
		if open < 0 {
			return nil
		}
		open += start
		end := strings.Index(message[open:], "]")
		if end < 0 {
			return nil
		}
		end += open
		if code, text, ok := strings.Cut(js.Trim(message[open+1:end]), " "); ok {
			if m := leadingNumber.FindStringSubmatch(code); m != nil {
				if status, _ := strconv.Atoi(m[1]); status >= 100 && status < 600 {
					return js.Obj("message", js.Trim(message[end+1:]), "statusCode", float64(status),
						"statusCodeText", "["+strconv.Itoa(status)+" "+js.Trim(text)+"]")
				}
			}
		}
		start = open + 1
	}
}

var googleBlockReasons = map[string]string{
	"BLOCKLIST":                "The content includes blocked terms. Please rephrase and try again.",
	"IMAGE_SAFETY":             "The generated image was blocked for safety reasons. Please try modifying your request.",
	"IMAGE_PROHIBITED_CONTENT": "The generated image was blocked due to prohibited content. Please modify your request and try again.",
	"LANGUAGE":                 "The requested language isn't supported. Please try again in a supported language.",
	"OTHER":                    "The content was blocked for an unknown reason. Please rephrase and try again.",
	"PROHIBITED_CONTENT":       "The content may contain prohibited content. Please adjust it and try again.",
	"RECITATION":               "The content was blocked due to recitation risk. Please use more original wording and try again.",
	"SAFETY":                   "The content was blocked for safety reasons. Please adjust it and try again.",
	"SPII":                     "The content may include sensitive personal information (SPII). Please remove sensitive details and try again.",
}

// googleBlocked is the error for content Google refused to read or write.
func googleBlocked(reason any, context *js.Object) *js.Object {
	message := googleBlockReasons[js.AsString(reason)]
	if message == "" {
		message = "The content was blocked (" + js.ToString(reason) + "). Please adjust it and try again."
	}
	return js.Obj("body", js.Obj("context", context, "message", message, "provider", "google"), "type", "ProviderContentPolicyViolation")
}

// googleChunk is transformGoogleGenerativeAIStream.
func (s *modelStream) googleChunk(chunk *js.Object) []Event {
	event := func(kind string, data any) Event { return Event{Type: kind, ID: s.id, Data: data} }
	candidate := maybe(chunk.Get("candidates"), "0")
	feedback := chunk.Get("promptFeedback")
	s.rateSafety(maybe(candidate, "safetyRatings"), maybe(feedback, "safetyRatings"))
	if reason := maybe(feedback, "blockReason"); js.Truthy(reason) {
		return []Event{event("error", googleBlocked(reason, js.Obj("promptFeedback", feedback)))}
	}

	usage, finish := chunk.Get("usageMetadata"), maybe(candidate, "finishReason")
	if reason, _ := finish.(string); googleBlockReasons[reason] != "" {
		var events []Event
		if js.Truthy(usage) {
			events = append(events, event("usage", s.googleUsage(usage)))
		}
		return append(events, event("error", googleBlocked(reason, js.Obj("finishMessage", get(candidate, "finishMessage"), "finishReason", reason))))
	}
	var ending []Event
	if js.Truthy(finish) && js.Truthy(usage) {
		s.completed.UsageMissing = nil
		ending = []Event{event("stop", finish), event("usage", s.googleUsage(usage))}
	} else if js.Truthy(finish) {
		s.completed.UsageMissing = js.Obj(
			"finishReason", finish, "hasUsageMetadata", false, "model", s.model, "provider", s.provider,
			"source", "google_generative_ai", "terminalEventType", "GenerateContentResponse.candidates.finishReason",
		)
	}

	parts, _ := js.AsArray(maybe(maybe(candidate, "content"), "parts"))
	signature := func(part any) any {
		return scopedState(get(part, "thoughtSignature"), s.thoughtScope)
	}
	var calls []any
	text := ""
	for _, part := range parts {
		if call := get(part, "functionCall"); js.Truthy(call) {
			name, index := maybe(call, "name"), float64(len(calls))
			arguments := js.Undefined
			if data := js.Stringify(maybe(call, "args")); data != nil {
				arguments = string(data)
			}
			calls = append(calls, js.Obj(
				"function", js.Obj("arguments", arguments, "name", name), "id", maybe(call, "id"), "index", index,
				"thoughtSignature", signature(part), "type", "function",
			))
		}
		if said := get(part, "text"); js.Truthy(said) && !js.Truthy(get(part, "thought")) {
			text = js.Concat(text, js.ToString(said))
		}
	}
	if len(calls) > 0 {
		for i, item := range calls {
			call := item.(*js.Object)
			if !js.Truthy(call.Get("id")) {
				call.Set("id", s.toolID(get(call.Get("function"), "name"), float64(i)))
			}
		}
		return append([]Event{event("tool_calls", calls)}, ending...)
	}
	if js.Truthy(candidate) {
		if events := s.googleParts(chunk, candidate, parts, event); events != nil {
			if js.Truthy(finish) && js.Truthy(usage) {
				events = append(events, ending...)
			}
			return events
		}
		grounding := js.Coalesce(get(candidate, "groundingMetadata"), js.Obj())
		if sources := get(grounding, "groundingChunks"); js.Truthy(sources) {
			var events []Event
			if text != "" {
				events = append(events, event("text", text))
			}
			return append(append(events, event("grounding", googleGrounding(grounding, sources))), ending...)
		}
		for _, part := range parts {
			if js.Truthy(get(part, "thought")) {
				continue
			}
			data, mime := maybe(get(part, "inlineData"), "data"), maybe(get(part, "inlineData"), "mimeType")
			if js.Truthy(data) && js.Truthy(mime) {
				events := []Event{event("base64_image", "data:"+js.ToString(mime)+";base64,"+js.ToString(data))}
				if js.Truthy(finish) && !js.Truthy(usage) {
					events = append(events, event("stop", finish))
				}
				return append(events, ending...)
			}
			break
		}
		if js.Truthy(finish) {
			if !js.Truthy(usage) {
				return []Event{event("text", ""), event("stop", finish)}
			}
			if text != "" {
				ending = append([]Event{event("text", text)}, ending...)
			}
			return ending
		}
	}
	return []Event{event("text", text)}
}

// googleVersion is the model that gave the response, which says how to read it. A
// gateway can put another name in its place, and then it is the model that was
// asked. Any other name counts as it is, like in LobeHub.
func (s *modelStream) googleVersion(response *js.Object) string {
	version := js.AsString(response.Get("modelVersion"))
	if slices.Contains(s.options.Aliases, version) && !strings.Contains(version, "gemini") {
		return s.upstream
	}
	return version
}

// googleParts keeps text, thoughts and images of a multimodal answer apart.
// It returns nil when the plain events describe the response.
func (s *modelStream) googleParts(chunk *js.Object, candidate any, parts []any, event func(string, any) Event) []Event {
	version := s.googleVersion(chunk)
	recent := strings.Contains(version, "gemini-2.5") || strings.Contains(version, "gemini-3")
	thought, image, signed := false, false, false
	for _, part := range parts {
		thought = thought || get(part, "thought") == true
		image = image || js.Truthy(get(part, "inlineData"))
		signed = signed || js.Truthy(get(part, "thoughtSignature"))
	}
	single := len(parts) == 1 && image && !thought && js.Truthy(get(candidate, "finishReason")) && !recent
	multimodal := thought || image && len(parts) > 1 || signed ||
		strings.Contains(version, "gemini-3") || strings.Contains(version, "image-preview")
	if !multimodal || single || js.Truthy(maybe(get(candidate, "groundingMetadata"), "groundingChunks")) {
		return nil
	}
	var events []Event
	for _, part := range parts {
		text, inline, thinking := get(part, "text"), get(part, "inlineData"), get(part, "thought")
		kind, data := "content_part", js.Obj("content", text)
		if thinking == true {
			kind = "reasoning_part"
			data.Set("inReasoning", true)
		} else if js.Truthy(thinking) {
			continue
		}
		switch {
		case js.Truthy(text):
			data.Set("partType", "text")
		case js.Truthy(inline):
			data.Set("content", get(inline, "data")).Set("mimeType", get(inline, "mimeType")).Set("partType", "image")
		default:
			continue
		}
		data.Set("thoughtSignature", scopedState(get(part, "thoughtSignature"), s.thoughtScope))
		events = append(events, event(kind, data))
	}
	return events
}

var markup = regexp.MustCompile(`<[^>]*>`)

func googleGrounding(grounding, sources any) *js.Object {
	var web, images []any
	for _, source := range items(sources, "groundingChunks", "filter") {
		if page := get(source, "web"); js.Truthy(page) {
			address, title := get(page, "uri"), get(page, "title")
			if text, ok := title.(string); ok {
				title = markup.ReplaceAllString(text, "")
			}
			if !js.Truthy(title) {
				title = address
				if u, err := url.Parse(js.AsString(address)); err == nil && u.Scheme != "" && u.Host != "" {
					title = strings.Replace(strings.ToLower(u.Hostname()), "www.", "", 1)
				}
			}
			web = append(web, js.Obj("favicon", title, "title", title, "url", address))
		}
		if image := get(source, "image"); js.Truthy(image) {
			images = append(images, js.Obj("domain", get(image, "domain"), "imageUri", get(image, "imageUri"),
				"sourceUri", get(image, "sourceUri"), "title", get(image, "title")))
		}
	}
	out := js.Obj("citations", js.Undefined, "imageResults", js.Undefined, "imageSearchQueries", js.Undefined, "searchQueries", js.Undefined)
	if len(web) > 0 {
		out.Set("citations", web)
	}
	if len(images) > 0 {
		out.Set("imageResults", images)
	}
	if queries := get(grounding, "imageSearchQueries"); js.Truthy(queries) && longer(queries, 0) {
		out.Set("imageSearchQueries", queries)
	}
	if queries := get(grounding, "webSearchQueries"); !js.Nullish(queries) {
		out.Set("searchQueries", filter(items(queries, "webSearchQueries?", "filter"), js.Truthy))
	}
	return out
}

var (
	safetyProbability = map[string]int{"HIGH": 4, "LOW": 2, "MEDIUM": 3, "NEGLIGIBLE": 1}
	safetySeverity    = map[string]int{"HARM_SEVERITY_HIGH": 4, "HARM_SEVERITY_LOW": 2, "HARM_SEVERITY_MEDIUM": 3, "HARM_SEVERITY_NEGLIGIBLE": 1}
)

// rateSafety keeps the highest rating seen for each category.
func (s *modelStream) rateSafety(lists ...any) {
	for _, value := range lists {
		list, _ := js.AsArray(value)
		for _, item := range list {
			rating := safetyRating(item)
			if rating == nil {
				continue
			}
			known := false
			for i, other := range s.completed.SafetyRatings {
				if previous := js.AsObject(other); previous.Get("category") == rating.Get("category") {
					if riskier(rating, previous) {
						s.completed.SafetyRatings[i] = rating
					}
					known = true
				}
			}
			if !known {
				s.completed.SafetyRatings = append(s.completed.SafetyRatings, rating)
			}
		}
	}
}

func safetyRating(item any) *js.Object {
	raw := js.AsObject(item)
	category, _ := raw.Get("category").(string)
	if category == "" {
		return nil
	}
	out := js.Obj()
	if blocked, ok := raw.Get("blocked").(bool); ok {
		out.Set("blocked", blocked)
	}
	out.Set("category", category)
	for _, key := range []string{"probability", "severity"} {
		if text, _ := raw.Get(key).(string); text != "" {
			out.Set(key, text)
		}
		if score, ok := finite(raw.Get(key + "Score")); ok {
			out.Set(key+"Score", score)
		}
	}
	return out
}

func riskier(a, b *js.Object) bool {
	if x, y := js.Truthy(a.Get("blocked")), js.Truthy(b.Get("blocked")); x != y {
		return x
	}
	for _, by := range []struct {
		key   string
		ranks map[string]int
	}{{"probability", safetyProbability}, {"severity", safetySeverity}} {
		x, y := by.ranks[strings.ToUpper(js.AsString(a.Get(by.key)))], by.ranks[strings.ToUpper(js.AsString(b.Get(by.key)))]
		if x != y {
			return x > y
		}
		m, n := js.ToNumber(js.Coalesce(a.Get(by.key+"Score"), -1.0)), js.ToNumber(js.Coalesce(b.Get(by.key+"Score"), -1.0))
		if m != n {
			return m > n
		}
	}
	return false
}
