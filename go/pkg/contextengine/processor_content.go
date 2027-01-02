package contextengine

import (
	"errors"
	"fmt"
	"math"
	"slices"
	"strconv"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
)

const (
	imageOmitted     = "[image omitted: native vision is not supported. Do not infer or describe the image. If the request depends on it, use an available visual-analysis tool before answering; otherwise state that the image cannot be inspected.]"
	imageUnavailable = "[image omitted: it could not be loaded. Do not infer or describe the image; state that it cannot be inspected.]"
)

// errContent stands for whatever the original throws on a malformed message.
// The message then goes out as it is.
var errContent = errors.New("message content cannot be read")

// can asks for an ability of the model, with the answer for models that do not
// say.
func (e *engine) can(name string, fallback bool) bool {
	if value := e.params.capabilities.Get(name); !js.IsUndefined(value) && value != nil {
		return js.Truthy(value)
	}
	return fallback
}

// messageContents is MessageContentProcessor: it turns attachments into
// content parts.
func (e *engine) messageContents(s *state) *state {
	s = s.clone()
	counts := map[string]int{}
	total := 0
	for i, item := range s.messages {
		message := obj(item)
		var next object
		var err error
		kind := role(message)
		switch kind {
		case "user":
			next, err = e.userContent(message)
		case "assistant":
			next, err = e.assistantContent(message)
		case "tool":
			next, err = e.toolContent(message)
		}
		if next == nil || err != nil || next == message {
			continue
		}
		s.messages[i] = next
		counts[kind]++
		total++
	}
	return marks("messageContentProcessed", float64(total), "userMessagesProcessed", float64(counts["user"]),
		"assistantMessagesProcessed", float64(counts["assistant"]), "toolMessagesProcessed", float64(counts["tool"]))(s)
}

func partsOfType(content any, kind string) []any {
	return filter(list(content), func(part object) bool { return part.Get("type") == kind })
}

// contentText joins the text of a message.
func contentText(content any) string {
	if s, ok := isString(content); ok {
		return s
	}
	var parts []string
	for _, item := range partsOfType(content, "text") {
		if s, ok := isString(obj(item).Get("text")); ok {
			parts = append(parts, s)
		}
	}
	return strings.Join(parts, "\n\n")
}

func addParagraph(before, after string) string {
	switch {
	case after == "":
		return before
	case before == "":
		return after
	}
	return before + "\n\n" + after
}

func mediaType(value string) string {
	kind, _, _ := strings.Cut(value, ";")
	return js.ToLower(js.Trim(kind))
}

// dataType returns the type a data address states.
func dataType(url string) string {
	const prefix, marker = "data:", ";base64,"
	at := strings.Index(url, marker)
	if !strings.HasPrefix(url, prefix) || at <= len(prefix) || at+len(marker) == len(url) {
		return ""
	}
	return url[len(prefix):at]
}

// unsupportedImage returns the image type when no model takes it as vision
// input.
func unsupportedImage(kind, url any) string {
	declared, ok := isString(kind)
	if !ok || declared == "" {
		declared = dataType(js.AsString(url))
	}
	if mediaType(declared) == "image/svg+xml" {
		return "image/svg+xml"
	}
	return ""
}

func unsupportedNote(kind string) string {
	return "[image omitted: " + kind + " is not a supported vision input format. Do not infer or describe the image. If the request depends on it, read the attached file with an available tool.]"
}

func repeated(note string, count int) []string { return slices.Repeat([]string{note}, count) }

// imagePart refers to an image by address. The legacy server downloads
// addresses of the desktop app's local file server itself; its fetch refuses
// loopback addresses, so those fail.
func imagePart(url any) (object, error) {
	address, ok := isString(url)
	if !ok || isLoopback(address) {
		return nil, errContent
	}
	return js.Obj("image_url", js.Obj("detail", "auto", "url", address), "type", "image_url"), nil
}

func isLoopback(url string) bool {
	scheme, _, ok := strings.Cut(url, "://")
	if scheme = js.ToLower(scheme); !ok || scheme != "http" && scheme != "https" {
		return false
	}
	host, _, ok := splitURL(url)
	name, _, _ := strings.Cut(host, ":")
	return ok && name == "127.0.0.1"
}

