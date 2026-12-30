package agentruntime

import (
	"regexp"
	"slices"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
)

const (
	failureNoteLimit           = 3  // the same failure in a row, then the model is told
	variedFailureNoteLimit     = 5  // consecutive varied failures of one API before soft guidance
	failureStopLimit           = 20 // failures in a row with no novel progress ends the run
	noopNoteLimit              = 3  // explicit no-ops in a row before soft guidance
	noopStopLimit              = 6  // explicit no-ops in a row with no novel progress ends the run
	mostErrorUnits             = 200
	maxRecentSuccessSignatures = 32
	maxRecentHashesPerSig      = 6
)

// ToolOutcome is what a call of a step came to. Error is the ErrorOf a failed
// result; Noop is the NoopOf an explicit no-op success; ResultHash is the
// ResultHashOf a real (non-noop) success.
type ToolOutcome struct {
	Call       *js.Object
	Success    bool
	Error      string
	Noop       string
	ResultHash string
}

var (
	uuidPattern                = regexp.MustCompile(`(?i)\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b`)
	isoTimestampPattern        = regexp.MustCompile(`\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?`)
	digits                     = regexp.MustCompile(`[0-9]+`)
	activatedSuccessPattern    = js.MustRegexp(`successfully activated`, true)
	activateNoopHeadingPattern = js.MustRegexp(`(?:^|\n)\s*(?:Already active|Not found|Not available):`, true)
	alreadyActivePattern       = js.MustRegexp(`Already active:`, true)
	artboardNoopPattern        = js.MustRegexp(`Changed:\s*nothing\.?\s*$`, true)
)

// ErrorOf is the error of a failed result as LimitCalls compares it. Volatile
// tokens (UUIDs, ISO timestamps, numbers) are masked so "changed since version
// 3097" and "… 3100" normalize to the same failure.
func ErrorOf(result *js.Object) string {
	errObj := js.AsObject(result.Get("error"))
	message, _ := errObj.Get("message").(string)
	tag, _ := errObj.Get("code").(string)
	if tag == "" {
		tag, _ = errObj.Get("type").(string)
	}
	var contentText string
	if s, ok := result.Get("content").(string); ok {
		contentText = js.Trim(s)
	}

	var source string
	switch {
	case message != "":
		source = message
	case tag != "" && contentText != "":
		source = tag + ": " + contentText
	case tag != "":
		source = tag
	default:
		if s, _ := result.Get("error").(string); s != "" {
			source = s
		} else if s, ok := result.Get("content").(string); ok {
			source = s
		} else {
			source = string(js.Stringify(coalesce(result.Get("content"), nil)))
		}
	}

	source = uuidPattern.ReplaceAllString(source, "<id>")
	source = isoTimestampPattern.ReplaceAllString(source, "<ts>")
	source = digits.ReplaceAllString(source, "#")
	source = strings.Join(strings.FieldsFunc(source, js.IsSpace), " ")
	return js.Slice(source, 0, mostErrorUnits)
}

// NoopOf detects deterministic explicit no-op outcomes on successful tool
// results (e.g. activateTools reporting everything is already active, or
// updateArtboard reporting "Changed: nothing.").
func NoopOf(call, result *js.Object) string {
	if !js.Truthy(result.Get("success")) {
		return ""
	}
	apiName, _ := call.Get("apiName").(string)
	if apiName == "activateTools" {
		state := result.Get("state")
		stateObj := js.AsObject(state)
		_, isArr := js.AsArray(state)
		if stateObj != nil || isArr {
			if stateObj == nil {
				return ""
			}
			activated := len(array(stateObj.Get("activatedTools"))) + len(array(stateObj.Get("activatedSkills")))
			alreadyActive := len(array(stateObj.Get("alreadyActive")))
			unavailable := len(array(stateObj.Get("notFound"))) + len(array(stateObj.Get("notAvailable")))
			if activated == 0 && (alreadyActive > 0 || unavailable > 0) {
				if alreadyActive > 0 {
					return "already_active"
				}
				return "not_available"
			}
			return ""
		}
		if content, ok := result.Get("content").(string); ok &&
			!activatedSuccessPattern.Test(content) &&
			activateNoopHeadingPattern.Test(content) {
			if alreadyActivePattern.Test(content) {
				return "already_active"
			}
			return "not_available"
		}
		return ""
	}
	if apiName == "updateArtboard" {
		if content, ok := result.Get("content").(string); ok && artboardNoopPattern.Test(js.Trim(content)) {
			return "no_changes"
		}
	}
	return ""
}

