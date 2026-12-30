package agentruntime

import (
	"math"
	"slices"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// Model names a model of a provider.
type Model struct{ Provider, ID string }

const (
	defaultWindow = 1_000_000
	keepRecent    = 8000

	// An expired prompt cache alone compresses a history this long, after a
	// break this long, if the model is at least this expensive (USD per million
	// input tokens).
	coldTokens = 80_000
	coldIdle   = 3_600_000
	coldRate   = 2
)

// hasSummary reports whether the history was compressed before.
func hasSummary(messages []any) bool {
	var latest any
	for _, message := range messages {
		content := get(message, "content")
		if (get(message, "role") == "compressedGroup" || get(message, "messageGroupType") == "compression") && js.Truthy(content) {
			return true
		}
		if get(message, "role") == "system" && js.Truthy(get(message, "metadata", "compressionSummary")) {
			latest = content
		}
	}
	return js.Truthy(latest)
}

// CompressionThreshold is the number of tokens a request may have before its
// history is compressed: half of the window, or more when it already starts
// with a summary. Window is nil, or not above 0, when the model's is not known.
func CompressionThreshold(window any, messages []any) float64 {
	size, known := window.(float64)
	if !known || !(size > 0) {
		size = defaultWindow
	}
	if hasSummary(messages) {
		return math.Floor(size * 0.65)
	}
	return math.Floor(size * 0.5)
}

// KeepRecentTokens is how much of the latest history stays word for word.
func KeepRecentTokens(threshold float64) float64 {
	return min(keepRecent, math.Floor(threshold*0.15))
}

func isEnough(compressible, threshold float64) bool {
	scaled := max(math.Floor(threshold*0.15), 8000)
	return adjusted(compressible) >= min(scaled, math.Floor(threshold*0.5))
}

// blockedCuts marks the rows that history may not be cut before, because a tool
// result would lose its call.
func blockedCuts(rows []any) []bool {
	blocked := make([]bool, len(rows))
	byID, byCall := map[any]int{}, map[any]int{}
	for i, row := range rows {
		if get(row, "role") == "tool" {
			owner := i
			if found, ok := byCall[get(row, "tool_call_id")]; ok {
				owner = found
			}
			if found, ok := byID[get(row, "parentId")]; ok {
				owner = min(owner, found)
			}
			for cut := min(owner+1, i); cut <= i; cut++ {
				blocked[cut] = true
			}
		}
		if id := get(row, "id"); js.Truthy(id) {
			byID[id] = i
		}
		if get(row, "role") == "assistant" {
			for _, tool := range array(get(row, "tools")) {
				if id := get(tool, "id"); js.Truthy(id) {
					byCall[id] = i
				}
			}
		}
	}
	return blocked
}

// cutHistory returns the first row that stays word for word, or the number of
// rows when none does.
func cutHistory(rows []any, keep float64) int {
	cut, kept := len(rows), 0.0
	if keep <= 0 {
		return cut
	}
	blocked := blockedCuts(rows)
	for i, row := range slices.Backward(rows) {
		count := countMessage(row, nil)
		if kept += count.total(); kept > keep {
			break
		}
		if !blocked[i] {
			cut = i
		}
	}
	return cut
}

// compressible is the size of the history a summary would replace: not the
// latest user message, a single older summary, or the kept end.
func compressible(accounting *js.Object, messages []any, previews []string, keep float64) float64 {
	user, summary, summaries := latestUser(messages), -1, 0
	var rows []any
	var places []int
	for i, message := range messages {
		if get(message, "role") == "compressedGroup" {
			summary, summaries = i, summaries+1
			continue
		}
		rows, places = append(rows, message), append(places, i)
	}
	counts, sum, kept := countMessages(messages, previews), 0.0, 0.0
	for i, count := range counts {
		if i != user && (i != summary || summaries > 1) {
			sum += count.total()
		}
	}
	for _, i := range places[cutHistory(rows, keep):] {
		if i != user {
			kept += counts[i].total()
		}
	}
	number := func(path ...string) float64 { n, _ := get(accounting, path...).(float64); return n }
	assembled := max(0, number("total")-number("system")-number("bySource", "toolDefinition"))
	return max(0, min(assembled, sum)-kept)
}

// Cache tells whether the provider still has the conversation cached.
type Cache struct {
	Warm bool
	// Gap is the time since the last request in milliseconds, nil if unknown.
	Gap any
	TTL float64
}

func cacheTTL(provider string) float64 {
	if provider == "deepseek" {
		return 3_600_000
	}
	return 300_000
}

func millis(value any) (float64, bool) {
	if s := js.AsString(value); s != "" {
		value = js.ParseDate(s)
	}
	n, ok := value.(float64)
	return n, ok && !math.IsNaN(n) && !math.IsInf(n, 0)
}

func lastReply(messages []any, pendingID string) any {
	for _, message := range slices.Backward(messages) {
		role := get(message, "role")
		if (role == "assistant" || role == "assistantGroup" || role == "supervisor") && (pendingID == "" || get(message, "id") != pendingID) {
			return message
		}
	}
	return nil
}

// PromptCache judges the cache by the latest reply in the history, now in
// milliseconds. PendingID is the row that waits for the reply to this request.
func PromptCache(messages []any, model Model, pendingID string, now float64) Cache {
	ttl := cacheTTL(model.Provider)
	last := lastReply(messages, pendingID)
	started, known := millis(get(last, "createdAt"))
	if get(last, "role") != "assistant" {
		for _, step := range slices.Backward(array(get(last, "children"))) {
			if js.Truthy(get(step, "metadata", "promptCache")) {
				last = js.AsObject(step).With(
					"model", js.Coalesce(get(step, "model"), get(last, "model")),
					"provider", js.Coalesce(get(step, "provider"), get(last, "provider")),
				)
				break
			}
		}
	}
	if recorded, ok := get(last, "metadata", "promptCache", "requestStartedAt").(float64); ok {
		started, known, ttl = recorded, true, math.NaN()
		if seconds, ok := get(last, "metadata", "promptCache", "ttlSeconds").(float64); ok {
			ttl = seconds * 1000
		}
	}
	if !known {
		return Cache{TTL: ttl}
	}
	differs := func(value any, name string) bool { return name != "" && js.Truthy(value) && value != name }
	switched := differs(get(last, "model"), model.ID) || differs(get(last, "provider"), model.Provider)
	gap := now - started
	return Cache{Warm: !switched && gap >= 0 && gap <= ttl, Gap: gap, TTL: ttl}
}

// idleTime is the time since the last sign of a request in the history.
func idleTime(messages []any, pendingID string, now float64) (float64, bool) {
	last := lastReply(messages, pendingID)
	latest, known := millis(get(last, "createdAt"))
	note := func(value any) {
		if at, ok := millis(value); ok && (!known || at > latest) {
			latest, known = at, true
		}
	}
	if started, ok := get(last, "metadata", "promptCache", "requestStartedAt").(float64); ok {
		note(started)
	}
	for _, child := range array(get(last, "children")) {
		note(get(child, "createdAt"))
	}
	return now - latest, known
}

// CompressionInput is one assembled request before it is sent.
type CompressionInput struct {
	// Accounting is the RequestTokens of the request.
	Accounting *js.Object
	// Messages is the conversation the request was made from.
	Messages []any
	// Previews are the files the request has as a preview.
	Previews []string
	// Window is the context window of the model, nil when not known.
	Window any
	Model  Model
	// PendingID is the row that waits for the reply to this request, if any.
	PendingID string
	// Summarizer is the cheap model for summaries, and the rates are the input
	// prices of both models from InputRate, nil when not known.
	Summarizer                Model
	ModelRate, SummarizerRate any
	Now                       float64
}

// Compression is the decision to compress history before a request is sent.
type Compression struct {
	Tokens float64
	Cache  Cache
	// CheapOnly forbids a summary by the model of the run: the history still
	// fits, and compressing it only pays off with a cheaper model.
	CheapOnly bool
}

// ChooseCompression decides whether to compress before this request, and
// returns nil when it can be sent. The request right after a compression, done
// or skipped, is sent without asking, and so is every request of an agent that
// turned compression off.
func ChooseCompression(in CompressionInput) *Compression {
	threshold := CompressionThreshold(in.Window, in.Messages)
	keep := KeepRecentTokens(threshold)
	tokens, _ := in.Accounting.Get("total").(float64)
	choice := &Compression{Tokens: tokens, Cache: PromptCache(in.Messages, in.Model, in.PendingID, in.Now)}
	if adjusted(tokens) > threshold && isEnough(compressible(in.Accounting, in.Messages, in.Previews, keep), threshold) {
		return choice
	}
	if gap, known := choice.Cache.Gap.(float64); choice.Cache.Warm || !known || gap < 0 {
		return nil
	}
	if idle, known := idleTime(in.Messages, in.PendingID, in.Now); !known || idle < max(choice.Cache.TTL, coldIdle) {
		return nil
	}
	rate, known := in.ModelRate.(float64)
	cheaper, alsoKnown := in.SummarizerRate.(float64)
	if in.Summarizer == (Model{}) || in.Summarizer == in.Model || !known || !alsoKnown || rate < coldRate || cheaper >= rate {
		return nil
	}
	if size := compressible(in.Accounting, in.Messages, in.Previews, keep); size < coldTokens || !isEnough(size, threshold) {
		return nil
	}
	choice.CheapOnly = true
	return choice
}

// InputRate is the price of a million input tokens in USD on a model card, or
// nil when it has none.
func InputRate(pricing any) any {
	unit := find(array(get(pricing, "units")), "name", "textInput")
	var rate any = js.Undefined
	switch unit.Get("strategy") {
	case "fixed":
		rate = unit.Get("rate")
	case "tiered":
		if tiers := array(unit.Get("tiers")); len(tiers) > 0 {
			rate = get(tiers[0], "rate")
		}
	case "lookup":
		prices := js.AsObject(get(unit, "lookup", "prices"))
		for _, first := range prices.All() {
			rate = first
			break
		}
		if include(array(get(unit, "lookup", "pricingParams")), "ttl") && prices.Has("5m") {
			rate = prices.Get("5m")
		}
	}
	price, ok := rate.(float64)
	if !ok {
		return nil
	}
	if get(pricing, "currency") == "CNY" {
		return price / 7.12
	}
	return price
}