func imageParts(images []any) ([]any, error) {
	parts := make([]any, len(images))
	for i, item := range images {
		part, err := imagePart(obj(item).Get("url"))
		if err != nil {
			return nil, err
		}
		parts[i] = part
	}
	return parts, nil
}

func (e *engine) userContent(message object) (object, error) {
	content := message.Get("content")
	images, videos, audios, files := list(message.Get("imageList")), list(message.Get("videoList")), list(message.Get("audioList")), list(message.Get("fileList"))
	vision, video, audio := e.can("isCanUseVision", true), e.can("isCanUseVideo", false), e.can("isCanUseAudio", false)
	inline := partsOfType(content, "image_url")
	hasMedia := len(images)+len(videos)+len(audios)+len(files) > 0
	if !hasMedia && (len(inline) == 0 || vision) {
		return message.With("content", content), nil
	}
	body := contentText(content)
	var notes []string
	var shown []any
	if vision {
		for _, item := range images {
			image := obj(item)
			if image == nil {
				return nil, errContent
			}
			if kind := unsupportedImage(image.Get("mimeType"), image.Get("url")); kind != "" {
				notes = append(notes, unsupportedNote(kind))
				continue
			}
			shown = append(shown, item)
		}
	} else {
		notes = repeated(imageOmitted, len(images)+len(inline))
	}
	body = addParagraph(body, strings.Join(notes, "\n"))
	if hasMedia {
		body = js.Trim(body + "\n\n" + e.attachments(message, images, files, videos, audios))
	}
	parts := []any{}
	if body != "" {
		parts = append(parts, textPart(body))
	}
	pictures, err := imageParts(shown)
	if err != nil {
		return nil, err
	}
	parts = append(parts, pictures...)
	if vision {
		parts = append(parts, inline...)
	}
	if video {
		for _, item := range videos {
			parts = append(parts, js.Obj("type", "video_url", "video_url", js.Obj("url", obj(item).Get("url"))))
		}
	}
	if audio {
		for _, item := range audios {
			parts = append(parts, audioPart(obj(item)))
		}
	}
	var out any = parts
	if !hasMedia && len(parts) == 1 {
		out = body
	}
	next := js.Obj("content", out, "createdAt", message.Get("createdAt"), "id", message.Get("id"), "meta", message.Get("meta"),
		"role", message.Get("role"), "updatedAt", message.Get("updatedAt"))
	copyTruthy(next, message, "tools", "tool_calls", "tool_call_id", "name")
	return next, nil
}

func audioPart(audio object) object {
	source := js.Obj()
	copyTruthy(source, audio, "codec")
	if duration, ok := number(audio.Get("durationMs")); ok && duration > 0 && !math.IsInf(duration, 0) {
		source.Set("durationMs", math.Ceil(duration))
	}
	copyTruthy(source, audio, "mimeType")
	return js.Obj("audio_url", source.Set("url", audio.Get("url")), "type", "audio_url")
}

// mediaRef is the short stable name of an attachment that tools accept.
func mediaRef(messageID any, kind string, index int) string {
	ref := kind + "_" + strconv.Itoa(index+1)
	id := js.AsString(messageID)
	if id == "" {
		return ref
	}
	hash := uint32(2166136261)
	for r := range js.CodePoints(id) {
		if r > 0xFFFF {
			r = 0xD800 + (r-0x10000)>>10
		}
		hash = (hash ^ uint32(r)) * 16777619
	}
	short := strconv.FormatUint(uint64(hash), 36)
	return "msg_" + short[:min(6, len(short))] + "." + ref
}