func buildRepeatedToolErrorNote(apiName any, count float64) string {
	return text("[Repeated failure] ", apiName, " has now failed ", count, " times in a row with this same error. Calling it again the same way will fail again. Re-read the error and the parameter descriptions of this tool, then change what causes it: correct or leave out the argument the error is about, or use a different tool. If neither is possible, stop and tell the user what is blocking you.")
}

func buildVariedToolErrorNote(apiName any, count float64) string {
	return text("[Repeated failures] ", apiName, " has now failed ", count, " turns in a row. Stop retrying variations of the same broken call. Inspect the current state, switch to a different tool or strategy, or explain the blocker to the user.")
}

func buildRepeatedToolNoopNote(apiName any, count float64, reason string) string {
	if apiName == "activateTools" && reason == "already_active" {
		return text("[Repeated no-op] activateTools has reported the requested tools are already active ", count, " times in a row and activated nothing new. Do not call activateTools again for already-active tools: call their APIs directly, or answer with what you have.")
	}
	if apiName == "activateTools" {
		return text("[Repeated no-op] activateTools found no available tools to activate ", count, " times in a row. Do not keep retrying unavailable tool identifiers; continue with the tools already available or tell the user what is missing.")
	}
	return text("[Repeated no-op] ", apiName, " succeeded with no effect (", reason, ") ", count, " times in a row. Stop repeating the same no-op call; inspect the current state, change what you pass, or finish with what you have.")
}

func withAppendedNote(result *js.Object, note string) *js.Object {
	if content, _ := result.Get("content").(string); content != "" {
		note = content + "\n\n" + note
	}
	return result.With("content", note)
}

// NoteFailure tells the model when a result repeats the API's previous error
// (same or varied) or repeats an explicit no-op. The guard is the one the step
// began with.
func NoteFailure(guard, call, result *js.Object) *js.Object {
	key := apiKey(call)
	if js.Truthy(result.Get("success")) {
		reason := NoopOf(call, result)
		if reason == "" {
			return result
		}
		previous := js.AsObject(get(guard, "noopStreaks", key))
		count := number(previous.Get("count")) + 1
		if count < noopNoteLimit {
			return result
		}
		return withAppendedNote(result, buildRepeatedToolNoopNote(call.Get("apiName"), count, reason))
	}

	previous := js.AsObject(get(guard, "errorStreaks", key))
	if previous == nil {
		return result
	}
	normalized := ErrorOf(result)
	if previous.Get("error") == normalized {
		count := number(previous.Get("count")) + 1
		if count < failureNoteLimit {
			return result
		}
		return withAppendedNote(result, buildRepeatedToolErrorNote(call.Get("apiName"), count))
	}
	anyCount := number(coalesce(previous.Get("anyCount"), previous.Get("count"))) + 1
	if anyCount < variedFailureNoteLimit {
		return result
	}
	return withAppendedNote(result, buildVariedToolErrorNote(call.Get("apiName"), anyCount))
}

