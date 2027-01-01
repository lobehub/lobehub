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

	repeatLimit                   = 20 // the same call, in a row
	burstLimit                    = 50 // calls in one reply
	ignoredRefusalLimit           = 2  // replies in a row with refused calls
	mostSeenResults               = 20 // different results remembered of a call, the latest
	crossCompressionFeedbackLimit = 3  // re-runs after compression before soft reminder
	crossCompressionStopLimit     = 5  // re-runs after compression before hard stop
	repeatGuardReminderTag        = "repeat_guard_reminder"
	repeatSignalStateKey          = "_repeatSignal"
)

var unchangedHintThresholds = []float64{3, 6, 10}

// repeatSignal mirrors TypeScript's ToolRepeatSignal persisted under pluginState._repeatSignal.
type repeatSignal struct {
	actionKey string
	effect    string
	hint      string
	resultKey string
	scope     string
}

func readRepeatSignal(state, explicit *js.Object) *repeatSignal {
	raw := explicit
	if raw == nil && state != nil {
		raw = js.AsObject(state.Get(repeatSignalStateKey))
	}
	if raw == nil {
		return nil
	}
	sig := &repeatSignal{}
	if v, ok := raw.Get("actionKey").(string); ok && v != "" {
		sig.actionKey = v
	}
	if v, ok := raw.Get("effect").(string); ok && (v == "noop" || v == "polling" || v == "progress") {
		sig.effect = v
	}
	if v, ok := raw.Get("hint").(string); ok && v != "" {
		sig.hint = v
	}
	if v, ok := raw.Get("resultKey").(string); ok && v != "" {
		sig.resultKey = v
	}
	if v, ok := raw.Get("scope").(string); ok && v != "" {
		sig.scope = v
	}
	if sig.actionKey == "" && sig.effect == "" && sig.hint == "" && sig.resultKey == "" && sig.scope == "" {
		return nil
	}
	return sig
}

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
	crossCompressionStop := ""
	for _, item := range calls {
		call := js.AsObject(item)
		if overBudget[call.Get("id")] {
			continue
		}
		entry := js.AsObject(results.entries.Get(resultKey(call)))
		if entry == nil {
			continue
		}
		if results.hasCompression && !js.Truthy(entry.Get("polling")) && !results.isVisible(entry) && number(entry.Get("folded"))+1 >= crossCompressionStopLimit {
			if crossCompressionStop == "" {
				crossCompressionStop = text("Stopped after ", call.Get("apiName"), " was re-run ", number(entry.Get("folded"))+1, " times across context compressions with the same result.")
			}
			continue
		}
		if repeats, ok := results.repeats(call); ok && repeats >= repeatLimit {
			refused = append(refused, OverLimit{ID: js.String(call.Get("id")), Stale: true, Limit: repeats})
			refusedCalls = append(refusedCalls, call)
			stale[call.Get("id")] = true
		}
	}

	stuckActionKeyStop := ""
	if len(calls) > 0 && len(results.ingested) > 0 {
		ingestedSigs := make(map[string]bool, len(results.ingested))
		for _, item := range results.ingested {
			ingestedSigs[item.signature] = true
		}
		for sig, rawEntry := range results.entries.All() {
			if !ingestedSigs[sig] {
				continue
			}
			entry := js.AsObject(rawEntry)
			entryApiKey, _ := entry.Get("apiKey").(string)
			if !js.Truthy(entry.Get("actionKeyed")) || js.Truthy(entry.Get("polling")) || entryApiKey == "" {
				continue
			}
			if number(entry.Get("imageEpoch")) != results.imageEpoch || number(entry.Get("unchanged")) < repeatLimit {
				continue
			}
			entryScope, _ := entry.Get("scope").(string)
			allSameAPI := true
			for _, item := range calls {
				call := js.AsObject(item)
				if apiKey(call) != entryApiKey || (entryScope != "" && !argumentsContainValue(js.AsString(call.Get("arguments")), entryScope)) {
					allSameAPI = false
					break
				}
			}
			if allSameAPI {
				first := js.AsObject(calls[0])
				stuckActionKeyStop = text("Stopped after ", first.Get("apiName"), " repeated the same action ", number(entry.Get("unchanged"))+1, " times without changing the outcome.")
				break
			}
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
	failing := stuck(guard, calls)
	nooping := stuckNoop(guard, calls)
	switch {
	case aborted:
	case repeated:
		limits.Stop = fmt.Sprintf("Stopped after the same tool call was requested %d consecutive times.", repeatLimit)
	case len(calls) > burstLimit:
		limits.Stop = fmt.Sprintf("Stopped after %d tool calls were requested in one turn (limit %d).", len(calls), burstLimit)
	case failing != "":
		limits.Stop = failing
	case nooping != "":
		limits.Stop = nooping
	case crossCompressionStop != "":
		limits.Stop = crossCompressionStop
	case stuckActionKeyStop != "":
		limits.Stop = stuckActionKeyStop
	case rounds > ignoredRefusalLimit && refused[0].Stale:
		limits.Stop = text("Stopped after ", refusedCalls[0].Get("apiName"), " kept being called with the same arguments although it returned the same result each time.")
	case rounds > ignoredRefusalLimit:
		limits.Stop = text("Stopped after ", refusedCalls[0].Get("apiName"), " kept being called past its limit of ", refused[0].Limit, " calls.")
	}
	if limits.Stop == "" && !aborted {
		limits.Refused = refused
	}

	next := js.Obj("counts", counts)
	if apiCalls.Len() > 0 {
		next.Set("apiCalls", apiCalls)
	}
	if streaks := guard.Get("errorStreaks"); js.Truthy(streaks) {
		next.Set("errorStreaks", streaks)
	}
	if results.imageEpoch > 0 {
		next.Set("imageEpoch", results.imageEpoch)
	}
	if noops := guard.Get("noopStreaks"); js.Truthy(noops) {
		next.Set("noopStreaks", noops)
	}
	if rounds > 0 {
		next.Set("overBudgetRounds", rounds)
	}
	if results.novel > 0 {
		next.Set("novelResults", results.novel)
	}
	if results.entries.Len() > 0 {
		next.Set("staleResults", results.entries)
	}
	if limits.Stop == "" && len(pending) > 0 {
		next.Set("pendingCallIds", pending)
	}
	if limits.Stop != "" || js.Truthy(guard.Get("stoppedByRepeatLimit")) {
		next.Set("stoppedByRepeatLimit", true)
	}
	limits.Guard = next
	return limits
}

// RepeatGuardReminder builds an ephemeral virtual_tail fragment when recent
// results crossed a soft repeat threshold or compression folded active streak notes.
func RepeatGuardReminder(guard *js.Object, messages []any) *js.Object {
	if guard == nil {
		return nil
	}
	results := recordResults(guard, messages)
	var lines []string
	seenSignatures := map[string]bool{}

	for _, item := range results.ingested {
		if seenSignatures[item.signature] {
			continue
		}
		seenSignatures[item.signature] = true

		entry := js.AsObject(results.entries.Get(item.signature))
		if entry == nil || js.Truthy(entry.Get("polling")) {
			continue
		}

		hint, _ := entry.Get("hint").(string)
		hintSuffix := ""
		if hint != "" {
			hintSuffix = " " + hint
		}

		if folded := number(entry.Get("folded")); folded >= crossCompressionFeedbackLimit {
			lines = append(lines, text(
				"[Repeated after compression] ", item.call.Get("apiName"),
				" has now been re-run ", folded,
				" times after context compression with the exact same result.", hintSuffix,
				" Do not keep re-reading static context after every compression; preserve only the key facts you still need and move forward with the remaining work.",
			))
			continue
		}

		if js.Truthy(entry.Get("actionKeyed")) && number(entry.Get("folded")) == 0 {
			repeats := number(entry.Get("unchanged")) + 1
			if slices.Contains(unchangedHintThresholds, repeats) {
				lines = append(lines, text(
					"[Unchanged repeat] ", item.call.Get("apiName"),
					" has now returned an unchanged result ", repeats,
					" times in a row.", hintSuffix,
					" Repeating the same action is unlikely to change the outcome; verify the current state, change approach, or answer with what you have.",
				))
			}
		}
	}

	errorStreaks := js.AsObject(guard.Get("errorStreaks"))
	noopStreaks := js.AsObject(guard.Get("noopStreaks"))
	if results.hasCompression && (errorStreaks != nil || noopStreaks != nil) {
		hasVisibleNote := func(targetApiKey, marker string) bool {
			for _, res := range results.visibleResults {
				if apiKey(res.call) == targetApiKey {
					if content, ok := res.content.(string); ok && strings.Contains(content, marker) {
						return true
					}
				}
			}
			return false
		}

		for key, rawStreak := range errorStreaks.All() {
			streak := js.AsObject(rawStreak)
			count := number(streak.Get("count"))
			anyCount := count
			if v := number(streak.Get("anyCount")); v > 0 {
				anyCount = v
			}
			if count < failureNoteLimit && anyCount < varyingFailureNoteLimit {
				continue
			}
			if hasVisibleNote(key, "[Repeated failure]") {
				continue
			}
			shown := anyCount
			if count >= failureNoteLimit {
				shown = count
			}
			lines = append(lines, text(
				"[Repeated failure] ", parseApiName(key),
				" has failed ", shown,
				" times in a row (earlier error notes were folded by context compression). Change approach or stop and explain the blocker instead of retrying the same failing call.",
			))
		}

		for key, rawStreak := range noopStreaks.All() {
			streak := js.AsObject(rawStreak)
			count := number(streak.Get("count"))
			if count < noopNoteLimit {
				continue
			}
			if hasVisibleNote(key, "[Repeated no-op]") {
				continue
			}
			hint, _ := streak.Get("hint").(string)
			hintSuffix := ""
			if hint != "" {
				hintSuffix = " " + hint
			}
			lines = append(lines, text(
				"[Repeated no-op] ", parseApiName(key),
				" has succeeded ", count,
				" times in a row without changing anything (earlier notes were folded by context compression).", hintSuffix,
				" Move on to the next step or answer now.",
			))
		}
	}

	if len(lines) == 0 {
		return nil
	}
	return js.Obj(
		"content", js.Obj("text", strings.Join(lines, "\n"), "type", "text"),
		"placement", "virtual_tail",
		"wrapper", js.Obj("tag", repeatGuardReminderTag),
	)
}

func parseApiName(key string) string {
	value, err := js.Parse(key)
	if err != nil {
		return key
	}
	items, ok := js.AsArray(value)
	if ok && len(items) > 1 {
		if name, ok := items[1].(string); ok {
			return name
		}
	}
	return key
}

// ResetLimits is the guard after the user steers a running reply, which gives
// the new message fresh limits.
func ResetLimits(guard *js.Object) *js.Object {
	if !js.Truthy(guard.Get("stoppedByRepeatLimit")) {
		return nil
	}
	return js.Obj("counts", js.Obj(), "stoppedByRepeatLimit", true)
}

func number(value any) float64 {
	n, _ := value.(float64)
	return n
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

// resultKey names a call by what it runs. Next to a command, the words for the
// reader are no part of that. Elsewhere a description can be the content.
func resultKey(call *js.Object) string {
	value, _ := js.Parse(js.AsString(call.Get("arguments")))
	if arguments := js.AsObject(value); arguments.Has("argv") || arguments.Has("code") || arguments.Has("command") {
		call = call.With("arguments", string(js.Stringify(arguments.Without("description", "reasoning"))))
	}
	return shortHash(signature(call))
}

func actionKeySignature(call *js.Object, actionKey string) string {
	return shortHash(string(js.Stringify([]any{call.Get("identifier"), call.Get("apiName"), "actionKey", actionKey})))
}

func containsStringValue(value any, target string) bool {
	if s, ok := value.(string); ok {
		return s == target
	}
	if items, ok := js.AsArray(value); ok {
		for _, item := range items {
			if containsStringValue(item, target) {
				return true
			}
		}
		return false
	}
	if object := js.AsObject(value); object != nil {
		for _, item := range object.All() {
			if containsStringValue(item, target) {
				return true
			}
		}
	}
	return false
}

func argumentsContainValue(arguments, target string) bool {
	value, err := js.Parse(arguments)
	if err != nil {
		return strings.Contains(arguments, target)
	}
	return containsStringValue(value, target)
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

func resultImageUrls(state *js.Object) []any {
	urls := []any{}
	if state == nil {
		return urls
	}
	for _, image := range array(state.Get("images")) {
		if url, ok := get(image, "url").(string); ok {
			urls = append(urls, url)
		}
	}
	return urls
}

func hashResultContent(content any, urls []any) string {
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
	imageUrls []any
	// key identifies the result: call ids repeat with some models.
	key    any
	hash   string
	signal *repeatSignal
}

func hasCompressionSummary(messages []any) bool {
	for _, message := range messages {
		if get(message, "role") == "compressedGroup" || get(message, "messageGroupType") == "compression" {
			return true
		}
	}
	return false
}

// visibleResults lists the tool results in the history, whether they are rows
// of their own or folded into an assistant group.
func visibleResults(messages []any) []toolResult {
	var results []toolResult
	add := func(call *js.Object, callID, key, content, length any, state *js.Object) {
		// The history left this result in the database.
		if _, ok := length.(float64); ok && !js.Truthy(content) {
			return
		}
		urls := resultImageUrls(state)
		sig := readRepeatSignal(state, nil)
		hashInput := content
		if sig != nil && sig.resultKey != "" {
			hashInput = sig.resultKey
		}
		results = append(results, toolResult{
			call:      call,
			callID:    callID,
			content:   content,
			imageUrls: urls,
			key:       key,
			hash:      hashResultContent(hashInput, urls),
			signal:    sig,
		})
	}
	for _, message := range messages {
		switch get(message, "role") {
		case "tool":
			id, call := get(message, "tool_call_id"), get(message, "plugin")
			if js.Truthy(id) && js.Truthy(call) {
				add(js.AsObject(call), id, coalesce(get(message, "id"), id), get(message, "content"), get(message, "contentLength"), js.AsObject(get(message, "pluginState")))
			}
		case "assistantGroup", "supervisor":
			for _, child := range array(get(message, "children")) {
				for _, tool := range array(get(child, "tools")) {
					id, result := get(tool, "id"), get(tool, "result")
					if js.Truthy(id) && js.Truthy(result) {
						state := js.AsObject(coalesce(get(result, "state"), get(result, "pluginState")))
						add(js.AsObject(tool), id, coalesce(get(tool, "result_msg_id"), get(result, "id"), id), get(result, "content"), get(result, "contentLength"), state)
					}
				}
			}
		}
	}
	return results
}

type ingestedResult struct {
	call      *js.Object
	signature string
}

// resultHistory remembers, for each call, its results and how often it brought
// one of them again while no other call brought anything new.
type resultHistory struct {
	entries        *js.Object
	hasCompression bool
	imageEpoch     float64
	ingested       []ingestedResult
	novel          float64
	visible        map[any]bool
	visibleResults []toolResult
}

// recordResults adds the results of the previous reply's calls.
func recordResults(guard *js.Object, messages []any) *resultHistory {
	results := visibleResults(messages)
	h := &resultHistory{
		entries:        js.AsObject(guard.Get("staleResults")).Clone(),
		hasCompression: hasCompressionSummary(messages),
		imageEpoch:     number(guard.Get("imageEpoch")),
		novel:          number(guard.Get("novelResults")),
		visible:        map[any]bool{},
		visibleResults: results,
	}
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
		actionKeyed := result.signal != nil && result.signal.actionKey != ""
		polling := result.signal != nil && result.signal.effect == "polling"
		key := resultKey(result.call)
		if actionKeyed {
			key = actionKeySignature(result.call, result.signal.actionKey)
		}
		previous := js.AsObject(h.entries.Get(key))
		seen := slices.Clone(array(previous.Get("seen")))
		if len(seen) == 0 && previous != nil {
			seen = []any{previous.Get("hash")}
		}
		at := slices.Index(seen, any(result.hash))
		known := at >= 0
		wasVisible := h.isVisible(previous)
		unchangedVisible := known && wasVisible
		stale := 0.0
		if unchangedVisible && number(previous.Get("novel")) == h.novel {
			stale = number(previous.Get("stale")) + 1
		}
		sameImageEpoch := number(previous.Get("imageEpoch")) == h.imageEpoch
		unchanged := 0.0
		if actionKeyed && !polling && unchangedVisible && sameImageEpoch {
			unchanged = number(previous.Get("unchanged")) + 1
		}
		folded := 0.0
		if known && !polling {
			if !wasVisible && h.hasCompression {
				folded = number(previous.Get("folded")) + 1
			} else {
				folded = number(previous.Get("folded"))
			}
		}
		if !known {
			h.novel++
			if len(result.imageUrls) > 0 {
				h.imageEpoch++
			}
		} else {
			seen = slices.Delete(seen, at, at+1)
		}
		seen = append(seen, result.hash)

		entry := js.Obj()
		if actionKeyed {
			entry.Set("actionKeyed", true)
			entry.Set("apiKey", apiKey(result.call))
			if h.imageEpoch > 0 {
				entry.Set("imageEpoch", h.imageEpoch)
			}
			if unchanged > 0 {
				entry.Set("unchanged", unchanged)
			}
		}
		if folded > 0 {
			entry.Set("folded", folded)
		}
		entry.Set("hash", result.hash)
		if result.signal != nil && result.signal.hint != "" {
			entry.Set("hint", result.signal.hint)
		}
		entry.Set("novel", h.novel)
		if polling {
			entry.Set("polling", true)
		}
		entry.Set("resultKey", result.key)
		if result.signal != nil && result.signal.scope != "" {
			entry.Set("scope", result.signal.scope)
		}
		if len(seen) > 1 {
			entry.Set("seen", seen[max(0, len(seen)-mostSeenResults):])
		}
		entry.Set("stale", stale)
		h.entries.Set(key, entry)
		h.ingested = append(h.ingested, ingestedResult{call: result.call, signature: key})
	}
	return h
}

func (h *resultHistory) isVisible(entry *js.Object) bool {
	key := entry.Get("resultKey")
	return js.Truthy(key) && h.visible[key]
}

// repeats is how often the call was made when nothing has changed since.
func (h *resultHistory) repeats(call *js.Object) (float64, bool) {
	entry := js.AsObject(h.entries.Get(resultKey(call)))
	if entry == nil || !h.isVisible(entry) || number(entry.Get("novel")) != h.novel {
		return math.NaN(), false
	}
	return number(entry.Get("stale")) + 1, true
}
