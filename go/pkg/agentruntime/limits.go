package agentruntime

import (
	"fmt"
	"math"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"golang.org/x/text/collate"
	"golang.org/x/text/language"

	"github.com/lobehub/lobehub/go/pkg/js"
)

const (
	// OverLimitReason is stored with a call that LimitCalls refused.
	OverLimitReason = "tool_call_budget_exceeded"
	// StoppedReason is the finish reason of a reply that LimitCalls stopped.
	StoppedReason = "tool_call_repeat_limit"

	repeatLimit               = 20   // the same call, in a row
	burstLimit                = 50   // calls in one reply
	ignoredRefusalLimit       = 2    // replies in a row with refused calls
	compactionRereadStopLimit = 5    // unchanged post-compaction rereads before stopping
	guiStaleStopLimit         = 10   // unchanged GUI-region repeats before stopping
	optimisticStaleStopLimit  = 8    // unchanged optimistic-lock write repeats before stopping
	mostSeenResults           = 20   // different results remembered of a call, the latest
	guiCoordinateBucketPx     = 32.0 // spatial quantization bucket for GUI coordinate jitter
)

var (
	staleGuidanceMilestones            = []float64{2, 5, 9}
	compactionRereadGuidanceMilestones = []float64{3, 4}
	guiStaleGuidanceMilestones         = []float64{3, 6, 9}
	commandLabelArguments              = map[string]bool{
		"description":   true,
		"justification": true,
		"rationale":     true,
		"reasoning":     true,
		"thinking":      true,
		"thought":       true,
	}
	universalMetaArguments = map[string]bool{
		"justification": true,
		"rationale":     true,
		"thinking":      true,
		"thought":       true,
	}
	guiAbsoluteCoordinateKeys = map[string]bool{
		"cx": true, "cy": true,
		"endX": true, "endY": true,
		"fromX": true, "fromY": true,
		"startX": true, "startY": true,
		"toX": true, "toY": true,
		"x": true, "y": true,
	}
	guiSignedDeltaKeys = map[string]bool{
		"deltaX": true, "deltaY": true,
		"dx": true, "dy": true,
		"scrollX": true, "scrollY": true,
	}
	optimisticLockWriteKeys   = []string{"changes", "content", "data", "edits", "ops", "patch", "updates"}
	optimisticLockVersionKeys = map[string]bool{
		"expectedRevision": true,
		"revision":         true,
	}
	guiArgvAbsoluteFlags = map[string]bool{
		"--cx": true, "--cy": true,
		"--end-x": true, "--end-y": true, "--endX": true, "--endY": true,
		"--from-x": true, "--from-y": true, "--fromX": true, "--fromY": true,
		"--start-x": true, "--start-y": true, "--startX": true, "--startY": true,
		"--to-x": true, "--to-y": true, "--toX": true, "--toY": true,
		"--x": true, "--y": true,
	}
	guiArgvSignedDeltaFlags = map[string]bool{
		"--delta-x": true, "--delta-y": true, "--deltaX": true, "--deltaY": true,
		"--dx": true, "--dy": true,
		"--scroll-x": true, "--scroll-y": true, "--scrollX": true, "--scrollY": true,
	}
	guiArgvAbsoluteVerbPattern = regexp.MustCompile(`(?i)(?:^|\.)(?:click|clickPoint|doubleClick|drag|mouseDown|mouseMove|mouseUp|moveTo|rightClick)$`)
	guiArgvDeltaVerbPattern    = regexp.MustCompile(`(?i)(?:^|\.)scroll$`)
	numericTokenPattern        = regexp.MustCompile(`^-?\d+(?:\.\d+)?$`)
	volatileResultJSONKeys     = map[string]bool{
		"durationMs":        true,
		"duration_ms":       true,
		"elapsedMs":         true,
		"elapsed_ms":        true,
		"executionId":       true,
		"executionTime":     true,
		"executionTimeMs":   true,
		"execution_id":      true,
		"execution_time_ms": true,
		"requestId":         true,
		"request_id":        true,
		"runId":             true,
		"run_id":            true,
		"stackIndex":        true,
		"stack_index":       true,
	}
	echoedPointResultKeys = map[string]bool{
		"requestedPoint":  true,
		"requested_point": true,
		"screenPoint":     true,
		"screen_point":    true,
	}
	optimisticRevisionTextPattern = regexp.MustCompile(`(?i)\brevision\s+\d+\b`)
	pollingStatusPattern          = js.MustRegexp(
		`"(?:status|state|phase)"\s*:\s*"(?:building|in_progress|pending|processing|queued|running|starting|waiting)"|\b(?:in_progress|in progress|still running|status:\s*(?:pending|running|queued|processing|in_progress))\b`,
		true,
	)
)

// OverLimit is a call that must not run: its API used up its calls for the
// run, or, when Stale, it keeps returning nothing new.
type OverLimit struct {
	ID    string
	Stale bool
	Limit float64
}