func recordRecentSuccess(recent, staleResults, call *js.Object, hash string) bool {
	sig := resultKey(call)
	existing := array(recent.Get(sig))
	staleEntry := js.AsObject(staleResults.Get(sig))
	seenInStale := staleEntry != nil && (staleEntry.Get("hash") == hash || slices.Contains(array(staleEntry.Get("seen")), any(hash)))
	isNovel := !slices.Contains(existing, any(hash)) && !seenInStale

	filtered := make([]any, 0, len(existing)+1)
	for _, item := range existing {
		if item != hash {
			filtered = append(filtered, item)
		}
	}
	filtered = append(filtered, hash)
	if len(filtered) > maxRecentHashesPerSig {
		filtered = filtered[len(filtered)-maxRecentHashesPerSig:]
	}
	recent.Delete(sig)
	recent.Set(sig, filtered)
	for recent.Len() > maxRecentSuccessSignatures {
		for oldest := range recent.All() {
			recent.Delete(oldest)
			break
		}
	}
	return isNovel
}

// CountFailures folds one step's outcomes into error & no-op streaks.
// Interleaved calls to other tools reset uninterrupted counters only when they
// produce novel progress (a non-noop result hash not seen before).
func CountFailures(guard *js.Object, step []ToolOutcome) *js.Object {
	if len(step) == 0 {
		return guard
	}
	streaks := js.AsObject(guard.Get("errorStreaks")).Clone()
	noopStreaks := js.AsObject(guard.Get("noopStreaks")).Clone()
	recentSuccessHashes := js.AsObject(guard.Get("recentSuccessHashes")).Clone()
	staleResults := js.AsObject(guard.Get("staleResults"))

	realSucceeded := map[string]bool{}
	type noopEntry struct {
		apiName any
		reason  string
	}
	type failEntry struct {
		apiName any
		errText string
	}
	noopOrder := []string{}
	noops := map[string]noopEntry{}
	failOrder := []string{}
	failed := map[string]failEntry{}
	madeNovelProgress := false

	for _, one := range step {
		key := apiKey(one.Call)
		if one.Success {
			if one.Noop != "" {
				if _, exists := noops[key]; !exists {
					noopOrder = append(noopOrder, key)
				}
				noops[key] = noopEntry{apiName: one.Call.Get("apiName"), reason: one.Noop}
			} else {
				realSucceeded[key] = true
				if recordRecentSuccess(recentSuccessHashes, staleResults, one.Call, one.ResultHash) {
					madeNovelProgress = true
				}
			}
		} else {
			if _, exists := failed[key]; !exists {
				failOrder = append(failOrder, key)
			}
			failed[key] = failEntry{apiName: one.Call.Get("apiName"), errText: one.Error}
		}
	}

	for key := range realSucceeded {
		streaks.Delete(key)
		noopStreaks.Delete(key)
	}

	if madeNovelProgress {
		for key, streak := range streaks.Clone().All() {
			next := js.AsObject(streak).Clone()
			if !js.IsUndefined(next.Get("anyUninterrupted")) {
				next.Set("anyUninterrupted", 0.0)
			}
			next.Set("uninterrupted", 0.0)
			streaks.Set(key, next)
		}
		for key, noop := range noopStreaks.Clone().All() {
			noopStreaks.Set(key, js.AsObject(noop).With("uninterrupted", 0.0))
		}
	}

	var pendingGuidance *js.Object

	for _, key := range failOrder {
		if realSucceeded[key] {
			continue
		}
		noopStreaks.Delete(key)
		entry := failed[key]
		previous := js.AsObject(streaks.Get(key))
		repeated := previous != nil && previous.Get("error") == entry.errText
		count := 1.0
		if repeated {
			count = number(previous.Get("count")) + 1
		}
		uninterrupted := 1.0
		if repeated && !madeNovelProgress {
			uninterrupted = number(previous.Get("uninterrupted")) + 1
		}
		anyCount := number(coalesce(previous.Get("anyCount"), previous.Get("count"))) + 1
		anyUninterrupted := 1.0
		if !madeNovelProgress {
			anyUninterrupted = number(coalesce(previous.Get("anyUninterrupted"), previous.Get("uninterrupted"))) + 1
		}

		streaks.Set(key, js.Obj(
			"anyCount", anyCount,
			"anyUninterrupted", anyUninterrupted,
			"count", count,
			"error", entry.errText,
			"uninterrupted", uninterrupted,
		))

		if pendingGuidance == nil && count >= failureNoteLimit {
			pendingGuidance = js.Obj(
				"kind", "error_streak",
				"message", buildRepeatedToolErrorNote(entry.apiName, count),
				"toolName", entry.apiName,
			)
		} else if pendingGuidance == nil && anyCount >= variedFailureNoteLimit {
			pendingGuidance = js.Obj(
				"kind", "error_streak",
				"message", buildVariedToolErrorNote(entry.apiName, anyCount),
				"toolName", entry.apiName,
			)
		}
	}

	for _, key := range noopOrder {
		if realSucceeded[key] {
			continue
		}
		if _, isFailed := failed[key]; isFailed {
			continue
		}
		streaks.Delete(key)
		entry := noops[key]
		previous := js.AsObject(noopStreaks.Get(key))
		count := number(previous.Get("count")) + 1
		uninterrupted := 1.0
		if !madeNovelProgress {
			uninterrupted = number(previous.Get("uninterrupted")) + 1
		}
		noopStreaks.Set(key, js.Obj("count", count, "reason", entry.reason, "uninterrupted", uninterrupted))

		if pendingGuidance == nil && count >= noopNoteLimit {
			pendingGuidance = js.Obj(
				"kind", "noop_loop",
				"message", buildRepeatedToolNoopNote(entry.apiName, count, entry.reason),
				"toolName", entry.apiName,
			)
		}
	}

	hasErrorStreaks := streaks.Len() > 0
	hasNoopStreaks := noopStreaks.Len() > 0
	hasActiveStreaks := hasErrorStreaks || hasNoopStreaks
	hasRecentSuccess := hasActiveStreaks && recentSuccessHashes.Len() > 0

	var effectiveGuidance *js.Object
	if pendingGuidance != nil {
		effectiveGuidance = pendingGuidance
	} else if prev := js.AsObject(guard.Get("pendingGuidance")); prev != nil {
		kind := prev.Get("kind")
		if kind == "compaction_thrash" || (!madeNovelProgress && kind == "stale_result") {
			effectiveGuidance = prev
		}
	}

	if guard == nil && !hasErrorStreaks && !hasNoopStreaks && effectiveGuidance == nil {
		return nil
	}

	next := guard.Clone()
	if !next.Has("counts") || js.Nullish(next.Get("counts")) {
		next.Set("counts", js.Obj())
	}
	if hasErrorStreaks {
		next.Set("errorStreaks", streaks)
	} else {
		next.Delete("errorStreaks")
	}
	if hasNoopStreaks {
		next.Set("noopStreaks", noopStreaks)
	} else {
		next.Delete("noopStreaks")
	}
	if hasRecentSuccess {
		next.Set("recentSuccessHashes", recentSuccessHashes)
	} else {
		next.Delete("recentSuccessHashes")
	}
	if effectiveGuidance != nil {
		next.Set("pendingGuidance", effectiveGuidance)
	} else {
		next.Delete("pendingGuidance")
	}
	return next
}

