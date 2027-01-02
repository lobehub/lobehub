package agentruntime

import (
	"regexp"
	"slices"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
)

const (
	failureNoteLimit        = 3  // the same failure in a row, then the model is told
	varyingFailureNoteLimit = 5  // varying failures of one API in a row, then the model is told
	failureStopLimit        = 20 // failures in a row with no novel progress ends the run
	noopNoteLimit           = 3  // repeated no-op results in a row, then the model is told
	noopStopLimit           = 6  // repeated no-op results with no novel progress ends the run
	mostErrorUnits          = 200
)

// ToolOutcome is what a call of a step came to. Error is the ErrorOf its
// result, and empty for a call that succeeded.
type ToolOutcome struct {
	Call         *js.Object
	Content      any
	Error        string
	RepeatSignal *js.Object
	State        *js.Object
	Success      bool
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

func appendNote(result *js.Object, note string) *js.Object {
	if content, _ := result.Get("content").(string); content != "" {
		note = content + "\n\n" + note
	}
	return result.With("content", note)
}

// NoteFailure tells the model when a call repeats the same error, fails
// repeatedly across varying errors, or succeeds repeatedly with effect="noop".
func NoteFailure(guard, call, result *js.Object) *js.Object {
	if js.Truthy(result.Get("success")) {
		sig := readRepeatSignal(js.AsObject(result.Get("state")), js.AsObject(result.Get("repeatSignal")))
		if sig == nil || sig.effect != "noop" {
			return result
		}
		previous := noopStreakOf(guard, call)
		count := number(previous.Get("count")) + 1
		if count < noopNoteLimit {
			return result
		}
		hint := sig.hint
		if hint == "" && previous != nil {
			hint, _ = previous.Get("hint").(string)
		}
		hintSuffix := ""
		if hint != "" {
			hintSuffix = " " + hint
		}
		note := text("[Repeated no-op] ", call.Get("apiName"), " has now succeeded ", count, " times in a row without changing anything.", hintSuffix, " Do not call it again with the same intent: move on to the next step or answer now with what you already have.")
		return appendNote(result, note)
	}

	previous := streakOf(guard, call)
	if previous == nil {
		return result
	}
	if previous.Get("error") == ErrorOf(result) {
		count := number(previous.Get("count")) + 1
		if count >= failureNoteLimit {
			note := text("[Repeated failure] ", call.Get("apiName"), " has now failed ", count, " times in a row with this same error. Calling it again the same way will fail again. Re-read the error and the parameter descriptions of this tool, then change what causes it: correct or leave out the argument the error is about, or use a different tool. If neither is possible, stop and tell the user what is blocking you.")
			return appendNote(result, note)
		}
	}
	anyCount := number(previous.Get("anyCount"))
	if anyCount == 0 {
		anyCount = number(previous.Get("count"))
	}
	anyCount++
	if anyCount < varyingFailureNoteLimit {
		return result
	}
	note := text("[Repeated failure] ", call.Get("apiName"), " has now failed ", anyCount, " times in a row across different errors. Re-read its parameter descriptions and inspect the current state before retrying, or use a different approach. If blocked, stop and tell the user.")
	return appendNote(result, note)
}

func isKnownStaleResult(guard, call *js.Object, content any, state *js.Object, sig *repeatSignal) bool {
	staleResults := js.AsObject(guard.Get("staleResults"))
	if staleResults == nil {
		return false
	}
	if _, ok := call.Get("arguments").(string); !ok {
		return false
	}
	sigKey := resultKey(call)
	if sig != nil && sig.actionKey != "" {
		sigKey = actionKeySignature(call, sig.actionKey)
	}
	entry := js.AsObject(staleResults.Get(sigKey))
	if entry == nil {
		return false
	}
	hashInput := content
	if sig != nil && sig.resultKey != "" {
		hashInput = sig.resultKey
	}
	hash := hashResultContent(hashInput, resultImageUrls(state))
	seen := array(entry.Get("seen"))
	if len(seen) == 0 {
		seen = []any{entry.Get("hash")}
	}
	return slices.Contains(seen, any(hash))
}

// CountFailures adds the outcomes of one step to the guard. An API counts once
// for a step, and unrelated streaks' uninterrupted counters reset only when a
// call succeeds with a novel, non-noop result.
func CountFailures(guard *js.Object, step []ToolOutcome) *js.Object {
	if len(step) == 0 {
		return guard
	}
	streaks := js.AsObject(guard.Get("errorStreaks")).Clone()
	noopStreaks := js.AsObject(guard.Get("noopStreaks")).Clone()
	succeeded, progressed := map[string]bool{}, map[string]bool{}
	failed, noops := js.Obj(), js.Obj()
	hasNovelProgress := false

	for _, one := range step {
		key := apiKey(one.Call)
		if one.Success {
			succeeded[key] = true
			sig := readRepeatSignal(one.State, one.RepeatSignal)
			if sig != nil && sig.effect == "noop" {
				noops.Set(key, sig.hint)
			} else {
				progressed[key] = true
				if !isKnownStaleResult(guard, one.Call, one.Content, one.State, sig) {
					hasNovelProgress = true
				}
			}
		} else {
			failed.Set(key, one.Error)
		}
	}

	for key := range succeeded {
		streaks = streaks.Without(key)
	}
	for key := range progressed {
		noopStreaks = noopStreaks.Without(key)
	}

	if hasNovelProgress {
		for key, streak := range streaks.Clone().All() {
			streaks.Set(key, js.AsObject(streak).Without("anyUninterrupted").With("uninterrupted", 0.0))
		}
		for key, streak := range noopStreaks.Clone().All() {
			noopStreaks.Set(key, js.AsObject(streak).With("uninterrupted", 0.0))
		}
	}

	for key, message := range failed.All() {
		if succeeded[key] {
			continue
		}
		previous := js.AsObject(streaks.Get(key))
		repeated := previous != nil && previous.Get("error") == message
		count, uninterrupted := 1.0, 1.0
		if repeated {
			count += number(previous.Get("count"))
			if !hasNovelProgress {
				uninterrupted += number(previous.Get("uninterrupted"))
			}
		}
		anyCount, anyUninterrupted := 1.0, 1.0
		if previous != nil {
			prevAny := number(previous.Get("anyCount"))
			if prevAny == 0 {
				prevAny = number(previous.Get("count"))
			}
			anyCount = prevAny + 1
			if !hasNovelProgress {
				prevAnyUn := number(previous.Get("anyUninterrupted"))
				if prevAnyUn == 0 {
					prevAnyUn = number(previous.Get("uninterrupted"))
				}
				anyUninterrupted = prevAnyUn + 1
			}
		}
		entry := js.Obj()
		if anyCount > count {
			entry.Set("anyCount", anyCount)
		}
		if anyUninterrupted > uninterrupted {
			entry.Set("anyUninterrupted", anyUninterrupted)
		}
		entry.Set("count", count).Set("error", message).Set("uninterrupted", uninterrupted)
		streaks.Set(key, entry)
	}

	for key, rawHint := range noops.All() {
		if progressed[key] {
			continue
		}
		previous := js.AsObject(noopStreaks.Get(key))
		count, uninterrupted := 1.0, 1.0
		if previous != nil {
			count += number(previous.Get("count"))
			if !hasNovelProgress {
				uninterrupted += number(previous.Get("uninterrupted"))
			}
		}
		hint, _ := rawHint.(string)
		if hint == "" && previous != nil {
			hint, _ = previous.Get("hint").(string)
		}
		entry := js.Obj("count", count)
		if hint != "" {
			entry.Set("hint", hint)
		}
		entry.Set("uninterrupted", uninterrupted)
		noopStreaks.Set(key, entry)
	}

	hasErrors, hasNoops := streaks.Len() > 0, noopStreaks.Len() > 0
	if !hasErrors && !hasNoops {
		if !js.Truthy(guard.Get("errorStreaks")) && !js.Truthy(guard.Get("noopStreaks")) {
			return guard
		}
		return guard.Without("errorStreaks", "noopStreaks")
	}

	next := guard.Clone()
	if next == nil {
		next = js.Obj("counts", js.Obj())
	} else if !next.Has("counts") {
		next.Set("counts", js.Obj())
	}
	if hasErrors {
		next.Set("errorStreaks", streaks)
	} else {
		next = next.Without("errorStreaks")
	}
	if hasNoops {
		next.Set("noopStreaks", noopStreaks)
	} else {
		next = next.Without("noopStreaks")
	}
	return next
}

// stuck explains the end of a run when every call of a reply goes to an API
// that kept failing up to the stop limit. It is empty for a reply that tries
// something else as well.
func stuck(guard *js.Object, calls []any) string {
	if len(calls) == 0 {
		return ""
	}
	for _, call := range calls {
		streak := streakOf(guard, js.AsObject(call))
		un := number(streak.Get("uninterrupted"))
		anyUn := number(streak.Get("anyUninterrupted"))
		if anyUn == 0 {
			anyUn = un
		}
		if un < failureStopLimit && anyUn < failureStopLimit {
			return ""
		}
	}
	first := js.AsObject(calls[0])
	streak := streakOf(guard, first)
	if un := number(streak.Get("uninterrupted")); un >= failureStopLimit {
		return text("Stopped after ", first.Get("apiName"), " failed ", un, " times in a row with the same error.")
	}
	anyUn := number(streak.Get("anyUninterrupted"))
	if anyUn == 0 {
		anyUn = number(streak.Get("uninterrupted"))
	}
	return text("Stopped after ", first.Get("apiName"), " failed ", anyUn, " times in a row.")
}

func stuckNoop(guard *js.Object, calls []any) string {
	if len(calls) == 0 {
		return ""
	}
	for _, call := range calls {
		if number(noopStreakOf(guard, js.AsObject(call)).Get("uninterrupted")) < noopStopLimit {
			return ""
		}
	}
	first := js.AsObject(calls[0])
	return text("Stopped after ", first.Get("apiName"), " succeeded ", noopStreakOf(guard, first).Get("uninterrupted"), " times in a row without changing anything.")
}

func streakOf(guard, call *js.Object) *js.Object {
	return js.AsObject(get(guard, "errorStreaks", apiKey(call)))
}

func noopStreakOf(guard, call *js.Object) *js.Object {
	return js.AsObject(get(guard, "noopStreaks", apiKey(call)))
}

func apiKey(call *js.Object) string {
	return string(js.Stringify([]any{call.Get("identifier"), call.Get("apiName")}))
}