func (o OverLimit) explain(call *js.Object) string {
	api, limit := js.String(call.Get("apiName")), js.String(o.Limit)
	if o.Stale {
		return "Tool call not executed: " + api + " was already called with these same arguments " + limit + " times in a row without returning anything new, and nothing else changed in between. Its results are in the conversation above. Do not call it again with these arguments: use those results, try a different approach, or answer now with what you have."
	}
	return "Tool call rejected: " + api + " has reached its limit of " + limit + " calls in this reply. The call was not executed, and further calls will be rejected too. Do not call it again: answer now with the results you already have, and say plainly if they do not cover the request."
}

// Limits is what LimitCalls decided about the calls of a reply.
type Limits struct {
	// Guard replaces the run's stored counters.
	Guard *js.Object
	// Refused must not run. The run goes on.
	Refused []OverLimit
	// Stop, when not empty, ends the run: it replaces the text of the reply,
	// and none of the calls run.
	Stop string
}

// LimitCalls counts the calls of a reply against the limits of the run. The
// guard is the value it returned last, or nil. Messages are the history the
// model can read. An aborted reply is only counted.
func LimitCalls(calls []any, manifests, guard *js.Object, messages []any, aborted bool) Limits {
	counts, repeated := countRepeats(calls, js.AsObject(guard.Get("counts")))

	apiCalls := js.AsObject(guard.Get("apiCalls")).Clone()
	var refused []OverLimit
	var refusedCalls []*js.Object
	overBudget := map[any]bool{}
	for _, item := range calls {
		call := js.AsObject(item)
		limit, ok := callBudget(call, manifests)
		if !ok {
			continue
		}
		key := apiKey(call)
		used := number(apiCalls.Get(key)) + 1
		if apiCalls.Set(key, used); used > limit {
			refused = append(refused, OverLimit{ID: js.String(call.Get("id")), Limit: limit})
			refusedCalls = append(refusedCalls, call)
			overBudget[call.Get("id")] = true
		}
	}

	type stopCallInfo struct {
		identifier any
		apiName    any
		count      float64
	}
	results := recordResults(guard, messages)
	compactions := number(guard.Get("compactions"))
	pending := []any{}
	stale := map[any]bool{}
	var compactionThrashCall *stopCallInfo
	var compactionThrashGuidance *js.Object
	var guiStaleStopCall *stopCallInfo
	var guiStaleGuidance *js.Object
	var optimisticStaleStopCall *stopCallInfo
	continuesStale := false
	for _, item := range calls {
		call := js.AsObject(item)
		if overBudget[call.Get("id")] {
			continue
		}
		analyzed := analyzeSignatureArguments(js.AsString(call.Get("arguments")))
		sig := shortHash(signature(call.With("arguments", analyzed.normalized)))
		entry := js.AsObject(results.entries.Get(sig))
		visible := results.isVisible(entry)
		isStaleEntry := entry != nil && visible && number(entry.Get("novel")) == results.novel

		if compactions > 0 && entry != nil && !visible {
			projectedRereads := number(entry.Get("rereads")) + 1
			if projectedRereads >= compactionRereadStopLimit {
				if compactionThrashCall == nil {
					compactionThrashCall = &stopCallInfo{
						identifier: call.Get("identifier"),
						apiName:    call.Get("apiName"),
						count:      projectedRereads,
					}
				}
			} else if compactionThrashGuidance == nil && slices.Contains(compactionRereadGuidanceMilestones, projectedRereads) {
				compactionThrashGuidance = buildCompactionThrashGuidance(call, projectedRereads)
			}
		}

		if analyzed.hasGuiCoordinate && entry != nil && visible {
			projectedSame := number(entry.Get("sameCount")) + 1
			if projectedSame >= guiStaleStopLimit {
				if guiStaleStopCall == nil {
					guiStaleStopCall = &stopCallInfo{
						identifier: call.Get("identifier"),
						apiName:    call.Get("apiName"),
						count:      projectedSame,
					}
				}
			} else if guiStaleGuidance == nil && slices.Contains(guiStaleGuidanceMilestones, projectedSame) {
				guiStaleGuidance = buildGuiStaleToolGuidance(call, projectedSame+1)
			}
		}

		if analyzed.hasOptimisticRevision && isStaleEntry && number(entry.Get("stale"))+1 >= optimisticStaleStopLimit {
			if optimisticStaleStopCall == nil {
				optimisticStaleStopCall = &stopCallInfo{
					identifier: call.Get("identifier"),
					apiName:    call.Get("apiName"),
					count:      number(entry.Get("stale")) + 1,
				}
			}
		}

		if results.guidance != nil && (sig == results.guidanceSig || (isStaleEntry && number(entry.Get("stale")) >= 1)) {
			continuesStale = true
		}
		if isStaleEntry && number(entry.Get("stale"))+1 >= repeatLimit {
			refused = append(refused, OverLimit{ID: js.String(call.Get("id")), Stale: true, Limit: number(entry.Get("stale")) + 1})
			refusedCalls = append(refusedCalls, call)
			stale[call.Get("id")] = true
		}
	}
	var staleGuidance *js.Object
	if len(stale) == 0 {
		switch {
		case compactionThrashGuidance != nil:
			staleGuidance = compactionThrashGuidance
		case results.guidance != nil && continuesStale:
			staleGuidance = results.guidance
		case guiStaleGuidance != nil:
			staleGuidance = guiStaleGuidance
		}
	}
	for _, item := range calls {
		if id := get(item, "id"); !overBudget[id] && !stale[id] {
			pending = append(pending, id)
		}
	}

	rounds := 0.0
	if len(refused) > 0 {
		rounds = number(guard.Get("overBudgetRounds")) + 1
	}
	var limits Limits
	failing := stuck(guard, calls, results)
	noopStuck := stuckNoop(guard, calls, results)
	stopTrigger := guard.Get("stopTrigger")
	stoppedTool := guard.Get("stoppedTool")
	stoppedReason := guard.Get("stoppedReason")

	switch {
	case aborted:
	case repeated:
		repeatedTool := findRepeatedToolCall(counts, calls)
		stopTrigger = "exact_repeat"
		if repeatedTool != nil {
			stoppedTool = text(repeatedTool.Get("identifier"), "/", repeatedTool.Get("apiName"))
		} else {
			stoppedTool = js.Undefined
		}
		limits.Stop = fmt.Sprintf("Stopped after the same tool call was requested %d consecutive times.", repeatLimit)
		stoppedReason = limits.Stop
	case len(calls) > burstLimit:
		stopTrigger = "burst_limit"
		if len(calls) > 0 {
			first := js.AsObject(calls[0])
			stoppedTool = text(first.Get("identifier"), "/", first.Get("apiName"))
		} else {
			stoppedTool = js.Undefined
		}
		limits.Stop = fmt.Sprintf("Stopped after %d tool calls were requested in one turn (limit %d).", len(calls), burstLimit)
		stoppedReason = limits.Stop
	case failing != nil:
		stopTrigger = "error_streak"
		stoppedTool = text(failing.identifier, "/", failing.apiName)
		if failing.sameError {
			limits.Stop = text("Stopped after ", failing.apiName, " failed ", failing.count, " times in a row with the same error.")
		} else {
			limits.Stop = text("Stopped after ", failing.apiName, " failed ", failing.count, " times in a row with no new progress.")
		}
		stoppedReason = limits.Stop
	case noopStuck != nil:
		stopTrigger = "noop_loop"
		stoppedTool = text(noopStuck.identifier, "/", noopStuck.apiName)
		limits.Stop = text("Stopped after ", noopStuck.apiName, " repeated a no-op (", noopStuck.reason, ") ", noopStuck.count, " times in a row with no new progress.")
		stoppedReason = limits.Stop
	case compactionThrashCall != nil:
		stopTrigger = "compaction_thrash"
		stoppedTool = text(compactionThrashCall.identifier, "/", compactionThrashCall.apiName)
		limits.Stop = text("Stopped after ", compactionThrashCall.apiName, " kept repeating the same unchanged call across ", compactionThrashCall.count, " context compactions.")
		stoppedReason = limits.Stop
	case optimisticStaleStopCall != nil:
		stopTrigger = "stale_result"
		stoppedTool = text(optimisticStaleStopCall.identifier, "/", optimisticStaleStopCall.apiName)
		limits.Stop = text("Stopped after ", optimisticStaleStopCall.apiName, " repeated the same update ", optimisticStaleStopCall.count, " times in a row with unchanged normalized results.")
		stoppedReason = limits.Stop
	case guiStaleStopCall != nil:
		stopTrigger = "stale_result"
		stoppedTool = text(guiStaleStopCall.identifier, "/", guiStaleStopCall.apiName)
		limits.Stop = text("Stopped after ", guiStaleStopCall.apiName, " targeted the same screen region ", guiStaleStopCall.count, " times with unchanged results.")
		stoppedReason = limits.Stop
	case rounds > ignoredRefusalLimit && refused[0].Stale:
		stopTrigger = "stale_result"
		stoppedTool = text(refusedCalls[0].Get("identifier"), "/", refusedCalls[0].Get("apiName"))
		limits.Stop = text("Stopped after ", refusedCalls[0].Get("apiName"), " kept being called with the same arguments although it returned the same result each time.")
		stoppedReason = limits.Stop
	case rounds > ignoredRefusalLimit:
		stopTrigger = "budget_exceeded"
		stoppedTool = text(refusedCalls[0].Get("identifier"), "/", refusedCalls[0].Get("apiName"))
		limits.Stop = text("Stopped after ", refusedCalls[0].Get("apiName"), " kept being called past its limit of ", refused[0].Limit, " calls.")
		stoppedReason = limits.Stop
	}
	if limits.Stop == "" && !aborted {
		limits.Refused = refused
	}

	deliveredPendingGuidance := !aborted && js.Truthy(guard.Get("pendingGuidance"))
	softGuidanceCount := number(guard.Get("softGuidanceCount"))
	if deliveredPendingGuidance {
		softGuidanceCount++
	}
	var nextPendingGuidance any
	if aborted {
		nextPendingGuidance = guard.Get("pendingGuidance")
	} else if limits.Stop == "" && len(calls) > 0 && staleGuidance != nil {
		nextPendingGuidance = staleGuidance
	}

	next := js.Obj("counts", counts)
	if apiCalls.Len() > 0 {
		next.Set("apiCalls", apiCalls)
	}
	if c := guard.Get("compactions"); js.Truthy(c) {
		next.Set("compactions", c)
	}
	if streaks := guard.Get("errorStreaks"); js.Truthy(streaks) {
		next.Set("errorStreaks", streaks)
	}
	if noops := guard.Get("noopStreaks"); js.Truthy(noops) {
		next.Set("noopStreaks", noops)
	}
	if rounds > 0 {
		next.Set("overBudgetRounds", rounds)
	}
	if js.Truthy(nextPendingGuidance) {
		next.Set("pendingGuidance", nextPendingGuidance)
	}
	if recent := guard.Get("recentSuccessHashes"); js.Truthy(recent) {
		next.Set("recentSuccessHashes", recent)
	}
	if results.novel > 0 {
		next.Set("novelResults", results.novel)
	}
	if softGuidanceCount > 0 {
		next.Set("softGuidanceCount", softGuidanceCount)
	}
	if results.entries.Len() > 0 {
		next.Set("staleResults", results.entries)
	}
	if limits.Stop == "" && len(pending) > 0 {
		next.Set("pendingCallIds", pending)
	}
	if limits.Stop != "" || js.Truthy(guard.Get("stoppedByRepeatLimit")) {
		next.Set("stoppedByRepeatLimit", true)
		if js.Truthy(stopTrigger) {
			next.Set("stopTrigger", stopTrigger)
		}
		if js.Truthy(stoppedTool) {
			next.Set("stoppedTool", stoppedTool)
		}
		if js.Truthy(stoppedReason) {
			next.Set("stoppedReason", stoppedReason)
		}
	}
	limits.Guard = next
	return limits
}