func apiNameFromKey(key string) string {
	parsed, err := js.Parse(key)
	if err != nil {
		return key
	}
	if pair, ok := js.AsArray(parsed); ok && len(pair) >= 2 {
		if name, ok := pair[1].(string); ok {
			return name
		}
	}
	return key
}

// RefreshRepeatGuardAfterCompaction carries active error and no-op streak
// awareness across context compression as a compact pendingGuidance reminder
// and clears recentSuccessHashes so one post-compaction re-read counts as
// novel.
func RefreshRepeatGuardAfterCompaction(guard *js.Object) *js.Object {
	if guard == nil {
		return nil
	}
	var lines []string
	var toolNames []string
	for key, raw := range js.AsObject(guard.Get("errorStreaks")).All() {
		streak := js.AsObject(raw)
		count := number(streak.Get("count"))
		anyCount := number(coalesce(streak.Get("anyCount"), streak.Get("count")))
		if count < 2 && anyCount < 3 {
			continue
		}
		apiName := apiNameFromKey(key)
		toolNames = append(toolNames, apiName)
		lines = append(lines, text("- ", apiName, ": failed ", anyCount, " turns in a row (latest error: ", streak.Get("error"), ")"))
	}
	for key, raw := range js.AsObject(guard.Get("noopStreaks")).All() {
		noop := js.AsObject(raw)
		count := number(noop.Get("count"))
		if count < 2 {
			continue
		}
		apiName := apiNameFromKey(key)
		toolNames = append(toolNames, apiName)
		lines = append(lines, text("- ", apiName, ": repeated no-op (", noop.Get("reason"), ") ", count, " turns in a row"))
	}
	next := guard.Clone()
	next.Set("compactions", number(guard.Get("compactions"))+1)
	next.Delete("recentSuccessHashes")
	if len(lines) > 0 {
		next.Set("pendingGuidance", js.Obj(
			"kind", "compaction_memory",
			"message", "[Loop guard — post-compaction reminder] Earlier history was summarized. Do not repeat these already-failing or no-op tool paths without changing your strategy:\n"+strings.Join(lines, "\n"),
			"toolName", strings.Join(toolNames, ","),
		))
	}
	return next
}

