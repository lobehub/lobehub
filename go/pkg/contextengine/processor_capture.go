package contextengine

import (
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// Port of packages/context-engine/src/processors/ScreenCaptureWindow.ts and
// staleScreenCapture.ts.

const (
	computerUse = "builtin-computer-use"

	// One or two captures stay attached. ScreenCaptureWindow.ts has the
	// costs behind these.
	keepRecentCaptures   = 1
	captureTrimBatchSize = 2
	trimmedCapturePrefix = "[screen capture trimmed"
)

// staleScreenCapture is what an old screen capture is trimmed to, or "" for
// any other result.
func staleScreenCapture(identifier any, message object) string {
	if identifier != computerUse || imageCount(message) == 0 {
		return ""
	}
	earlier := ""
	for _, artifact := range list(obj(obj(message.Get("pluginState")).Get("output")).Get("artifacts")) {
		if path, ok := obj(artifact).Get("file_path").(string); ok {
			earlier = " The earlier image is still at " + path + "."
			break
		}
	}
	return trimmedCapturePrefix + " — the screen may have changed since. Capture again if you need the current screen." + earlier + "]"
}

// isScreenCapture is a capture, still attached or already trimmed.
func isScreenCapture(identifier any, message object) bool {
	if identifier != computerUse || js.Truthy(message.Get("pluginError")) {
		return false
	}
	if imageCount(message) > 0 {
		return true
	}
	content, ok := isString(message.Get("content"))
	return ok && strings.HasPrefix(content, trimmedCapturePrefix)
}

// windowScreenCaptures is ScreenCaptureWindowProcessor: only the newest
// captures keep their images, and the cut moves in batches so the cached
// prefix is written again only once every few captures.
func (e *engine) windowScreenCaptures(s *state) *state {
	if e.params.staleTrim == false {
		return s
	}
	var indexes []int
	for i, item := range s.messages {
		message := obj(item)
		if role(message) == "tool" && isScreenCapture(obj(message.Get("plugin")).Get("identifier"), message) {
			indexes = append(indexes, i)
		}
	}
	if len(indexes) == 0 {
		return s
	}
	cut := 0
	if len(indexes) > keepRecentCaptures {
		cut = (len(indexes) - keepRecentCaptures) / captureTrimBatchSize * captureTrimBatchSize
	}
	replacements := map[int]string{}
	for _, index := range indexes[:cut] {
		message := obj(s.messages[index])
		if placeholder := staleScreenCapture(obj(message.Get("plugin")).Get("identifier"), message); placeholder != "" {
			replacements[index] = placeholder
		}
	}
	attached := 0
	for _, index := range indexes[cut:] {
		if imageCount(obj(s.messages[index])) > 0 {
			attached++
		}
	}
	s = s.clone()
	for index, content := range replacements {
		message := obj(s.messages[index])
		s.messages[index] = message.With("content", content, "pluginState", obj(message.Get("pluginState")).With("images", js.Undefined))
	}
	s.metadata.Set("screenCaptureWindow", js.Obj("attachedCaptures", float64(attached), "captures", float64(len(indexes)), "trimmedMessages", float64(len(replacements))))
	return s
}