// ResetLimits is the guard after the user steers a running reply, which gives
// the new message fresh limits.
func ResetLimits(guard *js.Object) *js.Object {
	if !js.Truthy(guard.Get("stoppedByRepeatLimit")) {
		return nil
	}
	next := js.Obj("counts", js.Obj(), "stoppedByRepeatLimit", true)
	if v := guard.Get("stopTrigger"); js.Truthy(v) {
		next.Set("stopTrigger", v)
	}
	if v := guard.Get("stoppedTool"); js.Truthy(v) {
		next.Set("stoppedTool", v)
	}
	if v := guard.Get("stoppedReason"); js.Truthy(v) {
		next.Set("stoppedReason", v)
	}
	return next
}

// RepeatGuardAdditionalContext renders a pending repeat-guard reminder as a
// virtual_tail additional-context fragment so it sits after conversation
// history without invalidating cached prompt prefixes.
func RepeatGuardAdditionalContext(guard *js.Object) *js.Object {
	guidance := js.AsObject(guard.Get("pendingGuidance"))
	if guidance == nil {
		return nil
	}
	return js.Obj(
		"content", js.Obj("text", guidance.Get("message"), "type", "text"),
		"placement", "virtual_tail",
		"presentation", "message",
		"wrapper", js.Obj(
			"attributes", js.Obj("kind", guidance.Get("kind"), "tool", guidance.Get("toolName")),
			"tag", "tool_loop_guard",
		),
	)
}