type stuckFailure struct {
	identifier any
	apiName    any
	count      float64
	sameError  bool
}

type stuckNoopInfo struct {
	identifier any
	apiName    any
	count      float64
	reason     any
}

// stuck reports when at least one call targets an API at the error stop limit
// and every other call in the turn is either also at the stop limit or already
// a known visible stale repeat.
func stuck(guard *js.Object, calls []any, results *resultHistory) *stuckFailure {
	if len(calls) == 0 {
		return nil
	}
	var first *stuckFailure
	for _, item := range calls {
		call := js.AsObject(item)
		streak := streakOf(guard, call)
		var info *stuckFailure
		if streak != nil {
			if u := number(streak.Get("uninterrupted")); u >= failureStopLimit {
				info = &stuckFailure{identifier: call.Get("identifier"), apiName: call.Get("apiName"), count: u, sameError: true}
			} else if au := number(streak.Get("anyUninterrupted")); au >= failureStopLimit {
				info = &stuckFailure{identifier: call.Get("identifier"), apiName: call.Get("apiName"), count: au, sameError: false}
			}
		}
		if info != nil {
			if first == nil {
				first = info
			}
			continue
		}
		if !results.isKnownStale(call) {
			return nil
		}
	}
	return first
}

// stuckNoop reports when at least one call targets an API at the explicit
// no-op stop limit and every other call in the turn is either also at the stop
// limit or already a known visible stale repeat.
func stuckNoop(guard *js.Object, calls []any, results *resultHistory) *stuckNoopInfo {
	if len(calls) == 0 {
		return nil
	}
	var first *stuckNoopInfo
	for _, item := range calls {
		call := js.AsObject(item)
		noop := js.AsObject(get(guard, "noopStreaks", apiKey(call)))
		if noop != nil {
			if u := number(noop.Get("uninterrupted")); u >= noopStopLimit {
				if first == nil {
					first = &stuckNoopInfo{
						identifier: call.Get("identifier"),
						apiName:    call.Get("apiName"),
						count:      u,
						reason:     noop.Get("reason"),
					}
				}
				continue
			}
		}
		if !results.isKnownStale(call) {
			return nil
		}
	}
	return first
}

func streakOf(guard, call *js.Object) *js.Object {
	return js.AsObject(get(guard, "errorStreaks", apiKey(call)))
}

func apiKey(call *js.Object) string {
	return string(js.Stringify([]any{call.Get("identifier"), call.Get("apiName")}))
}
