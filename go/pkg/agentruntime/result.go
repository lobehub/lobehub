package agentruntime

import (
	"github.com/lobehub/lobehub/go/pkg/js"
)

// AbortedText fills the row of a call that the user stopped.
const AbortedText = "Tool execution was aborted by user."

// IsBlocked reports a tool result that was refused before the tool ran.
func IsBlocked(result *js.Object) bool {
	state := js.AsObject(result.Get("state"))
	return state.Get("type") == "blocked" && state.Get("phase") != "afterToolCall"
}

// ResultMetadata is what a tool row remembers about its result.
func ResultMetadata(result *js.Object) *js.Object {
	metadata := js.Obj(
		"toolExecutionTimeMs", coalesce(result.Get("executionTime"), 0.0),
		"toolResultStop", coalesce(result.Get("stop"), false),
		"toolResultSuccess", result.Get("success"),
	)
	if work := result.Get("workRegistration"); js.Truthy(work) {
		metadata.Set("toolWorkRegistration", work)
	}
	return metadata
}

// RefusedResult is the result of a call that a StepReject answers, and its row,
// which remembers less than one of a call that was made.
func RefusedResult(step Step, call *js.Object) (result, row *js.Object) {
	content, ok := step.TextByCall[js.String(call.Get("id"))]
	if !ok {
		content = step.Text
	}
	result = js.Obj("content", content, "error", step.Reason, "executionTime", 0.0, "state", js.Obj("reason", step.Reason, "type", "blocked"), "success", false)
	return result, ToolRow(call, result, true).Set("metadata", js.Obj("toolExecutionTimeMs", 0.0))
}

// NotedReply is the text of a reply with the note of a step after it. A reply
// stored as parts keeps its own text, and ok is false.
func NotedReply(reply *js.Object, note string) (content string, ok bool) {
	if note == "" || js.Truthy(get(reply, "metadata", "isMultimodal")) {
		return "", false
	}
	if own := reply.Get("content"); js.Truthy(own) {
		return js.String(own) + "\n\n" + note, true
	}
	return note, true
}

// ToolRow is how a result is stored in the row of its call. Refused marks a
// result that a hook rejected after the tool ran.
func ToolRow(call, result *js.Object, refused bool) *js.Object {
	row := js.Obj("content", result.Get("content"), "metadata", ResultMetadata(result), "plugin", call, "pluginError", coalesce(result.Get("error"), nil))
	if refused || IsBlocked(result) {
		row.Set("pluginIntervention", js.Obj("rejectedReason", get(result, "state", "reason"), "status", "rejected"))
	}
	return row.Set("pluginState", result.Get("state")).Set("role", "tool").Set("tool_call_id", call.Get("id"))
}

// AbortedRow is the row of a call that the user stopped.
func AbortedRow(call *js.Object) *js.Object {
	return js.Obj("content", AbortedText, "plugin", call, "pluginIntervention", js.Obj("status", "aborted"), "role", "tool", "tool_call_id", call.Get("id"))
}

// EventResult is a result as events show it, without the content of a skill.
func EventResult(result *js.Object) *js.Object {
	work := js.AsObject(result.Get("workRegistration"))
	if work.Get("type") != "skill" {
		return result
	}
	return result.With("workRegistration", work.With("args", js.Undefined, "data", nil))
}