func (h *resultHistory) isKnownStale(call *js.Object) bool {
	if h == nil {
		return false
	}
	entry := js.AsObject(h.entries.Get(resultKey(call)))
	return entry != nil && h.isVisible(entry) && number(entry.Get("novel")) == h.novel && number(entry.Get("stale")) >= 1
}

func number(value any) float64 {
	n, _ := value.(float64)
	return n
}

func finiteNumber(value any) (float64, bool) {
	n, ok := value.(float64)
	return n, ok && !math.IsNaN(n) && !math.IsInf(n, 0)
}

func countRepeats(calls []any, previous *js.Object) (counts *js.Object, repeated bool) {
	counts = js.Obj()
	for _, item := range calls {
		key := signature(js.AsObject(item))
		count := number(coalesce(counts.Get(key), previous.Get(key))) + 1
		counts.Set(key, count)
		repeated = repeated || count >= repeatLimit
	}
	return counts, repeated
}

func findRepeatedToolCall(counts *js.Object, calls []any) *js.Object {
	for _, item := range calls {
		call := js.AsObject(item)
		if number(counts.Get(signature(call))) >= repeatLimit {
			return call
		}
	}
	if len(calls) > 0 {
		return js.AsObject(calls[0])
	}
	return nil
}

func callBudget(call, manifests *js.Object) (float64, bool) {
	apis := array(get(manifests.Get(js.String(call.Get("identifier"))), "api"))
	limit := number(find(apis, "name", call.Get("apiName")).Get("maxCallsPerOperation"))
	return limit, limit > 0
}