// attachments is filesPrompts.
func (e *engine) attachments(message object, images, files, videos, audios []any) string {
	var sections []string
	media := func(kind string, items []any) {
		if len(items) == 0 {
			return
		}
		lines := make([]string, len(items))
		for i, item := range items {
			lines[i] = fmt.Sprintf(`<%s ref="%s" name="%s" url="%s"></%s>`, kind, mediaRef(message.Get("id"), kind, i), text(obj(item).Get("alt")), text(obj(item).Get("url")), kind)
		}
		sections = append(sections, fmt.Sprintf("<%ss>\n<%ss_docstring>here are user upload %ss you can refer to</%ss_docstring>\n%s\n</%ss>",
			kind, kind, kind, kind, strings.Join(lines, "\n"), kind))
	}
	media("image", images)
	if len(files) > 0 {
		sections = append(sections, "<files>\n<files_docstring>here are user upload files you can refer to</files_docstring>\n"+mapText(files, "\n", e.filePrompt)+"\n</files>")
	}
	media("video", videos)
	media("audio", audios)
	return systemContextStart + "\n" + contextInstruction + "\n<files_info>\n" + strings.Join(sections, "\n") + "\n</files_info>\n" + systemContextEnd
}

func (e *engine) filePrompt(file object) string {
	attributes, body := previewLong(js.AsString(file.Get("content")), e.canReadAttachment, file.Get("id"),
		slices.Contains(e.params.previewFileIDs, file.Get("id")), file.Get("originalCharCount"))
	url := ""
	if address := js.AsString(file.Get("url")); isWebAddress(address) {
		url = ` url="` + address + `"`
	}
	return fmt.Sprintf(`<file id="%s" name="%s" type="%s" size="%s"%s%s>%s</file>`, text(file.Get("id")), text(file.Get("name")), text(file.Get("fileType")),
		text(file.Get("size")), url, attributes, body)
}

func isWebAddress(url string) bool {
	scheme, _, ok := strings.Cut(url, "://")
	return ok && (strings.EqualFold(scheme, "http") || strings.EqualFold(scheme, "https"))
}

// storedParts reads content parts saved as JSON text.
func storedParts(content any) []any {
	parsed, err := js.Parse(text(content))
	if err != nil {
		return nil
	}
	parts := list(parsed)
	if len(parts) == 0 || !js.Truthy(obj(parts[0]).Get("type")) {
		return nil
	}
	return parts
}

func (e *engine) assistantContent(message object) (object, error) {
	content, reasoning := message.Get("content"), obj(message.Get("reasoning"))
	if js.Truthy(reasoning.Get("signature")) {
		thinking := js.Obj("signature", reasoning.Get("signature"), "thinking", first(reasoning.Get("content"), ""), "type", "thinking")
		return message.With("content", []any{thinking, js.Obj("text", content, "type", "text")}), nil
	}
	next, thought := message, false
	if js.Truthy(reasoning.Get("isMultimodal")) && js.Truthy(reasoning.Get("content")) {
		if parts := storedParts(reasoning.Get("content")); parts != nil {
			lines := make([]any, len(parts))
			for i, item := range parts {
				part := obj(item)
				if item == nil {
					return nil, errContent
				}
				switch part.Get("type") {
				case "text":
					lines[i] = part.Get("text")
				case "image":
					lines[i] = "[Image: " + text(part.Get("image")) + "]"
				default:
					lines[i] = ""
				}
			}
			next, thought = message.With("reasoning", reasoning.With("content", js.Join(lines, "\n"), "isMultimodal", false)), true
		}
	}
	if js.Truthy(obj(message.Get("metadata")).Get("isMultimodal")) && js.Truthy(content) {
		if parts := storedParts(content); parts != nil {
			converted, err := e.modelParts(parts)
			if err != nil {
				return nil, err
			}
			return next.With("content", converted), nil
		}
	}
	if thought {
		return next, nil
	}
	images := list(message.Get("imageList"))
	switch {
	case len(images) == 0:
		return message.With("content", content), nil
	case e.can("isCanUseVision", true):
		parts := []any{}
		if js.Truthy(content) {
			parts = append(parts, js.Obj("text", content, "type", "text"))
		}
		pictures, err := imageParts(images)
		if err != nil {
			return nil, err
		}
		return message.With("content", append(parts, pictures...)), nil
	}
	notes := strings.Join(repeated(imageOmitted, len(images)), "\n")
	if js.Truthy(content) {
		notes = text(content) + "\n\n" + notes
	}
	return message.With("content", notes), nil
}

