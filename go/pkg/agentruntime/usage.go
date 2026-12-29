package agentruntime

import "github.com/lobehub/lobehub/go/pkg/js"

// Usage is what a run has used so far, in the stored form: `usage` and `cost`.
// Cost is nil until something costs money.
type Usage struct{ Usage, Cost *js.Object }

func (u Usage) clone() Usage {
	next := Usage{cloneObject(u.Usage), cloneObject(u.Cost)}
	if u.Usage == nil {
		next.Usage = js.Obj(
			"humanInteraction", js.Obj("approvalRequests", 0.0, "promptRequests", 0.0, "selectRequests", 0.0, "totalWaitingTimeMs", 0.0),
			"llm", js.Obj("apiCalls", 0.0, "processingTimeMs", 0.0, "tokens", js.Obj("input", 0.0, "output", 0.0, "total", 0.0)),
			"tools", js.Obj("byTool", []any{}, "totalCalls", 0.0, "totalTimeMs", 0.0),
		)
	}
	return next
}

// charge adds an amount to a part of the cost, `llm` or `tools`, and to its
// entry in the named list.
func (u *Usage) charge(part, entries, key, id string, fresh func() *js.Object, amount float64, now string) *js.Object {
	if u.Cost == nil {
		group := func(list string) *js.Object { return js.Obj(list, []any{}, "currency", "USD", "total", 0.0) }
		u.Cost = js.Obj("calculatedAt", now, "currency", "USD", "llm", group("byModel"), "tools", group("byTool"), "total", 0.0)
	}
	group := js.AsObject(u.Cost.Get(part))
	entry := entryOf(group, entries, key, id, fresh)
	add(entry, "totalCost", amount)
	add(group, "total", amount)
	add(u.Cost, "total", amount)
	u.Cost.Set("calculatedAt", now)
	return entry
}

func entryOf(group *js.Object, entries, key, id string, fresh func() *js.Object) *js.Object {
	items := array(group.Get(entries))
	entry := find(items, key, id)
	if entry == nil {
		entry = fresh()
		group.Set(entries, append(items, entry))
	}
	return entry
}

func add(o *js.Object, key string, amount float64) { o.Set(key, number(o.Get(key))+amount) }

// The order in which merged counts are written.
var tokenFields = []string{
	"inputCachedTokens", "inputCacheMissTokens", "inputWriteCacheTokens", "inputWriteCacheTokens1h", "inputTextTokens",
	"inputImageTokens", "inputAudioTokens",
	"inputVideoTokens", "inputCitationTokens", "inputToolTokens", "outputTextTokens", "outputImageTokens", "outputAudioTokens",
	"outputReasoningTokens", "acceptedPredictionTokens", "rejectedPredictionTokens", "totalInputTokens", "totalOutputTokens", "totalTokens", "cost",
}

// AddModelCall counts one model call. Usage is the call's `usage`, or nil when
// it reported none; attempts is how many requests it took. Now is an ISO time.
func (u Usage) AddModelCall(provider, model string, usage *js.Object, attempts int, now string) Usage {
	next := u.clone()
	llm := js.AsObject(next.Usage.Get("llm"))
	add(llm, "apiCalls", float64(attempts))
	if usage == nil {
		return next
	}
	tokens := js.AsObject(llm.Get("tokens"))
	add(tokens, "input", number(usage.Get("totalInputTokens")))
	if cached := usage.Get("inputCachedTokens"); !js.IsUndefined(cached) {
		add(tokens, "cachedInput", number(cached))
	}
	add(tokens, "output", number(usage.Get("totalOutputTokens")))
	add(tokens, "total", number(usage.Get("totalTokens")))

	cost := number(usage.Get("cost"))
	if cost == 0 {
		return next
	}
	id := provider + "/" + model
	entry := next.charge("llm", "byModel", "id", id, func() *js.Object {
		return js.Obj("id", id, "model", model, "provider", provider, "totalCost", 0.0, "usage", js.Obj())
	}, cost, now)
	previous, merged := js.AsObject(entry.Get("usage")), usage.Clone()
	for _, field := range tokenFields {
		if before, current := previous.Get(field), usage.Get(field); !js.IsUndefined(before) || !js.IsUndefined(current) {
			merged.Set(field, number(before)+number(current))
		}
	}
	entry.Set("usage", merged)
	return next
}

// AddCompression counts one summary of older messages, failed or not, and the
// time it held the run.
func (u Usage) AddCompression(milliseconds float64) Usage {
	next := u.clone()
	before := js.AsObject(next.Usage.Get("compression"))
	next.Usage.Set("compression", js.Obj("count", number(before.Get("count"))+1, "totalTimeMs", number(before.Get("totalTimeMs"))+milliseconds))
	return next
}

// AddToolCall counts one tool call. The name is `identifier/apiName`; now is an
// ISO time.
func (u Usage) AddToolCall(name string, milliseconds float64, success bool, cost float64, now string) Usage {
	next := u.clone()
	tools := js.AsObject(next.Usage.Get("tools"))
	entry := entryOf(tools, "byTool", "name", name, func() *js.Object {
		return js.Obj("calls", 0.0, "errors", 0.0, "name", name, "totalTimeMs", 0.0)
	})
	add(entry, "calls", 1)
	add(entry, "totalTimeMs", milliseconds)
	if !success {
		add(entry, "errors", 1)
	}
	add(tools, "totalCalls", 1)
	add(tools, "totalTimeMs", milliseconds)
	if cost != 0 {
		charged := next.charge("tools", "byTool", "name", name, func() *js.Object {
			return js.Obj("calls", 0.0, "currency", "USD", "name", name, "totalCost", 0.0)
		}, cost, now)
		add(charged, "calls", 1)
	}
	return next
}