// signature is equal for calls of one API with the same arguments, whatever
// the order of their keys.
func signature(call *js.Object) string {
	arguments := js.AsString(call.Get("arguments"))
	if value, err := js.Parse(arguments); err == nil {
		arguments = string(js.Stringify(sortKeys(value, collate.New(language.English))))
	} else {
		arguments = js.Trim(arguments)
	}
	return string(js.Stringify([]any{call.Get("identifier"), call.Get("apiName"), arguments}))
}

func quantizeCoordinate(value float64) float64 {
	return js.Round(value/guiCoordinateBucketPx) * guiCoordinateBucketPx
}

func quantizeSignedDelta(value float64) float64 {
	if value == 0 {
		return 0
	}
	sign := 1.0
	if value < 0 {
		sign = -1.0
	}
	return sign * max(1.0, js.Round(math.Abs(value)/guiCoordinateBucketPx)) * guiCoordinateBucketPx
}

func parseNumericToken(token any) (float64, bool) {
	if n, ok := finiteNumber(token); ok {
		return n, true
	}
	if s, ok := token.(string); ok && numericTokenPattern.MatchString(s) {
		parsed, err := strconv.ParseFloat(s, 64)
		if err == nil && !math.IsNaN(parsed) && !math.IsInf(parsed, 0) {
			return parsed, true
		}
	}
	return 0, false
}

func formatQuantizedToken(original any, quantized float64) any {
	if _, ok := original.(string); ok {
		return js.String(quantized)
	}
	return quantized
}

func normalizeArgvCoordinates(argv []any) (out []any, changed, hasCoordinate bool) {
	out = slices.Clone(argv)
	for i := 0; i < len(out); i++ {
		token, ok := out[i].(string)
		if !ok {
			continue
		}

		if eqIndex := strings.IndexByte(token, '='); eqIndex > 0 {
			flag := token[:eqIndex]
			rawValue := token[eqIndex+1:]
			if numeric, ok := parseNumericToken(rawValue); ok {
				if guiArgvAbsoluteFlags[flag] {
					hasCoordinate = true
					next := flag + "=" + js.String(quantizeCoordinate(numeric))
					if next != token {
						out[i] = next
						changed = true
					}
					continue
				}
				if guiArgvSignedDeltaFlags[flag] {
					next := flag + "=" + js.String(quantizeSignedDelta(numeric))
					if next != token {
						out[i] = next
						changed = true
					}
					continue
				}
			}
		}

		if guiArgvAbsoluteFlags[token] && i+1 < len(out) {
			if numeric, ok := parseNumericToken(out[i+1]); ok {
				hasCoordinate = true
				next := formatQuantizedToken(out[i+1], quantizeCoordinate(numeric))
				if next != out[i+1] {
					out[i+1] = next
					changed = true
				}
				i++
				continue
			}
		}

		if guiArgvSignedDeltaFlags[token] && i+1 < len(out) {
			if numeric, ok := parseNumericToken(out[i+1]); ok {
				next := formatQuantizedToken(out[i+1], quantizeSignedDelta(numeric))
				if next != out[i+1] {
					out[i+1] = next
					changed = true
				}
				i++
				continue
			}
		}

		if guiArgvAbsoluteVerbPattern.MatchString(token) {
			consumed := 0
			for consumed < 4 && i+1+consumed < len(out) {
				idx := i + 1 + consumed
				numeric, ok := parseNumericToken(out[idx])
				if !ok {
					break
				}
				hasCoordinate = true
				next := formatQuantizedToken(out[idx], quantizeCoordinate(numeric))
				if next != out[idx] {
					out[idx] = next
					changed = true
				}
				consumed++
			}
			i += consumed
			continue
		}

		if guiArgvDeltaVerbPattern.MatchString(token) {
			consumed := 0
			for consumed < 2 && i+1+consumed < len(out) {
				idx := i + 1 + consumed
				numeric, ok := parseNumericToken(out[idx])
				if !ok {
					break
				}
				next := formatQuantizedToken(out[idx], quantizeSignedDelta(numeric))
				if next != out[idx] {
					out[idx] = next
					changed = true
				}
				consumed++
			}
			i += consumed
		}
	}
	return out, changed, hasCoordinate
}

type analyzedSignatureArguments struct {
	normalized            string
	hasGuiCoordinate      bool
	hasOptimisticRevision bool
}

