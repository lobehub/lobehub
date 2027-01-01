package agentruntime

import (
	"fmt"
	"maps"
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

	repeatLimit         = 20 // the same call, in a row
	burstLimit          = 50 // calls in one reply
	ignoredRefusalLimit = 2  // replies in a row with refused calls
	mostSeenResults     = 20 // different results remembered of a call, the latest
)

// OverLimit is a call that must not run: its API used up its calls for the
// run, or, when Stale, it keeps returning nothing new. With a Conflict it sends
// arguments together that its API already refused together.
type OverLimit struct {
	ID       string
	Stale    bool
	Limit    float64
	Conflict []string
}

func (o OverLimit) explain(call *js.Object) string {
	api, limit := js.String(call.Get("apiName")), js.String(o.Limit)
	if len(o.Conflict) > 0 {
		return "Tool call not executed: " + api + " already refused " + together(o.Conflict) + ", and this call sends them together again. Leave out at least one of them, as the parameter descriptions say, then call it again. Changing other arguments does not help."
	}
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
	unwanted := map[any]bool{}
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
			unwanted[call.Get("id")] = true
		}
	}
	conflicting := map[any]bool{}
	for _, item := range calls {
		call := js.AsObject(item)
		if unwanted[call.Get("id")] {
			continue
		}
		if conflict := conflictIn(guard, call); conflict != nil {
			refused = append(refused, OverLimit{ID: js.String(call.Get("id")), Conflict: conflict})
			refusedCalls = append(refusedCalls, call)
			conflicting[call.Get("id")] = true
		}
	}
	maps.Copy(unwanted, conflicting)

	results := recordResults(guard, messages)
	pending := []any{}
	stale := map[any]bool{}
	for _, item := range calls {
		call := js.AsObject(item)
		if unwanted[call.Get("id")] {
			continue
		}
		if repeats, ok := results.repeats(call); ok && repeats >= repeatLimit {
			refused = append(refused, OverLimit{ID: js.String(call.Get("id")), Stale: true, Limit: repeats})
			refusedCalls = append(refusedCalls, call)
			stale[call.Get("id")] = true
		}
	}
	for _, item := range calls {
		if id := get(item, "id"); !unwanted[id] && !stale[id] {
			pending = append(pending, id)
		}
	}

	rounds := 0.0
	if len(refused) > 0 {
		rounds = number(guard.Get("overBudgetRounds")) + 1
	}
	var limits Limits
	failing := stuck(guard, calls)
	switch {
	case aborted:
	case repeated:
		limits.Stop = fmt.Sprintf("Stopped after the same tool call was requested %d consecutive times.", repeatLimit)
	case len(calls) > burstLimit:
		limits.Stop = fmt.Sprintf("Stopped after %d tool calls were requested in one turn (limit %d).", len(calls), burstLimit)
	case failing != "":
		limits.Stop = failing
	case rounds > ignoredRefusalLimit && len(refused[0].Conflict) > 0:
		limits.Stop = text("Stopped after ", refusedCalls[0].Get("apiName"), " kept being called with ", together(refused[0].Conflict), ", which it refuses.")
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
	if conflicts := guard.Get("argumentConflicts"); js.Truthy(conflicts) {
		next.Set("argumentConflicts", conflicts)
	}
	if streaks := guard.Get("errorStreaks"); js.Truthy(streaks) {
		next.Set("errorStreaks", streaks)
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
	call   *js.Object
	callID any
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
		results = append(results, toolResult{call, callID, key, shortHash(source)})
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
	entries *js.Object
	novel   float64
	visible map[any]bool
}

// recordResults adds the results of the previous reply's calls.
func recordResults(guard *js.Object, messages []any) *resultHistory {
	h := &resultHistory{js.AsObject(guard.Get("staleResults")).Clone(), number(guard.Get("novelResults")), map[any]bool{}}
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
