package agentruntime

import (
	"regexp"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
)

const (
	failureNoteLimit = 3  // the same failure in a row, then the model is told
	failureStopLimit = 20 // the same, while no other call succeeds, ends the run
	mostErrorUnits   = 200
)

// ToolOutcome is what a call of a step came to. Error is the ErrorOf its
// result, and empty for a call that succeeded.
type ToolOutcome struct {
	Call    *js.Object
	Success bool
	Error   string
	// Conflict is the ConflictOf the result.
	Conflict []string
}

var digits = regexp.MustCompile(`[0-9]+`)

// ErrorOf is the error of a failed result as LimitCalls compares it. "changed
// since version 3097" and "… 3100" are the same failure.
func ErrorOf(result *js.Object) string {
	text, _ := get(result, "error", "message").(string)
	if text == "" {
		text, _ = result.Get("error").(string)
	}
	if text == "" {
		content, ok := result.Get("content").(string)
		if !ok {
			content = string(js.Stringify(coalesce(result.Get("content"), nil)))
		}
		text = content
	}
	text = strings.Join(strings.FieldsFunc(digits.ReplaceAllString(text, "#"), js.IsSpace), " ")
	return js.Slice(text, 0, mostErrorUnits)
}

// NoteFailure tells the model when a failed result repeats the error its API
// had before. The guard is the one the step began with.
func NoteFailure(guard, call, result *js.Object) *js.Object {
	previous := streakOf(guard, call)
	if js.Truthy(result.Get("success")) || previous == nil || previous.Get("error") != ErrorOf(result) {
		return result
	}
	count := number(previous.Get("count")) + 1
	if count < failureNoteLimit {
		return result
	}
	note := text("[Repeated failure] ", call.Get("apiName"), " has now failed ", count, " times in a row with this same error. Calling it again the same way will fail again. Re-read the error and the parameter descriptions of this tool, then change what causes it: correct or leave out the argument the error is about, or use a different tool. If neither is possible, stop and tell the user what is blocking you.")
	if content, _ := result.Get("content").(string); content != "" {
		note = content + "\n\n" + note
	}
	return result.With("content", note)
}

// CountFailures adds the outcomes of one step to the guard. An API counts once
// for a step, and not at all when one of its calls succeeded. Arguments that a
// tool refused together are remembered for LimitCalls.
func CountFailures(guard *js.Object, step []ToolOutcome) *js.Object {
	return rememberConflicts(countStreaks(guard, step), step)
}

func countStreaks(guard *js.Object, step []ToolOutcome) *js.Object {
	if len(step) == 0 {
		return guard
	}
	streaks := js.AsObject(guard.Get("errorStreaks")).Clone()
	succeeded, failed := map[string]bool{}, js.Obj()
	for _, one := range step {
		if one.Success {
			succeeded[apiKey(one.Call)] = true
		} else {
			failed.Set(apiKey(one.Call), one.Error)
		}
	}
	for key := range succeeded {
		streaks = streaks.Without(key)
	}
	if len(succeeded) > 0 {
		for key, streak := range streaks.Clone().All() {
			streaks.Set(key, js.AsObject(streak).With("uninterrupted", 0.0))
		}
	}
	for key, message := range failed.All() {
		if succeeded[key] {
			continue
		}
		count, uninterrupted := 1.0, 1.0
		if previous := js.AsObject(streaks.Get(key)); previous != nil && previous.Get("error") == message {
			count += number(previous.Get("count"))
			if len(succeeded) == 0 {
				uninterrupted += number(previous.Get("uninterrupted"))
			}
		}
		streaks.Set(key, js.Obj("count", count, "error", message, "uninterrupted", uninterrupted))
	}
	switch {
	case streaks.Len() > 0 && guard == nil:
		return js.Obj("counts", js.Obj(), "errorStreaks", streaks)
	case streaks.Len() > 0:
		return guard.With("errorStreaks", streaks)
	case !js.Truthy(guard.Get("errorStreaks")):
		return guard
	}
	return guard.Without("errorStreaks")
}

// stuck explains the end of a run when every call of a reply goes to an API
// that kept failing the same way. It is empty for a reply that tries something
// else as well.
func stuck(guard *js.Object, calls []any) string {
	for _, call := range calls {
		if number(streakOf(guard, js.AsObject(call)).Get("uninterrupted")) < failureStopLimit {
			return ""
		}
	}
	if len(calls) == 0 {
		return ""
	}
	first := js.AsObject(calls[0])
	return text("Stopped after ", first.Get("apiName"), " failed ", streakOf(guard, first).Get("uninterrupted"), " times in a row with the same error.")
}

func streakOf(guard, call *js.Object) *js.Object {
	return js.AsObject(get(guard, "errorStreaks", apiKey(call)))
}

func apiKey(call *js.Object) string {
	return string(js.Stringify([]any{call.Get("identifier"), call.Get("apiName")}))
}