func analyzeSignatureArguments(raw string) analyzedSignatureArguments {
	parsed, err := js.Parse(raw)
	if err != nil {
		return analyzedSignatureArguments{normalized: raw}
	}
	object := js.AsObject(parsed)
	if object == nil {
		return analyzedSignatureArguments{normalized: raw}
	}
	dropped := universalMetaArguments
	if object.Has("argv") || object.Has("code") || object.Has("command") {
		dropped = commandLabelArguments
	}
	hasWritePayload := false
	for _, key := range optimisticLockWriteKeys {
		if object.Has(key) {
			hasWritePayload = true
			break
		}
	}
	hasGuiCoordinate := false
	hasOptimisticRevision := false
	out := js.Obj()
	for key, value := range object.All() {
		if dropped[key] {
			continue
		}
		if hasWritePayload && optimisticLockVersionKeys[key] {
			if n, ok := finiteNumber(value); ok && math.Trunc(n) == n {
				hasOptimisticRevision = true
				continue
			}
		}
		if key == "argv" {
			if arr, ok := js.AsArray(value); ok {
				normArgv, _, hasCoord := normalizeArgvCoordinates(arr)
				if hasCoord {
					hasGuiCoordinate = true
				}
				out.Set(key, normArgv)
				continue
			}
		}
		if guiAbsoluteCoordinateKeys[key] {
			if n, ok := finiteNumber(value); ok {
				hasGuiCoordinate = true
				out.Set(key, quantizeCoordinate(n))
				continue
			}
		}
		if guiSignedDeltaKeys[key] {
			if n, ok := finiteNumber(value); ok {
				out.Set(key, quantizeSignedDelta(n))
				continue
			}
		}
		if key == "coordinate" || key == "coordinates" || key == "point" {
			if pair, ok := js.AsArray(value); ok && len(pair) == 2 {
				if x, okX := finiteNumber(pair[0]); okX {
					if y, okY := finiteNumber(pair[1]); okY {
						hasGuiCoordinate = true
						out.Set(key, []any{quantizeCoordinate(x), quantizeCoordinate(y)})
						continue
					}
				}
			}
		}
		out.Set(key, value)
	}
	return analyzedSignatureArguments{
		normalized:            string(js.Stringify(out)),
		hasGuiCoordinate:      hasGuiCoordinate,
		hasOptimisticRevision: hasOptimisticRevision,
	}
}

// resultKey names a call by what it runs, dropping meta/label fields,
// optimistic-lock revision fields on writes, and quantizing GUI coordinates to
// coarse buckets.
func resultKey(call *js.Object) string {
	return shortHash(signature(call.With("arguments", analyzeSignatureArguments(js.AsString(call.Get("arguments"))).normalized)))
}

// numbers finds what may be a number with decimals: in "1.25.3" there is none.
var numbers = regexp.MustCompile(`[0-9.]+`)

var decimals = regexp.MustCompile(`^[0-9]+\.[0-9]{2,}$`)

// roundDecimals leaves one decimal, so that a measurement which wobbles stays
// the same. Whole numbers carry the progress of a job.
func roundDecimals(s string) string {
	return numbers.ReplaceAllStringFunc(s, func(found string) string {
		if !decimals.MatchString(found) {
			return found
		}
		value, _ := strconv.ParseFloat(found, 64)
		return js.String(js.Round(value*10) / 10)
	})
}

func normalizeResultJsonNode(value any) (any, bool) {
	if items, ok := js.AsArray(value); ok {
		changed := false
		out := make([]any, len(items))
		for i, item := range items {
			next, itemChanged := normalizeResultJsonNode(item)
			if itemChanged {
				changed = true
			}
			out[i] = next
		}
		if !changed {
			return value, false
		}
		return out, true
	}

	obj := js.AsObject(value)
	if obj == nil {
		return value, false
	}

	changed := false
	out := js.Obj()
	for key, nested := range obj.All() {
		if volatileResultJSONKeys[key] {
			changed = true
			continue
		}
		if key == "argv" {
			if arr, ok := js.AsArray(nested); ok {
				normArgv, argvChanged, _ := normalizeArgvCoordinates(arr)
				if argvChanged {
					changed = true
				}
				out.Set(key, normArgv)
				continue
			}
		}
		if echoedPointResultKeys[key] {
			if pt := js.AsObject(nested); pt != nil {
				if x, okX := finiteNumber(pt.Get("x")); okX {
					if y, okY := finiteNumber(pt.Get("y")); okY {
						qx, qy := quantizeCoordinate(x), quantizeCoordinate(y)
						if qx != x || qy != y {
							changed = true
							nextPt := pt.Clone()
							nextPt.Set("x", qx)
							nextPt.Set("y", qy)
							out.Set(key, nextPt)
							continue
						}
					}
				}
			}
		}
		next, nestedChanged := normalizeResultJsonNode(nested)
		if nestedChanged {
			changed = true
		}
		out.Set(key, next)
	}
	if !changed {
		return value, false
	}
	return out, true
}

