package modelruntime

import (
	"cmp"
	"encoding/base64"
	"errors"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// Port of core/openaiCompatible and core/protocols/openaiChatCompletions, the
// request side.

// openAIRuntime is one runtime built by createOpenAICompatibleRuntime.
type openAIRuntime struct {
	baseURL string
	// fixedBase ignores the channel's address, which baseURL was derived from.
	fixedBase bool
	// window names the vendor whose model cards bound the prompt before it is sent.
	window string
	// payload is chatCompletion.handlePayload. The result asks for the Responses
	// API by setting apiMode.
	payload func(*conversion, *js.Object) (*js.Object, error)
	// anchorTools decides tool placement when the channel does not.
	anchorTools        func(c *conversion, base string) bool
	useResponses       bool
	useResponsesModels []string
	forceImageBase64   bool
	supportsAudio      bool
	// cacheKeyPrefix adds a prompt_cache_key for models beyond OpenAI's own.
	cacheKeyPrefix string
	// responses is responses.handlePayload.
	responses func(*conversion, *js.Object) *js.Object
	// responsesAnchoring picks how the Responses API declares activated tools.
	responsesAnchoring func(c *conversion, base, model string) string
	// chat reads the response; the zero value reads it as OpenAI's.
	chat *chatReader
	// refuse replaces the usual classification of a failed call.
	refuse func(*reading, *ModelError) *Failure

	// apiKey stands in for a key that is not configured.
	apiKey string
	// headers are sent unless the channel sets its own. client, when set, makes
	// the headers out of the channel's.
	headers *js.Object
	client  func(c *conversion, configured *js.Object) *js.Object
	// plainClient marks a runtime on the vendor SDK's own client, which reads
	// only the error field of an error document.
	plainClient     bool
	noUser, noUsage bool
	// rebase moves the call to the address that serves the model.
	rebase func(model string) string
	// prepare finishes a Responses body and adds headers.
	prepare func(body *js.Object) (*js.Object, *js.Object)
	// bareErrors marks a vendor whose JSON errors may come without the wrapper.
	bareErrors bool
	// classifyStream and invalidKeyType name errors the vendor's own way.
	classifyStream func(*js.Object) string
	invalidKeyType string
	// custom sends the finished payload with a client of the vendor's own.
	custom func(payload *js.Object, base string) (*Request, error)
	// alsoResponses finds more models that use the Responses API.
	alsoResponses *regexp.Regexp
	// defaultResponses are prefixes of the models that use it while nobody chose
	// an API for the vendor.
	defaultResponses []string
}

// hyModel finds Tencent's own ids of the Hy models, which spell the effort
// "none" their own way in Chat Completions (`toWireReasoningEffort`). It goes by
// the ID that is sent, whoever serves the model.
var hyModel = regexp.MustCompile(`(?i)^hy\d`)

// badInput is an error the TypeScript runtime throws before the request.
func badInput(message string) error {
	return &RefusedError{Type: "AgentRuntimeError", Message: message}
}

func defaultStream(payload *js.Object) any {
	if stream := payload.Get("stream"); !js.Nullish(stream) {
		return stream
	}
	return true
}

func matchesPrefix(model string, prefixes ...string) bool {
	return slices.ContainsFunc(prefixes, func(prefix string) bool { return strings.HasPrefix(model, prefix) })
}

func matchesAny(model string, parts []string) bool {
	return slices.ContainsFunc(parts, func(part string) bool { return strings.Contains(model, part) })
}

func (c *conversion) wantsResponses(runtime openAIRuntime, payload *js.Object) bool {
	model, mode := js.AsString(payload.Get("model")), payload.Get("apiMode")
	if isResponsesModel(model) {
		return true
	}
	if mode == "chatCompletion" {
		return false
	}
	channel := js.AsObject(c.option("chatCompletion"))
	use, models := runtime.useResponses, runtime.useResponsesModels
	if flag := channel.Get("useResponse"); !js.Nullish(flag) {
		use = js.Truthy(flag)
	}
	if list := channel.Get("useResponseModels"); !js.Nullish(list) {
		models = stringList(list)
	}
	also := runtime.alsoResponses
	if !js.Nullish(channel.Get("useResponseModels")) {
		also = nil
	}
	if mode == "responses" && (model == "" || len(models) == 0 && also == nil) {
		return true
	}
	if mode != "responses" && (use || matchesPrefix(js.ToLower(model), runtime.defaultResponses...)) {
		return true
	}
	return model != "" && (matchesAny(model, models) || also != nil && also.MatchString(model))
}

// openAI is chat of the OpenAI-compatible runtime. It treats a file it cannot
// download itself like a refusal of the upstream, and leaves such images out.
func (c *conversion) openAI(runtime openAIRuntime, payload, plan *js.Object) (*Request, error) {
	request, err := c.sendChat(runtime, payload, plan)
	var refused *RefusedError
	if errors.As(err, &refused) && !c.InlineImages && imagesRefused(refused.Message) && hasRemoteImage(payload) {
		c.InlineImages = true
		return c.sendChat(runtime, payload, plan)
	}
	return request, err
}

func (c *conversion) sendChat(runtime openAIRuntime, payload, plan *js.Object) (*Request, error) {
	base := js.Trim(js.AsString(c.option("baseURL")))
	if base == "" || runtime.fixedBase {
		base = runtime.baseURL
	}
	if base == "" {
		// The OpenAI SDK's own default.
		base = openAI.baseURL
	}
	c.base = base
	if err := c.useKey(runtime); err != nil {
		return nil, err
	}
	payload = payload.Without("responseMode")
	if c.InlineImages {
		budget := defaultImageBudget
		// The user is already waiting on a refused request.
		budget.omitUnavailable, budget.within = true, 15*time.Second
		history, _ := js.AsArray(payload.Get("messages"))
		messages, err := c.inlineImages(history, budget)
		if err != nil {
			return nil, err
		}
		payload.Set("messages", messages)
	}
	if tools, ok := js.AsArray(payload.Get("tools")); ok {
		payload.Set("tools", normalizeTools(tools))
	}
	model := js.AsString(payload.Get("model"))
	if c.wantsResponses(runtime, payload) {
		payload = payload.With("apiMode", "responses")
	} else if plan != nil {
		anchor, set := c.channelAnchoring(model)
		if !set && runtime.anchorTools != nil {
			anchor = runtime.anchorTools(c, base)
		}
		if anchor {
			payload = anchorToolsInResults(payload, plan)
		}
	}
	if runtime.window != "" {
		if err := c.fitContext(payload, runtime.window); err != nil {
			return nil, err
		}
	}
	handled := payload.With("stream", defaultStream(payload))
	if runtime.payload != nil {
		var err error
		if handled, err = runtime.payload(c, payload); err != nil {
			return nil, err
		}
	}
	if handled.Get("apiMode") == "responses" && runtime.custom != nil {
		return nil, badInput("the vendor has no Responses API")
	}
	if handled.Get("apiMode") == "responses" {
		return c.openAIResponses(runtime, payload, plan, base)
	}
	if runtime.rebase != nil {
		base = runtime.rebase(model)
		c.base = base
	}

	handled = withModelSampling(handled)
	requested := js.AsString(handled.Get("model"))
	messages, _ := js.AsArray(handled.Get("messages"))
	messages, err := c.completionMessages(runtime, requested, c.requestModel(requested, model), messages)
	if err != nil {
		return nil, err
	}
	if runtime.custom != nil {
		return runtime.custom(handled.With("model", c.requestModelValue(requested, model)), js.Trim(js.AsString(c.option("baseURL"))))
	}
	body := handled.Without("apiMode", "dropMismatchedThinking", "preserveThinking").Set("messages", messages)
	if !runtime.noUser {
		body.Set("user", c.user())
	}
	if body.Get("reasoning_effort") == "none" && hyModel.MatchString(c.requestModel(requested, model)) {
		body.Set("reasoning_effort", "no_think")
	}
	c.setCacheKey(runtime, body)
	usage := js.Undefined
	if js.Truthy(handled.Get("stream")) && !runtime.noUsage {
		usage = js.Obj("include_usage", true)
	}
	body.Set("stream_options", usage).Set("model", c.requestModelValue(body.Get("model"), model))
	request, err := c.openAIRequest(runtime, base, "/chat/completions", "*/*", body, nil)
	if err != nil {
		return nil, err
	}
	request.reading = c.openAIReading(runtime, base)
	request.reading.streaming = js.Truthy(handled.Get("stream"))
	request.reading.includeUsage = !js.IsUndefined(usage)
	request.reading.thoughtScope = c.signatureScope("thought_signature", c.requestModel(requested, model), "chat_completions")
	reader := openAIChat(runtime.classifyStream)
	if runtime.chat != nil {
		reader = *runtime.chat
	}
	request.reading.open = reader.open
	return request, nil
}

// openAIReading is what reading any response of an OpenAI-compatible runtime needs.
func (c *conversion) openAIReading(runtime openAIRuntime, base string) *reading {
	model := js.AsString(c.Payload.Get("model"))
	r := &reading{
		provider: c.Route.Provider, model: model, pricing: c.catalog().Pricing(c.Route.Provider, model),
		endpoint: base, address: base, deployment: c.Payload.Get("deploymentName"), unreachable: unreachable,
		invalidKeyType: runtime.invalidKeyType, classifyStream: runtime.classifyStream, nested: nestedError,
	}
	if runtime.plainClient {
		r.nested = onlyError
	}
	r.bareErrors = runtime.bareErrors
	// A client of the vendor's own reports what went wrong too late to try again.
	r.imageLinks = runtime.custom == nil && !c.InlineImages && hasRemoteImage(c.Payload)
	if base != runtime.baseURL {
		r.endpoint = desensitizeURL(base)
	}
	r.refuse = r.openAIFailure
	if runtime.refuse != nil {
		r.refuse = func(e *ModelError) *Failure { return runtime.refuse(r, e) }
	}
	return r
}

func (c *conversion) user() any {
	if c.Options.User == "" {
		return js.Undefined
	}
	return c.Options.User
}

// channelAnchoring is the channel's own answer to where activated tools go.
func (c *conversion) channelAnchoring(model string) (on, set bool) {
	// LobeHub's own channels anchor for DeepSeek V4 unless they say otherwise.
	if c.Route.Provider == "lobehub" && !c.Route.Options.Has("toolResultAnchoring") && isDeepSeekV4(model) {
		return true, true
	}
	return parseAnchoring(js.AsString(c.option("toolResultAnchoring")))
}

// requestModel is withMappedRequestModel: only the logical id is mapped, not an
// id the vendor code already replaced.
func (c *conversion) requestModel(requested, logical string) string {
	if requested == logical {
		return c.mappedModel(logical)
	}
	return requested
}

func (c *conversion) requestModelValue(requested any, logical string) any {
	if model := js.AsString(requested); model != "" {
		return c.requestModel(model, logical)
	}
	return requested
}

func withModelSampling(payload *js.Object) *js.Object {
	temperature, topP := payload.Get("temperature"), payload.Get("top_p")
	nextTemperature, nextTopP := resolveModelSampling(js.AsString(payload.Get("model")), temperature, topP, false)
	out := payload.Clone()
	if !js.Nullish(temperature) {
		out.Set("temperature", nextTemperature)
	}
	if !js.Nullish(topP) {
		out.Set("top_p", nextTopP)
	}
	return out
}

func (c *conversion) setCacheKey(runtime openAIRuntime, body *js.Object) {
	model := js.AsString(body.Get("model"))
	if c.Options.User == "" || !js.IsUndefined(body.Get("prompt_cache_key")) {
		return
	}
	if strings.HasPrefix(model, "gpt-") || keyedSeries.MatchString(model) || model == "chat-latest" ||
		runtime.cacheKeyPrefix != "" && strings.HasPrefix(model, runtime.cacheKeyPrefix) {
		body.Set("prompt_cache_key", "lobe:"+c.Options.User+":"+model)
	}
}

func errNoKey() error {
	return &RefusedError{Type: "InvalidProviderAPIKey", Message: "no API key is configured"}
}

// useKey settles which key authenticates the request.
func (c *conversion) useKey(runtime openAIRuntime) error {
	if c.key = js.Trim(c.Route.APIKey); c.key == "" {
		c.key = runtime.apiKey
	}
	if c.key == "" {
		kind := runtime.invalidKeyType
		if kind == "" {
			kind = "InvalidProviderAPIKey"
		}
		return &RefusedError{Type: kind, Message: "no API key is configured"}
	}
	return nil
}

func (c *conversion) openAIRequest(runtime openAIRuntime, base, path, accept string, body, extra *js.Object) (*Request, error) {
	var headers headerSet
	headers.set("accept", "application/json")
	headers.set("content-type", "application/json")
	headers.set("authorization", "Bearer "+c.key)
	configured := js.AsObject(c.option("defaultHeaders"))
	if runtime.client != nil {
		configured = runtime.client(c, configured)
	} else if configured == nil {
		configured = runtime.headers
	}
	headers.setAll(configured)
	headers.set("content-type", "application/json")
	if accept != "" {
		headers.set("accept", accept)
	}
	headers.setAll(c.requestHeaders)
	headers.setAll(extra)
	target := strings.TrimSuffix(base, "/") + path
	if u, err := url.Parse(target); err != nil || u.Scheme == "" {
		return nil, badInput("Invalid URL")
	}
	return &Request{
		Client: OpenAIClient, Method: "POST", URL: target, Headers: headers, Body: js.Stringify(c.Route.Rewrites.apply(target, body)),
	}, nil
}

// completionMessages is convertOpenAIMessages.
func (c *conversion) completionMessages(runtime openAIRuntime, model, upstream string, messages []any) ([]any, error) {
	name := strings.ToLower(model)
	replaysReasoning := matchesAny(name, []string{"deepseek", "glm", "kimi"})
	scope := c.signatureScope("thought_signature", upstream, "chat_completions").fingerprint()
	converted := make([]any, len(messages))
	for i, item := range messages {
		message := js.AsObject(item)
		content := message.Get("content")
		if _, isText := content.(string); !isText {
			parts, _ := js.AsArray(content)
			content = outgoingParts(message, parts)
			if parts, ok := js.AsArray(content); ok {
				for j, part := range parts {
					next, err := c.completionPart(runtime, js.AsObject(part))
					if err != nil {
						return nil, err
					}
					parts[j] = next
				}
			}
		}
		out := js.Obj("content", content, "role", message.Get("role"))
		copyDefined := func(key string, value any) {
			if !js.IsUndefined(value) {
				out.Set(key, value)
			}
		}
		copyDefined("name", message.Get("name"))
		calls := message.Get("tool_calls")
		if list, ok := js.AsArray(calls); ok {
			calls = mapObjects(list, func(call *js.Object) *js.Object {
				if !js.Truthy(call.Get("thoughtSignature")) {
					return call
				}
				rest := call.Without("thoughtSignature")
				if signature := resolveSignature(call.Get("thoughtSignature"), scope, "thought_signature"); signature != "" {
					rest.Set("thoughtSignature", signature)
				}
				return rest
			})
		}
		copyDefined("tool_calls", calls)
		copyDefined("tool_call_id", message.Get("tool_call_id"))
		copyDefined("function_call", message.Get("function_call"))
		// Text is the field a vendor's own code set. LobeHub keeps an object.
		_, isField := message.Get("reasoning").(string)
		if isField = isField && message.Get("role") == "assistant"; isField {
			out.Set("reasoning", message.Get("reasoning"))
		}
		copyDefined("reasoning_content", message.Get("reasoning_content"))
		copyDefined("reasoning_details", message.Get("reasoning_details"))
		if message.Get("role") == "assistant" && !isField && replaysReasoning && js.IsUndefined(out.Get("reasoning_content")) {
			if text, ok := js.AsObject(message.Get("reasoning")).Get("content").(string); ok {
				out.Set("reasoning_content", text)
			} else if strings.Contains(name, "deepseek-reasoner") || isDeepSeekV4(model) {
				out.Set("reasoning_content", "")
			}
		}
		converted[i] = out
	}
	return liftToolMedia(converted), nil
}

// outgoingParts is filterOutgoingContentParts: a list, or the replacement for
// an assistant message with nothing left to say.
func outgoingParts(message *js.Object, parts []any) any {
	assistant := message.Get("role") == "assistant"
	kept := []any{}
	for _, item := range parts {
		part := js.AsObject(item)
		if isThinking(item) || assistant && part.Get("type") == "text" && !js.Truthy(part.Get("text")) {
			continue
		}
		kept = append(kept, item)
	}
	if len(kept) > 0 || !assistant {
		return kept
	}
	if len(toolCalls(message)) > 0 {
		return nil
	}
	return ""
}

// isThinking finds a part with reasoning in LobeHub's own form. Mistral's form
// has a list in it.
func isThinking(item any) bool {
	part := js.AsObject(item)
	_, isList := js.AsArray(part.Get("thinking"))
	return part.Get("type") == "thinking" && !isList
}

// reasoningText is what an assistant message kept of its reasoning, in either
// of LobeHub's forms, or Undefined.
func reasoningText(message *js.Object) any {
	if message.Get("role") != "assistant" {
		return js.Undefined
	}
	return js.Or(message.Get("reasoning_content"), js.Or(js.AsObject(message.Get("reasoning")).Get("content"), js.Undefined))
}

// withReasoningField gives earlier reasoning back as `reasoning`, for a vendor
// that has this field and no `reasoning_content`.
func withReasoningField(payload *js.Object) []any {
	history, _ := js.AsArray(payload.Get("messages"))
	return mapObjects(history, func(message *js.Object) *js.Object {
		rest := message.Without("reasoning", "reasoning_content")
		if text := reasoningText(message); js.Truthy(text) {
			rest.Set("reasoning", text)
		}
		return rest
	})
}

// withoutReasoning drops earlier reasoning, for a vendor without a field for it.
func withoutReasoning(payload *js.Object) []any {
	history, _ := js.AsArray(payload.Get("messages"))
	return mapObjects(history, func(message *js.Object) *js.Object {
		rest := message.Without("reasoning")
		if parts, ok := js.AsArray(message.Get("content")); ok && slices.ContainsFunc(parts, isThinking) {
			rest.Set("content", outgoingParts(message, parts))
		}
		return rest
	})
}

const attachedMedia = "[Image output attached below]"

// joinTexts is the text left in a tool result once its media is taken out.
func joinTexts(parts []any, hasMedia bool) string {
	var texts []string
	for _, item := range parts {
		part := js.AsObject(item)
		if text, ok := part.Get("text").(string); ok && part.Get("type") == "text" {
			texts = append(texts, text)
		}
	}
	text := strings.Join(texts, "\n\n")
	if text == "" && hasMedia {
		return attachedMedia
	}
	return text
}

// liftToolMedia is extractToolMessageImages: a tool message only takes text, so
// its media follows the batch of results in a user message.
func liftToolMedia(messages []any) []any {
	out := make([]any, 0, len(messages))
	var pending []any
	flush := func() {
		if pending != nil {
			out = append(out, js.Obj("content", pending, "role", "user"))
			pending = nil
		}
	}
	for _, item := range messages {
		message := js.AsObject(item)
		if message.Get("role") != "tool" {
			flush()
			out = append(out, message)
			continue
		}
		parts, ok := js.AsArray(message.Get("content"))
		if !ok {
			out = append(out, message)
			continue
		}
		var media []any
		for _, part := range parts {
			if kind := js.AsObject(part).Get("type"); kind == "image_url" || kind == "video_url" {
				media = append(media, part)
			}
		}
		if len(media) > 0 {
			pending = append(pending, textBlock("Image output of tool call "+js.ToString(message.Get("tool_call_id"))+":"))
			pending = append(pending, media...)
		}
		out = append(out, message.With("content", joinTexts(parts, len(media) > 0)))
	}
	flush()
	return out
}

// completionPart is convertMessageContent.
func (c *conversion) completionPart(runtime openAIRuntime, part *js.Object) (*js.Object, error) {
	switch kind := js.AsString(part.Get("type")); kind {
	case "audio_url":
		return c.inputAudio(runtime, part)
	case "image_url", "video_url":
		record := js.AsObject(part.Get(kind))
		uri := js.AsString(record.Get("url"))
		if _, _, ok := splitDataURI(uri); ok || !isURL(uri) {
			return part, nil
		}
		name := "LLM_VISION_IMAGE_USE_BASE64"
		if kind == "video_url" {
			name = "LLM_VISION_VIDEO_USE_BASE64"
		}
		if kind == "video_url" || !runtime.forceImageBase64 {
			if value, _ := c.env(name); value != "1" {
				return part, nil
			}
		}
		need := wholeFile
		if kind == "video_url" {
			need = Need{Use: Video, Limit: DownloadLimit, Within: videoTime}
		}
		source, err := c.download(uri, need)
		if source == nil {
			if kind == "video_url" {
				err = nil // logged by the TypeScript runtime, which then sends the URL
			}
			return part, err
		}
		mime := source.MIME
		if kind == "image_url" {
			mime = FileType(mime, source.Data)
		} else if !strings.HasPrefix(mime, "video/") {
			return part, nil
		}
		return part.With(kind, record.With("url", dataURI(mime, source.Data))), nil
	}
	return part, nil
}

func dataURI(mime string, data []byte) string {
	return "data:" + mime + ";base64," + base64.StdEncoding.EncodeToString(data)
}

// videoTime is how long the TypeScript runtime waits for a video.
const videoTime = 30 * time.Second

// wholeFile is what most conversions need.
var wholeFile = Need{Use: Content, Limit: DownloadLimit}

// download returns nil without an error after noting the file as a missing input.
func (c *conversion) download(uri string, need Need) (*Media, error) {
	limit := need.Limit
	// These runtimes name what the message tells.
	failed := func(err error) error {
		kind := "AgentRuntimeError"
		return undownloaded(err, limit, cmp.Or(RefineError(kind, err.Error(), "", "", js.Undefined), kind))
	}
	switch scheme := urlScheme(uri); scheme {
	case "http", "https":
	case "data":
		if source, ok := readDataURL(uri); ok {
			if len(source.Data) > limit {
				return nil, tooLarge(limit)
			}
			return source, nil
		}
		return nil, failed(errors.New("Fetch failed: malformed data: URI"))
	default:
		message := "Fetch failed: node-fetch cannot load " + uri + ". URL scheme \"" + scheme + "\" is not supported."
		return nil, failed(errors.New(message))
	}
	// The conversion runs again for a file it lacks. To ask for another form of
	// it as well would load the file twice.
	if c.lacks("assets[" + uri + "]") {
		return nil, nil
	}
	if c.Assets != nil {
		asset, ok := c.Assets.Asset(uri, need)
		switch {
		case asset.Err != nil:
			return nil, failed(asset.Err)
		case ok && asset.Source != nil && len(asset.Source.Data) > limit:
			return nil, tooLarge(limit)
		case ok && asset.Source != nil:
			return asset.Source, nil
		}
	}
	c.lack("assets[%s]", uri)
	return nil, nil
}

const audioLimit = 20 * megabyte

func (c *conversion) inputAudio(runtime openAIRuntime, part *js.Object) (*js.Object, error) {
	if !runtime.supportsAudio {
		return nil, badInput("Audio input is not supported by this provider runtime")
	}
	uri := js.AsString(js.AsObject(part.Get("audio_url")).Get("url"))
	_, data, inline := splitDataURI(uri)
	if !inline {
		if !isURL(uri) {
			return nil, badInput("Invalid audio URL: " + uri)
		}
		source, err := c.download(uri, Need{Use: Content, Limit: audioLimit})
		if source == nil {
			return part, err
		}
		data = base64.StdEncoding.EncodeToString(source.Data)
	}
	format := openAIAudioFormat(data)
	if format == "" {
		return nil, badInput("OpenAI audio input only supports WAV or MP3 files")
	}
	return js.Obj("input_audio", js.Obj("data", data, "format", format), "type", "input_audio"), nil
}

func openAIAudioFormat(data string) string {
	b := decodeBase64(base64Head(data))
	switch {
	case len(b) >= 12 && string(b[:4]) == "RIFF" && string(b[8:12]) == "WAVE":
		return "wav"
	case len(b) >= 3 && string(b[:3]) == "ID3", len(b) >= 2 && b[0] == 0xFF && b[1]&0xE0 == 0xE0 && b[1]>>1&3 != 0:
		return "mp3"
	}
	return ""
}
