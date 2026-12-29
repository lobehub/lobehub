package agentruntime

import (
	"fmt"
	"math"
	"regexp"
	"slices"
	"strconv"

	"golang.org/x/text/collate"
	"golang.org/x/text/language"

	"github.com/lobehub/lobehub/go/pkg/js"
)

const (
	// OverLimitReason is stored with a call that LimitCalls refused.
	OverLimitReason = "tool_call_budget_exceeded"
	// StoppedReason is the finish reason of a reply that LimitCalls stopped.
	StoppedReason = "tool_call_repeat_limit"

	repeatLimit           = 20   // the same call, in a row
	burstLimit            = 50   // calls in one reply
	ignoredRefusalLimit   = 2    // replies in a row with refused calls
	mostSeenResults       = 20   // different results remembered of a call, the latest
	guiCoordinateBucketPx = 32.0 // spatial quantization bucket for GUI coordinate jitter
)

var (
	staleGuidanceMilestones = []float64{2, 5, 9}
	commandLabelArguments   = map[string]bool{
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
	pollingStatusPattern = js.MustRegexp(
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

	results := recordResults(guard, messages)
	pending := []any{}
	stale := map[any]bool{}
	continuesStale := false
	for _, item := range calls {
		call := js.AsObject(item)
		if overBudget[call.Get("id")] {
			continue
		}
		sig := resultKey(call)
		entry := js.AsObject(results.entries.Get(sig))
		isStaleEntry := entry != nil && results.isVisible(entry) && number(entry.Get("novel")) == results.novel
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
	if results.guidance != nil && continuesStale && len(stale) == 0 {
		staleGuidance = results.guidance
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
	failing := stuck(guard, calls, results.entries, results.novel)
	noopStuck := stuckNoop(guard, calls, results.entries, results.novel)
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

func isKnownStaleToolCall(call, staleResults *js.Object, novelResults float64) bool {
	entry := js.AsObject(staleResults.Get(resultKey(call)))
	return entry != nil && number(entry.Get("novel")) == novelResults && number(entry.Get("stale")) >= 1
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

func normalizeSignatureArguments(raw string) string {
	parsed, err := js.Parse(raw)
	if err != nil {
		return raw
	}
	object := js.AsObject(parsed)
	if object == nil {
		return raw
	}
	dropped := universalMetaArguments
	if object.Has("argv") || object.Has("code") || object.Has("command") {
		dropped = commandLabelArguments
	}
	out := js.Obj()
	for key, value := range object.All() {
		if dropped[key] {
			continue
		}
		if guiAbsoluteCoordinateKeys[key] {
			if n, ok := finiteNumber(value); ok {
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
						out.Set(key, []any{quantizeCoordinate(x), quantizeCoordinate(y)})
						continue
					}
				}
			}
		}
		out.Set(key, value)
	}
	return string(js.Stringify(out))
}

// resultKey names a call by what it runs, dropping meta/label fields and
// quantizing GUI coordinates to coarse buckets.
func resultKey(call *js.Object) string {
	return shortHash(signature(call.With("arguments", normalizeSignatureArguments(js.AsString(call.Get("arguments"))))))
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
	source = roundDecimals(source)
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
	call    *js.Object
	callID  any
	content any
	// key identifies the result: call ids repeat with some models.
	key  any
	hash string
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
		results = append(results, toolResult{call, callID, content, key, hashResult(content, images)})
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
	for _, result := range slices.Backward(latest) {
		key := resultKey(result.call)
		previous := js.AsObject(h.entries.Get(key))
		seen := slices.Clone(array(previous.Get("seen")))
		if len(seen) == 0 && previous != nil {
			seen = []any{previous.Get("hash")}
		}
		stale := 0.0
		if at := slices.Index(seen, any(result.hash)); at < 0 {
			h.novel++
		} else {
			seen = slices.Delete(seen, at, at+1)
			if h.isVisible(previous) && number(previous.Get("novel")) == h.novel {
				stale = number(previous.Get("stale")) + 1
			}
		}
		seen = append(seen, result.hash)
		entry := js.Obj("hash", result.hash, "novel", h.novel, "resultKey", result.key)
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