func normalizeResultText(s string) string {
	normalized := s
	if strings.HasPrefix(strings.TrimLeftFunc(normalized, js.IsSpace), "{") {
		if parsed, err := js.Parse(normalized); err == nil {
			if obj := js.AsObject(parsed); obj != nil {
				if next, changed := normalizeResultJsonNode(obj); changed {
					normalized = string(js.Stringify(next))
				}
			}
		}
	}
	return optimisticRevisionTextPattern.ReplaceAllString(roundDecimals(normalized), "revision #")
}

func hashResult(content, images any) string {
	urls := []any{}
	for _, image := range array(images) {
		if url, ok := get(image, "url").(string); ok {
			urls = append(urls, url)
		}
	}
	source, ok := content.(string)
	if !ok {
		source = string(js.Stringify(coalesce(content, nil)))
	}
	source = normalizeResultText(source)
	if len(urls) > 0 {
		source = string(js.Stringify([]any{source, urls}))
	}
	return shortHash(source)
}

// ResultHashOf hashes a tool result's content and attached image URLs for
// cross-turn novelty checks.
func ResultHashOf(result *js.Object) string {
	return hashResult(result.Get("content"), get(result, "state", "images"))
}

func isPollingProgressResult(content any) bool {
	source, ok := content.(string)
	if !ok {
		source = string(js.Stringify(coalesce(content, "")))
	}
	return pollingStatusPattern.Test(source)
}

func buildStaleToolGuidance(call *js.Object, staleCount float64) *js.Object {
	api := js.String(call.Get("apiName"))
	return js.Obj(
		"kind", "stale_result",
		"message", text(
			"[Loop guard] ", api, " has returned the same unchanged result ", staleCount,
			" times in a row with no new progress. Its output is already in the conversation above. "+
				"Do not repeat the exact same call or coordinate target; change your parameters "+
				"(for example offset, path, or target), try a different approach, or answer now with what you have.",
		),
		"toolName", call.Get("apiName"),
	)
}

func buildGuiStaleToolGuidance(call *js.Object, repeatCount float64) *js.Object {
	api := js.String(call.Get("apiName"))
	return js.Obj(
		"kind", "stale_result",
		"message", text(
			"[Loop guard] ", api, " has targeted the same screen region ", repeatCount,
			" times with unchanged results. "+
				"Repeatedly clicking or interacting with the same pixel area is not changing the UI state. "+
				"Inspect the active window or layout, pick a different target or input method (keyboard shortcut, command, or different coordinates), or explain the blocker to the user.",
		),
		"toolName", call.Get("apiName"),
	)
}

func buildCompactionThrashGuidance(call *js.Object, rereadCount float64) *js.Object {
	api := js.String(call.Get("apiName"))
	return js.Obj(
		"kind", "compaction_thrash",
		"message", text(
			"[Loop guard] ", api, " has now been re-run ", rereadCount,
			" times after context compactions with the exact same unchanged output. "+
				"Re-fetching the same large skill, reference, or file after every compaction refills the context and triggers another compaction without making progress. "+
				"Do not reload already-read materials again: act on the summary and write your changes or answer directly.",
		),
		"toolName", call.Get("apiName"),
	)
}

func sortKeys(value any, order *collate.Collator) any {
	if items, ok := js.AsArray(value); ok {
		out := make([]any, len(items))
		for i, item := range items {
			out[i] = sortKeys(item, order)
		}
		return out
	}
	object := js.AsObject(value)
	if object == nil {
		return value
	}
	var keys []string
	for key := range object.All() {
		keys = append(keys, key)
	}
	slices.SortStableFunc(keys, order.CompareString)
	out := js.Obj()
	for _, key := range keys {
		out.Set(key, sortKeys(object.Get(key), order))
	}
	return out
}

// shortHash is cyrb53 in base 36.
func shortHash(s string) string {
	h1, h2 := uint32(0xdeadbeef), uint32(0x41c6ce57)
	for _, unit := range js.ToUnits(s) {
		h1 = (h1 ^ uint32(unit)) * 2_654_435_761
		h2 = (h2 ^ uint32(unit)) * 1_597_334_677
	}
	h1 = (h1^h1>>16)*2_246_822_507 ^ (h2^h2>>13)*3_266_489_909
	h2 = (h2^h2>>16)*2_246_822_507 ^ (h1^h1>>13)*3_266_489_909
	return strconv.FormatUint(uint64(h2&0x1FFFFF)<<32+uint64(h1), 36)
}

type toolResult struct {
	call      *js.Object
	callID    any
	content   any
	// key identifies the result: call ids repeat with some models.
	key       any
	hash      string
	hasImages bool
}

