package contextengine

import (
	"fmt"
	"math"

	"github.com/lobehub/lobehub/go/agent/js"
)

const progressInterval = 5 * 60_000

// ProgressReminder is channelProgressReminder: it tells a run in a Channel that
// the person has heard nothing from it for a while, or is nil. A model sees no
// clock while it works. The minutes move in steps, which keeps the text in the
// prompt cache between them.
func ProgressReminder(manifest object, messages []any, now float64, startedAt any) object {
	if !postsProgress(manifest) {
		return nil
	}
	start := givenTime(startedAt)
	if start == 0 {
		return nil
	}
	intervals := math.Floor((now - max(start, lastProgress(messages))) / progressInterval)
	if intervals < 1 {
		return nil
	}
	text := fmt.Sprintf(`The person has heard nothing from you for over %d minutes. In this turn, call postMessage with progress "update", alone or next to your other calls: one or two lines, in their language. If a step is stuck, say what is stuck and what you are trying instead, as they may know a shortcut; otherwise say what you have found so far. Then go on with the work. Skip it only when this turn is your final answer.`, int(intervals)*5)
	return js.Obj("content", js.Obj("text", text, "type", "text"), "placement", "virtual_tail", "wrapper", js.Obj("tag", "progress_reminder"))
}

func postsProgress(manifest object) bool {
	for _, item := range list(manifest.Get("api")) {
		if api := obj(item); api.Get("name") == "postMessage" {
			return js.Truthy(obj(obj(api.Get("parameters")).Get("properties")).Get("progress"))
		}
	}
	return false
}

// lastProgress is when the run last posted an update, 0 for never. One that was
// refused counts too.
func lastProgress(messages []any) float64 {
	latest := 0.0
	for _, item := range messages {
		message := obj(item)
		if role(message) == "tool" && isProgressPost(obj(message.Get("plugin"))) {
			latest = max(latest, givenTime(message.Get("createdAt")))
		}
		for _, item := range list(message.Get("children")) {
			child := obj(item)
			for _, item := range list(child.Get("tools")) {
				tool := obj(item)
				if !js.Truthy(tool.Get("result")) || !isProgressPost(tool) {
					continue
				}
				at := obj(tool.Get("result")).Get("createdAt")
				if js.Nullish(at) {
					at = child.Get("createdAt")
				}
				latest = max(latest, givenTime(at))
			}
		}
	}
	return latest
}

func isProgressPost(call object) bool {
	if call.Get("identifier") != "lobe-channel" || call.Get("apiName") != "postMessage" {
		return false
	}
	arguments, err := js.Parse(js.AsString(call.Get("arguments")))
	return err == nil && js.Truthy(obj(arguments).Get("progress"))
}

// givenTime is 0 for a time that is missing or not one.
func givenTime(value any) float64 {
	if !js.Truthy(value) {
		return 0
	}
	if at := toMillis(value); !math.IsNaN(at) {
		return at
	}
	return 0
}