// modelParts converts what a model answered with several kinds of content.
func (e *engine) modelParts(parts []any) ([]any, error) {
	out := []any{}
	for _, item := range parts {
		part := obj(item)
		if item == nil {
			return nil, errContent
		}
		next := js.Obj("googleThoughtSignature", part.Get("thoughtSignature"))
		switch {
		case part.Get("type") == "text":
			next.Set("text", part.Get("text")).Set("type", "text")
		case part.Get("type") == "image" && e.can("isCanUseVision", true):
			next.Set("image_url", js.Obj("detail", "auto", "url", part.Get("image"))).Set("type", "image_url")
		case part.Get("type") == "image":
			next.Set("text", imageOmitted).Set("type", "text")
		default:
			continue
		}
		out = append(out, next)
	}
	return out, nil
}

func isImageAddress(url string) bool {
	head := js.ToLower(js.Head(url, 11))
	return head == "data:image/" || strings.HasPrefix(head, "http:") || strings.HasPrefix(head, "https:")
}

// withoutImageLinks removes the Markdown links to the given images, which are
// attached instead.
func withoutImageLinks(content string, urls []string) string {
	for _, url := range urls {
		target := "](" + url + ")"
		var b strings.Builder
		at := 0
		for i := 0; i < len(content); {
			start := strings.Index(content[i:], "![")
			if start < 0 {
				break
			}
			start += i
			label := strings.IndexAny(content[start+2:], "]\n")
			if label >= 0 && strings.HasPrefix(content[start+2+label:], target) {
				b.WriteString(content[at:start])
				at = start + 2 + label + len(target)
				i = at
				continue
			}
			i = start + 1
		}
		b.WriteString(content[at:])
		content = b.String()
	}
	return js.Trim(content)
}

var lastingFile = js.MustRegexp(`^https?:\/\/[^\s#()/?]+\/f\/[\w-]+$`, true)

// showImageNote tells the model how to show people the images of a result. It
// does not see where they are stored otherwise. A signed address would be broken
// in the reply later.
func showImageNote(urls []string) string {
	var links []string
	for _, url := range urls {
		if lastingFile.Test(url) {
			links = append(links, "![]("+url+")")
		}
	}
	if links == nil {
		return ""
	}
	return "[To show people this result's image, copy into your reply: " + strings.Join(links, " ") + "]"
}

func (e *engine) toolContent(message object) (object, error) {
	vision := e.can("isCanUseVision", true)
	var urls, references, unsupported []string
	var shown []any
	for i, item := range list(obj(message.Get("pluginState")).Get("images")) {
		image := obj(item)
		url, ok := isString(image.Get("url"))
		if !ok || !isImageAddress(url) {
			continue
		}
		urls = append(urls, url)
		kind, _ := isString(image.Get("mediaType"))
		if !vision || mediaType(kind) == "image/avif" {
			note := imageOmitted
			if js.Truthy(message.Get("id")) && strings.HasPrefix(js.ToLower(js.Head(url, 4)), "http") {
				note = "[image omitted: native vision is not supported. Media ref: " + mediaRef(message.Get("id"), "image", i) + ". Do not infer or describe the image. Use an available visual-analysis tool with this ref before answering.]"
			}
			references = append(references, note)
			continue
		}
		if kind := unsupportedImage(image.Get("mediaType"), url); kind != "" {
			unsupported = append(unsupported, unsupportedNote(kind))
			continue
		}
		part, err := imagePart(url)
		if err != nil {
			part = textPart(imageUnavailable)
		}
		shown = append(shown, part)
	}
	if urls == nil {
		return message, nil
	}
	body := withoutImageLinks(contentText(message.Get("content")), urls)
	body = addParagraph(body, strings.Join(references, "\n"))
	body = addParagraph(body, strings.Join(unsupported, "\n"))
	body = addParagraph(body, showImageNote(urls))
	if shown == nil {
		return message.With("content", body), nil
	}
	if body != "" {
		shown = append([]any{textPart(body)}, shown...)
	}
	return message.With("content", shown), nil
}