// visibleResults lists the tool results in the history, whether they are rows
// of their own or folded into an assistant group.
func visibleResults(messages []any) []toolResult {
	var results []toolResult
	add := func(call *js.Object, callID, key, content, length, images any) {
		// The history left this result in the database.
		if _, ok := length.(float64); ok && !js.Truthy(content) {
			return
		}
		hasImages := false
		for _, image := range array(images) {
			if _, ok := get(image, "url").(string); ok {
				hasImages = true
				break
			}
		}
		results = append(results, toolResult{call, callID, content, key, hashResult(content, images), hasImages})
	}
	for _, message := range messages {
		switch get(message, "role") {
		case "tool":
			id, call := get(message, "tool_call_id"), get(message, "plugin")
			if js.Truthy(id) && js.Truthy(call) {
				add(js.AsObject(call), id, coalesce(get(message, "id"), id), get(message, "content"), get(message, "contentLength"), get(message, "pluginState", "images"))
			}
		case "assistantGroup", "supervisor":
			for _, child := range array(get(message, "children")) {
				for _, tool := range array(get(child, "tools")) {
					id, result := get(tool, "id"), get(tool, "result")
					if js.Truthy(id) && js.Truthy(result) {
						state := coalesce(get(result, "state"), get(result, "pluginState"))
						add(js.AsObject(tool), id, coalesce(get(tool, "result_msg_id"), get(result, "id"), id), get(result, "content"), get(result, "contentLength"), get(state, "images"))
					}
				}
			}
		}
	}
	return results
}

// resultHistory remembers, for each call, its results and how often it brought
// one of them again while no other call brought anything new.
type resultHistory struct {
	entries     *js.Object
	novel       float64
	visible     map[any]bool
	guidance    *js.Object
	guidanceSig string
}

// recordResults adds the results of the previous reply's calls.
func recordResults(guard *js.Object, messages []any) *resultHistory {
	h := &resultHistory{entries: js.AsObject(guard.Get("staleResults")).Clone(), novel: number(guard.Get("novelResults")), visible: map[any]bool{}}
	results := visibleResults(messages)
	for _, result := range results {
		h.visible[result.key] = true
	}
	pending := map[any]bool{}
	for _, id := range array(guard.Get("pendingCallIds")) {
		pending[id] = true
	}
	recorded := map[any]bool{}
	for _, entry := range h.entries.All() {
		recorded[get(entry, "resultKey")] = true
	}
	// Only the newest result of an id belongs to the previous reply.
	var latest []toolResult
	for _, result := range slices.Backward(results) {
		if pending[result.callID] {
			delete(pending, result.callID)
			if !recorded[result.key] {
				latest = append(latest, result)
			}
		}
	}
	compactions := number(guard.Get("compactions"))
	for _, result := range slices.Backward(latest) {
		analyzed := analyzeSignatureArguments(js.AsString(result.call.Get("arguments")))
		key := shortHash(signature(result.call.With("arguments", analyzed.normalized)))
		previous := js.AsObject(h.entries.Get(key))
		seen := slices.Clone(array(previous.Get("seen")))
		if len(seen) == 0 && previous != nil {
			seen = []any{previous.Get("hash")}
		}
		at := slices.Index(seen, any(result.hash))
		known := at >= 0
		visible := h.isVisible(previous)
		unchanged := known && visible
		stale := 0.0
		if unchanged && number(previous.Get("novel")) == h.novel {
			stale = number(previous.Get("stale")) + 1
		}
		rereads := 0.0
		if known {
			rereads = number(previous.Get("rereads"))
			if !visible && compactions > 0 {
				rereads++
			}
		}
		sameCount := 0.0
		if analyzed.hasGuiCoordinate && known {
			sameCount = number(previous.Get("sameCount"))
			if unchanged {
				sameCount++
			}
		}
		if !known {
			h.novel++
			if result.hasImages {
				for existingSig, rawEntry := range h.entries.All() {
					if existingEntry := js.AsObject(rawEntry); existingEntry != nil && js.Truthy(existingEntry.Get("sameCount")) {
						cloned := existingEntry.Clone()
						cloned.Delete("sameCount")
						h.entries.Set(existingSig, cloned)
					}
				}
			}
		} else {
			seen = slices.Delete(seen, at, at+1)
		}
		seen = append(seen, result.hash)
		entry := js.Obj("hash", result.hash, "novel", h.novel)
		if rereads > 0 {
			entry.Set("rereads", rereads)
		}
		entry.Set("resultKey", result.key)
		if sameCount > 0 {
			entry.Set("sameCount", sameCount)
		}
		if len(seen) > 1 {
			entry.Set("seen", seen[max(0, len(seen)-mostSeenResults):])
		}
		h.entries.Set(key, entry.Set("stale", stale))

		if h.guidance == nil && stale > 0 && stale < repeatLimit &&
			slices.Contains(staleGuidanceMilestones, stale) &&
			!isPollingProgressResult(result.content) {
			h.guidance = buildStaleToolGuidance(result.call, stale+1)
			h.guidanceSig = key
		}
	}
	return h
}

func (h *resultHistory) isVisible(entry *js.Object) bool {
	key := entry.Get("resultKey")
	return js.Truthy(key) && h.visible[key]
}
