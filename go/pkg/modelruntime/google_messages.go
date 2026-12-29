package modelruntime

import (
	"encoding/base64"
	"errors"
	"slices"
	"strconv"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// Port of core/contextBuilders/google.ts.

// anySignature makes the API accept a part without the signature it would check.
const anySignature = "skip_thought_signature_validator"

const externalFileLimit = 100 * megabyte

var externalFileTypes = []string{
	"text/html", "text/css", "text/plain", "text/xml", "text/csv", "text/rtf", "text/javascript",
	"application/json", "application/pdf",
	"image/bmp", "image/jpeg", "image/png", "image/webp",
	"video/3gpp", "video/avi", "video/mp4", "video/mpeg", "video/mpg", "video/quicktime", "video/webm", "video/wmv", "video/x-flv",
	"audio/aac", "audio/aiff", "audio/flac", "audio/mp3", "audio/ogg", "audio/wav",
}

func (c *conversion) googleContents(sent googleModel, model string, messages []any) ([]any, error) {
	scope := c.signatureScope("thought_signature", model, "google_generate_content").fingerprint()
	names := map[string]any{}
	for _, item := range messages {
		message := js.AsObject(item)
		if message.Get("role") != "assistant" {
			continue
		}
		for _, item := range toolCalls(message) {
			if call := js.AsObject(item); call.Get("type") == "function" {
				names[js.AsString(call.Get("id"))] = js.AsObject(call.Get("function")).Get("name")
			}
		}
	}
	var contents []any
	for _, item := range messages {
		message := js.AsObject(item)
		if message.Get("role") == "system" || message.Get("role") == "function" {
			continue
		}
		parts, role, err := c.googleParts(sent, scope, names, message)
		if err != nil {
			return nil, err
		}
		if len(parts) == 0 {
			continue
		}
		// The API wants every response to one turn's calls in one content.
		if last := len(contents) - 1; last >= 0 && role == "user" && onlyResponses(parts) {
			previous := js.AsObject(contents[last])
			if before, _ := js.AsArray(previous.Get("parts")); previous.Get("role") == "user" && onlyResponses(before) {
				previous.Set("parts", slices.Concat(before, parts))
				continue
			}
		}
		contents = append(contents, js.Obj("parts", parts, "role", role))
	}
	return contents, nil
}

func indexed(items []any) *js.Object {
	o := js.Obj()
	for i, item := range items {
		o.Set(strconv.Itoa(i), item)
	}
	return o
}

func onlyResponses(parts []any) bool {
	return !slices.ContainsFunc(parts, func(part any) bool { return !js.AsObject(part).Has("functionResponse") })
}

func (c *conversion) googleParts(sent googleModel, scope string, names map[string]any, message *js.Object) (parts []any, role string, err error) {
	callID := func(id any) any {
		if sent.geminiAtLeast(3, 5) {
			return id
		}
		return js.Undefined
	}
	if value := message.Get("tool_calls"); js.Truthy(value) {
		for _, item := range toolCalls(message) {
			call := js.AsObject(item)
			function := js.AsObject(call.Get("function"))
			signature := resolveSignature(call.Get("thoughtSignature"), scope, "thought_signature")
			if signature == "" {
				signature = anySignature
			}
			parts = append(parts, js.Obj(
				"functionCall", js.Obj("args", toolUseInput(function.Get("arguments")), "id", callID(call.Get("id")), "name", function.Get("name")),
				"thoughtSignature", signature,
			))
		}
		return parts, "model", nil
	}
	if id := message.Get("tool_call_id"); message.Get("role") == "tool" && js.Truthy(id) {
		if name := names[js.AsString(id)]; js.Truthy(name) {
			return []any{js.Obj("functionResponse", js.Obj(
				"id", callID(id), "name", name, "response", js.Obj("result", message.Get("content")),
			))}, "user", nil
		}
	}
	role = "user"
	if message.Get("role") == "assistant" {
		role = "model"
	}
	// Only the turns of the model have signatures. Strict servers refuse them elsewhere.
	add := func(part *js.Object) {
		if role == "model" {
			part.Set("thoughtSignature", anySignature)
		}
		parts = append(parts, part)
	}
	switch content := message.Get("content").(type) {
	case string:
		add(js.Obj("text", content))
		return parts, role, nil
	case []any:
		for _, item := range content {
			part, err := c.googlePart(sent, js.AsObject(item))
			if err != nil {
				return nil, "", err
			}
			if part != nil {
				add(part)
			}
		}
		return parts, role, nil
	}
	return nil, "", badInput("the message has no content")
}

func inlineData(data, mime string) *js.Object {
	return js.Obj("inlineData", js.Obj("data", data, "mimeType", mime))
}

func supportedGoogleImage(mime string) bool {
	switch mime {
	case "image/png", "image/jpeg", "image/jpg", "image/webp", "image/heic", "image/heif":
		return true
	}
	return false
}

// googlePart returns nil for a part Gemini cannot take.
func (c *conversion) googlePart(sent googleModel, part *js.Object) (*js.Object, error) {
	kind := js.AsString(part.Get("type"))
	switch kind {
	case "text":
		return js.Obj("text", part.Get("text")), nil
	case "image_url", "video_url", "audio_url":
	default:
		return nil, nil
	}
	record := js.AsObject(part.Get(kind))
	uri := js.AsString(record.Get("url"))
	if mime, data, ok := splitDataURI(uri); ok {
		if kind == "image_url" {
			if mime = resolveBase64ImageType(mime, data); !supportedGoogleImage(mime) {
				return nil, nil
			}
		}
		return inlineData(data, mime), nil
	}
	if !isURL(uri) {
		return nil, badInput("currently we don't support the media url: " + uri)
	}
	if scheme := urlScheme(uri); sent.geminiAtLeast(3, 0) && (scheme == "http" || scheme == "https") {
		if external, inline, err := c.externalFile(uri); !inline {
			return external, err
		}
	}
	source, err := c.download(uri, wholeFile)
	if err != nil {
		// The user can do something about a file that is too large.
		var refused *RefusedError
		if errors.As(err, &refused) && refused.Type == inputTooLarge {
			return nil, err
		}
		// The file stays in the history, so a dead link would end every later
		// turn as well.
		kind = strings.TrimSuffix(kind, "_url")
		return js.Obj("text", "["+kind+" omitted: the "+kind+" could not be downloaded]"), nil
	}
	if source == nil {
		return nil, nil
	}
	mime := FileType(source.MIME, source.Data)
	switch kind {
	case "image_url":
		if !supportedGoogleImage(mime) {
			return nil, nil
		}
	case "audio_url":
		if recorded, _, _ := strings.Cut(js.AsString(record.Get("mimeType")), ";"); mime == "application/octet-stream" && js.Trim(recorded) != "" {
			mime = js.Trim(recorded)
		}
		// The first bytes do not tell an audio-only file from a video.
		switch mime {
		case "video/mp4", "video/ogg", "video/webm":
			mime = "audio/" + strings.TrimPrefix(mime, "video/")
		}
	}
	return inlineData(base64.StdEncoding.EncodeToString(source.Data), mime), nil
}

// externalFile passes a link on when the upstream can fetch it. inline means
// the file has to be downloaded.
func (c *conversion) externalFile(uri string) (external *js.Object, inline bool, err error) {
	var head *Head
	if c.Assets != nil {
		if asset, ok := c.Assets.Asset(uri, Need{Use: Headers}); ok {
			head = asset.Head
		}
	}
	if head == nil {
		c.lack("assets[%s].head", uri)
		return nil, false, nil
	}
	mime := normalizeType(head.MIME)
	switch mime {
	case "image/jpg":
		mime = "image/jpeg"
	case "audio/mpeg", "audio/mpg":
		mime = "audio/mp3"
	}
	if !head.OK || head.Length < 0 || !slices.Contains(externalFileTypes, mime) {
		return nil, true, nil
	}
	if head.Length > externalFileLimit {
		return nil, false, badInput("File too large")
	}
	return js.Obj("fileData", js.Obj("fileUri", uri, "mimeType", mime)), false, nil
}

func googleTools(model googleModel, payload *js.Object) []any {
	tools, _ := js.AsArray(payload.Get("tools"))
	var builtIn []any
	if js.Truthy(payload.Get("urlContext")) && !model.returnsImages() {
		builtIn = append(builtIn, js.Obj("urlContext", js.Obj()))
	}
	if js.Truthy(payload.Get("enabledSearch")) && (!model.returnsImages() || model.searchesWithImages()) {
		search := js.Obj()
		if model.searchesImages() {
			search.Set("searchTypes", js.Obj("imageSearch", js.Obj(), "webSearch", js.Obj()))
		}
		builtIn = append(builtIn, js.Obj("googleSearch", search))
	}
	if model.returnsImages() {
		return builtIn
	}
	if model.geminiAtLeast(3, 0) {
		return append(builtIn, functionDeclarations(tools)...)
	}
	// Older models take built-in tools or functions, not both. A conversation
	// that already called functions keeps them.
	messages, _ := js.AsArray(payload.Get("messages"))
	called := slices.ContainsFunc(messages, func(item any) bool { return len(toolCalls(js.AsObject(item))) > 0 })
	if len(builtIn) == 0 || called && len(tools) > 0 {
		return functionDeclarations(tools)
	}
	return builtIn
}

func mixesTools(tools []any) bool {
	functions := js.AsObject(tools[len(tools)-1]).Has("functionDeclarations")
	return functions && len(tools) > 1
}

func functionDeclarations(tools []any) []any {
	if len(tools) == 0 {
		return nil
	}
	seen := map[any]bool{}
	var declarations []any
	for _, tool := range tools {
		function := js.AsObject(js.AsObject(tool).Get("function"))
		name := function.Get("name")
		if seen[name] {
			continue
		}
		seen[name] = true
		var schema any = js.Obj("type", "object", "properties", js.Obj("dummy", js.Obj("type", "string")))
		if parameters := js.AsObject(function.Get("parameters")); js.AsObject(parameters.Get("properties")).Len() > 0 {
			schema = googleSchema(parameters)
		}
		declarations = append(declarations, js.Obj("description", function.Get("description"), "name", name, "parametersJsonSchema", schema))
	}
	return []any{js.Obj("functionDeclarations", declarations)}
}

// googleSchema is sanitizeGeminiSchema: enum only on strings, required only on objects.
func googleSchema(value any) any {
	if _, ok := value.(bool); ok {
		return js.Obj()
	}
	if items, ok := js.AsArray(value); ok {
		return indexed(items)
	}
	schema := js.AsObject(value)
	if schema == nil {
		return value
	}
	next := schema.Clone()
	allows := func(kind string) bool {
		kinds, _ := js.AsArray(next.Get("type"))
		return next.Get("type") == kind || slices.Contains(kinds, any(kind))
	}
	if enum := next.Get("enum"); !js.IsUndefined(enum) {
		members, _ := js.AsArray(enum)
		members = slices.DeleteFunc(slices.Clone(members), func(member any) bool { return js.AsString(member) == "" })
		if len(members) > 0 && allows("string") {
			next.Set("enum", members)
		} else {
			next.Delete("enum")
		}
	}
	if required := next.Get("required"); !js.IsUndefined(required) {
		if names, _ := js.AsArray(required); len(names) == 0 || !allows("object") {
			next.Delete("required")
		}
	}
	replaceProperty(next, "properties", googleSchemas)
	if next.Has("items") {
		next.Set("items", googleSchema(next.Get("items")))
		if js.IsUndefined(next.Get("type")) {
			next.Set("type", "array")
		}
	}
	for _, key := range []string{"anyOf", "oneOf", "allOf"} {
		if members, ok := js.AsArray(next.Get(key)); ok {
			next.Set(key, googleSchemas(members))
		}
	}
	replaceProperty(next, "definitions", googleSchemas)
	replaceProperty(next, "$defs", googleSchemas)
	return next
}

// googleSchemas sanitizes each member of an object or an array.
func googleSchemas(value any) any {
	if members, ok := js.AsArray(value); ok {
		out := make([]any, len(members))
		for i, member := range members {
			out[i] = googleSchema(member)
		}
		return out
	}
	members := js.AsObject(value)
	if members == nil {
		return value
	}
	out := js.Obj()
	for name, member := range members.All() {
		out.Set(name, googleSchema(member))
	}
	return out
}
