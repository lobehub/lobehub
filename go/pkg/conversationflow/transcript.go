// Package conversationflow keeps the conversation of a running turn: the history
// LobeHub sent with the turn, and the rows the turn added. The rules and the
// context engine read it in the grouped form LobeHub reads it back from its
// database before every step.
package conversationflow

import (
	"cmp"
	"iter"
	"slices"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// Transcript is not safe for concurrent use. The messages it hands out are
// never changed afterwards.
type Transcript struct {
	// Base is the history, answers with tools grouped.
	Base []any
	// Rows are the messages of this turn as the database stores them, and what
	// others said meanwhile, see Join.
	Rows []any
}

// joined is the role of a row that holds a message of somebody else, such as
// the member of a group that the turn called on.
const joined = "joined"

// Join makes the row for a message of somebody else. The message has the form
// of the history and stays a message of its own.
func Join(message *js.Object) *js.Object {
	return js.Obj("id", message.Get("id"), "role", joined, "message", message)
}

// JoinAfter is Join for a message that was begun before the turn took it in. It
// stands right after the message with this ID.
func JoinAfter(message *js.Object, after any) *js.Object {
	return Join(message).Set("after", after)
}

// Knows reports whether a message is in the conversation, by itself or joined.
func (t *Transcript) Knows(messageID any) bool {
	known := func(message any) bool { return id(message) == messageID }
	return slices.ContainsFunc(t.Base, known) || slices.ContainsFunc(t.Rows, known)
}

// started is the history with the messages of others that stand in it, and the
// other rows.
func (t *Transcript) started() (history, rows []any) {
	history = slices.Clone(t.Base)
	rows = slices.DeleteFunc(slices.Clone(t.Rows), func(r any) bool {
		row := obj(r)
		if row.Get("role") != joined || !row.Has("after") {
			return false
		}
		at := slices.IndexFunc(history, func(message any) bool { return id(message) == row.Get("after") })
		if at >= 0 {
			history = slices.Insert(history, at+1, row.Get("message"))
		}
		return at >= 0
	})
	return history, rows
}

// Shown are the rows with the messages of others as themselves.
func Shown(rows []any) []any {
	out := slices.Clone(rows)
	for i, r := range out {
		if obj(r).Get("role") == joined {
			out[i] = obj(r).Get("message")
		}
	}
	return out
}

func obj(value any) *js.Object { return js.AsObject(value) }

func list(value any) []any { l, _ := js.AsArray(value); return l }

func id(value any) any { return obj(value).Get("id") }

// Put adds a row, or replaces the one with its id.
func (t *Transcript) Put(row *js.Object) {
	if i := slices.IndexFunc(t.Rows, func(r any) bool { return id(r) == row.Get("id") }); i >= 0 {
		t.Rows = slices.Clone(t.Rows)
		t.Rows[i] = row
		return
	}
	t.Rows = append(t.Rows, row)
}

// Remove drops a row of this turn.
func (t *Transcript) Remove(rowID string) {
	t.Rows = slices.DeleteFunc(slices.Clone(t.Rows), func(r any) bool { return id(r) == rowID })
}

// Row finds a row by its id. Rows inside a group are rebuilt.
func (t *Transcript) Row(rowID string) *js.Object {
	for _, r := range slices.Concat(t.Flat(), t.Base) {
		if id(r) == rowID {
			return obj(r)
		}
	}
	return nil
}

// Settle stores what became of a call: its result, its intervention, or both.
// The row may be one of an earlier turn.
func (t *Transcript) Settle(rowID string, change *js.Object) {
	for _, r := range t.Rows {
		if id(r) == rowID {
			t.Put(obj(r).Clone().Assign(change))
			return
		}
	}
	for i, m := range t.Base {
		if id(m) == rowID {
			t.Base = slices.Clone(t.Base)
			t.Base[i] = obj(m).Clone().Assign(change)
			return
		}
		blocks := list(obj(m).Get("children"))
		for j, b := range blocks {
			tools := list(obj(b).Get("tools"))
			k := slices.IndexFunc(tools, func(tool any) bool { return obj(tool).Get("result_msg_id") == rowID })
			if k < 0 {
				continue
			}
			tools, blocks, t.Base = slices.Clone(tools), slices.Clone(blocks), slices.Clone(t.Base)
			tools[k] = answered(obj(tools[k]), toolRow(obj(tools[k]), obj(b)).Assign(change))
			blocks[j] = obj(b).With("tools", tools)
			t.Base[i] = obj(m).With("children", blocks)
			return
		}
	}
}

// byStart orders messages by when they were begun. Those of one conversation
// all have the same form of time.
func byStart(a, b any) int {
	x, y := obj(a).Get("createdAt"), obj(b).Get("createdAt")
	if m, ok := x.(float64); ok {
		n, _ := y.(float64)
		return cmp.Compare(m, n)
	}
	return cmp.Compare(js.AsString(x), js.AsString(y))
}

// Messages is the whole conversation, answers with tools grouped.
func (t *Transcript) Messages() []any {
	out, rows := t.started()
	for from := 0; from < len(rows); {
		if obj(rows[from]).Get("role") == "user" {
			out = append(out, rows[from])
			from++
			continue
		}
		to := from
		for to < len(rows) && obj(rows[to]).Get("role") != "user" {
			to++
		}
		// Others answer after everything that the turn did in between.
		var chain, others []any
		for _, r := range rows[from:to] {
			if obj(r).Get("role") == joined {
				others = append(others, obj(r).Get("message"))
			} else {
				chain = append(chain, r)
			}
		}
		slices.SortStableFunc(others, byStart)
		if len(chain) == 0 {
			out = append(out, others...)
			from = to
			continue
		}
		if from == 0 && len(out) > 0 && continues(obj(out[len(out)-1]), obj(chain[0])) {
			last, steps := obj(out[len(out)-1]), stepsOf(out[len(out)-1], chain)
			if steps > 0 {
				out[len(out)-1] = group(answerOf(last), slices.Concat(attached(list(last.Get("children")), chain[:steps]), blocks(chain[:steps])))
			}
			chain = chain[steps:]
		}
		if len(chain) > 0 {
			// The history can end with the first steps of the same answer.
			for from == 0 && len(out) > 0 && obj(out[len(out)-1]).Get("role") == "assistant" && stepsOf(out[len(out)-1], chain) == len(chain) && id(out[len(out)-1]) == obj(chain[0]).Get("parentId") {
				chain, out = slices.Concat(out[len(out)-1:], chain), out[:len(out)-1]
			}
			asked := slices.ContainsFunc(out, func(m any) bool {
				return obj(m).Get("role") == "user" && id(m) == obj(chain[0]).Get("parentId")
			})
			out = append(out, grouped(chain, asked)...)
		}
		out = append(out, others...)
		from = to
	}
	return out
}

// Flat is the conversation as single rows, which is how it is stored. Older
// summaries stay what they are.
func (t *Transcript) Flat() []any {
	history, rows := t.started()
	out := flat([]any{}, history)
	for _, r := range rows {
		if obj(r).Get("role") == joined {
			out = flat(out, []any{obj(r).Get("message")})
		} else {
			out = append(out, r)
		}
	}
	return out
}

func flat(out, messages []any) []any {
	for _, m := range messages {
		message := obj(m)
		if !js.Truthy(message.Get("children")) {
			out = append(out, m)
			continue
		}
		parent := message.Get("parentId")
		for i, b := range list(message.Get("children")) {
			block := obj(b)
			if i == 1 {
				message = message.Without("error", "search") // Those are of the first step.
			}
			row := message.Without("children", "metadata", "usage", "performance", "signalCallbacks").Assign(block)
			// The group names a model for all of its steps, even for one that has none.
			extra := obj(row.Get("extra"))
			for _, key := range []string{"model", "provider"} {
				if !block.Has(key) && row.Has(key) {
					row.Set(key, nil)
				}
				if extra.Has(key) {
					extra = extra.With(key, row.Get(key))
					row.Set("extra", extra)
				}
			}
			row.Set("role", "assistant").Set("parentId", parent)
			parent = block.Get("id")
			if tools := list(block.Get("tools")); len(tools) > 0 {
				calls := make([]any, len(tools))
				for i, tool := range tools {
					calls[i] = obj(tool).Without("intervention", "result")
				}
				row.Set("tools", calls)
			}
			out = append(out, row)
			for _, tool := range list(block.Get("tools")) {
				if js.Truthy(obj(tool).Get("result")) {
					result := toolRow(obj(tool), block)
					if thread := message.Get("threadId"); !js.IsUndefined(thread) {
						result.Set("threadId", thread)
					}
					out = append(out, result)
					parent = obj(tool).Get("result_msg_id")
				}
			}
		}
	}
	return out
}

func toolRow(tool, block *js.Object) *js.Object {
	result := obj(tool.Get("result"))
	row := js.Obj("id", result.Get("id"), "role", "tool", "content", result.Get("content"), "parentId", block.Get("id"),
		"tool_call_id", tool.Get("id"), "plugin", tool.Without("intervention", "result", "result_msg_id"))
	for to, from := range map[string]any{
		"createdAt": result.Get("createdAt"), "pluginState": result.Get("state"), "pluginError": result.Get("error"),
		"pluginIntervention": tool.Get("intervention"), "contentLength": result.Get("contentLength"),
	} {
		if !js.IsUndefined(from) {
			row.Set(to, from)
		}
	}
	return row
}

// answerOf is a group without the totals of its steps.
func answerOf(group *js.Object) *js.Object {
	answer := js.Obj()
	for key, value := range group.All() {
		if key == "children" {
			break
		}
		answer.Set(key, value)
	}
	return answer
}

// stepsOf is the number of rows that belong to an answer: all of them, or those
// before the first answer of another agent, such as another member of a group.
// Only answers tell; a result is of the answer that asked for it.
func stepsOf(answer any, rows []any) int {
	next := slices.IndexFunc(rows, func(r any) bool {
		return obj(r).Get("role") == "assistant" && js.Coalesce(obj(r).Get("agentId"), nil) != js.Coalesce(obj(answer).Get("agentId"), nil)
	})
	if next < 0 {
		return len(rows)
	}
	return next
}

// continues reports whether a row goes on with the group that ends the history,
// as after an approval.
func continues(last, row *js.Object) bool {
	for _, b := range list(last.Get("children")) {
		block := obj(b)
		if row.Get("parentId") == block.Get("id") {
			return true
		}
		for _, tool := range list(block.Get("tools")) {
			if row.Get("parentId") == obj(tool).Get("result_msg_id") {
				return true
			}
		}
	}
	return false
}

// grouped joins an answer in several steps into one message. The steps before
// the first call are part of it only while their question is there.
func grouped(chain []any, asked bool) []any {
	first := slices.IndexFunc(chain, func(r any) bool { return len(list(obj(r).Get("tools"))) > 0 })
	alone := first
	if first < 0 {
		alone = len(chain)
	} else if asked {
		alone = 0
	}
	out := make([]any, alone)
	for i, r := range chain[:alone] {
		out[i] = r
		if used := obj(obj(r).Get("metadata")).Get("usage"); !js.Truthy(obj(r).Get("usage")) && js.Truthy(used) {
			out[i] = obj(r).With("usage", used)
		}
	}
	if first < 0 {
		return out
	}
	return append(out, group(obj(chain[alone]), blocks(chain[alone:])))
}

// resultsOf finds the results among rows by their answer and call.
func resultsOf(rows []any) map[[2]any]*js.Object {
	results := map[[2]any]*js.Object{}
	for _, r := range rows {
		if row := obj(r); row.Get("role") == "tool" {
			results[[2]any{row.Get("parentId"), row.Get("tool_call_id")}] = row
		}
	}
	return results
}

// attached are the steps of the history with the results that came since.
func attached(steps, rows []any) []any {
	results := resultsOf(rows)
	steps = slices.Clone(steps)
	for i, s := range steps {
		tools := list(obj(s).Get("tools"))
		for k, tool := range tools {
			if row := results[[2]any{id(s), id(tool)}]; row != nil {
				tools = slices.Clone(tools)
				tools[k] = answered(obj(tool), row)
				steps[i] = obj(s).With("tools", tools)
			}
		}
	}
	return steps
}

func blocks(chain []any) []any {
	results := resultsOf(chain)
	var out []any
	for _, r := range chain {
		answer := obj(r)
		if answer.Get("role") != "assistant" {
			continue
		}
		usage, performance, other := splitMetadata(obj(answer.Get("metadata")))
		block := js.Obj("content", js.Or(answer.Get("content"), ""), "id", answer.Get("id"))
		put := func(key string, value any) {
			if l, ok := js.AsArray(value); js.Truthy(value) && (!ok || len(l) > 0) {
				block.Set(key, value)
			}
		}
		put("error", answer.Get("error"))
		put("fileList", answer.Get("fileList"))
		put("imageList", answer.Get("imageList"))
		put("performance", js.Or(answer.Get("performance"), performance))
		// Signed reasoning goes back only to the kind of model it is of.
		put("model", answer.Get("model"))
		put("provider", answer.Get("provider"))
		put("reasoning", answer.Get("reasoning"))
		var tools []any
		for _, tool := range list(answer.Get("tools")) {
			if row := results[[2]any{answer.Get("id"), obj(tool).Get("id")}]; row != nil {
				tool = answered(obj(tool), row)
			}
			tools = append(tools, tool)
		}
		put("tools", tools)
		put("usage", js.Or(answer.Get("usage"), usage))
		put("metadata", other)
		if created := answer.Get("createdAt"); !js.IsUndefined(created) {
			block.Set("createdAt", created)
		}
		out = append(out, block)
	}
	return out
}

// answered is a call with the result of its row.
func answered(tool, row *js.Object) *js.Object {
	result := js.Obj("content", js.Or(row.Get("content"), ""), "id", row.Get("id"))
	if length, ok := row.Get("contentLength").(float64); ok {
		result.Set("contentLength", length)
	}
	if created := row.Get("createdAt"); !js.IsUndefined(created) {
		result.Set("createdAt", created)
	}
	if err := js.Or(row.Get("pluginError"), row.Get("error")); js.Truthy(err) {
		result.Set("error", err)
	}
	if state := row.Get("pluginState"); js.Truthy(state) {
		result.Set("state", state)
	}
	return tool.Without("intervention", "result", "result_msg_id").With("intervention", row.Get("pluginIntervention"), "result", result, "result_msg_id", row.Get("id"))
}

var tokenFields = []string{
	"acceptedPredictionTokens", "inputAudioTokens", "inputCacheMissTokens", "inputCachedTokens", "inputCitationTokens",
	"inputImageTokens", "inputTextTokens", "inputVideoTokens", "inputToolTokens", "inputWriteCacheTokens", "outputAudioTokens",
	"outputImageTokens", "outputReasoningTokens", "outputTextTokens", "rejectedPredictionTokens", "totalInputTokens",
	"totalOutputTokens", "totalTokens",
}

// summedFields are added up over the steps of a group. LobeHub leaves the 1-hour
// cache writes out of the usage it finds loose in the metadata.
var summedFields = append(
	slices.Insert(slices.Clone(tokenFields), slices.Index(tokenFields, "outputAudioTokens"), "inputWriteCacheTokens1h"), "cost", "credits",
)

// usageFields has the order in which they are copied.
var usageFields = slices.Insert(slices.Clone(tokenFields), 1, "cost")

var performanceFields = []string{"duration", "latency", "tps", "ttft"}

var accounting = func() map[string]bool {
	known := map[string]bool{"usage": true, "performance": true}
	for _, field := range slices.Concat(usageFields, performanceFields) {
		known[field] = true
	}
	return known
}()

// splitMetadata takes the usage and the speed out of the metadata of an answer.
func splitMetadata(metadata *js.Object) (usage, performance, other any) {
	if metadata == nil {
		return js.Undefined, js.Undefined, js.Undefined
	}
	pick := func(key string, fields []string) any {
		out := js.Obj().Assign(obj(metadata.Get(key)))
		for _, field := range fields {
			if value := metadata.Get(field); !js.IsUndefined(value) && js.IsUndefined(out.Get(field)) {
				out.Set(field, value)
			}
		}
		if out.Len() == 0 {
			return js.Undefined
		}
		return out
	}
	rest := js.Obj()
	for key, value := range metadata.All() {
		if !accounting[key] {
			rest.Set(key, value)
		}
	}
	other = js.Undefined
	if rest.Len() > 0 {
		other = rest
	}
	return pick("usage", usageFields), pick("performance", performanceFields), other
}

// ownMetadata stays with the step it belongs to.
var ownMetadata = map[string]bool{"finishType": true, "promptCache": true, "promptCacheEstimate": true, "signal": true}

func group(first *js.Object, children []any) *js.Object {
	children = slices.Clone(children)
	usage, performance := totals(children)
	shared := js.Obj()
	for _, c := range children {
		for key, value := range properties(obj(c).Get("metadata")) {
			if !ownMetadata[key] {
				shared.Set(key, value)
			}
		}
	}
	if shared.Len() > 0 {
		for i, c := range children {
			own := js.Obj()
			for key, value := range properties(obj(c).Get("metadata")) {
				if i == 0 || ownMetadata[key] && !js.IsUndefined(value) {
					own.Set(key, value)
				}
			}
			if i == 0 {
				own.Assign(shared)
			}
			if own.Len() == 0 {
				children[i] = obj(c).Without("metadata")
			} else {
				children[i] = obj(c).With("metadata", own)
			}
		}
	}
	supervisor := first.Get("role") == "supervisor" || obj(first.Get("metadata")).Get("orchestrationRole") == "supervisor" ||
		js.Truthy(obj(first.Get("metadata")).Get("isSupervisor"))
	out := first.With("children", children, "content", "", "role", "assistantGroup")
	for _, key := range []string{"imageList", "metadata", "reasoning", "tools"} {
		out.Delete(key)
	}
	// Those of the first step, else of the last one that has any.
	for _, key := range []string{"model", "provider"} {
		if js.Truthy(obj(children[0]).Get(key)) {
			continue
		}
		for _, c := range slices.Backward(children) {
			if value := obj(c).Get(key); js.Truthy(value) {
				out.Set(key, value)
				break
			}
		}
	}
	if performance != nil {
		out.Set("performance", performance)
	}
	if usage != nil {
		out.Set("usage", usage)
	}
	for _, child := range slices.Backward(children) {
		if cache := obj(obj(child).Get("metadata")).Get("promptCache"); js.Truthy(cache) {
			shared.Set("promptCache", cache)
			break
		}
	}
	if shared.Len() > 0 {
		out.Set("metadata", shared)
	}
	if supervisor {
		out.Set("role", "supervisor")
		out.Set("metadata", js.Obj().Assign(shared).Assign(js.Obj("isSupervisor", true, "orchestrationRole", "supervisor")))
	}
	return out
}

// totals adds up the steps of an answer.
func totals(children []any) (usage, performance *js.Object) {
	usage, performance = js.Obj(), js.Obj()
	add := func(to *js.Object, key string, value any) {
		if n, ok := value.(float64); ok {
			sum, _ := to.Get(key).(float64)
			to.Set(key, sum+n)
		}
	}
	var tokens, generated float64
	for _, c := range children {
		used, speed := obj(obj(c).Get("usage")), obj(obj(c).Get("performance"))
		for _, field := range summedFields {
			add(usage, field, used.Get(field))
		}
		if speed == nil {
			continue
		}
		if ttft := speed.Get("ttft"); !js.IsUndefined(ttft) && js.IsUndefined(performance.Get("ttft")) {
			performance.Set("ttft", ttft)
		}
		out, counted := used.Get("totalOutputTokens").(float64)
		if took, ok := speed.Get("duration").(float64); ok && counted && out >= 0 && took > 0 {
			tokens, generated = tokens+out, generated+took
		}
		add(performance, "duration", speed.Get("duration"))
		add(performance, "latency", speed.Get("latency"))
	}
	if generated > 0 {
		performance.Set("tps", tokens/generated*1000)
	}
	if usage.Len() == 0 {
		usage = nil
	}
	if performance.Len() == 0 {
		performance = nil
	}
	return usage, performance
}

// properties iterates over an object that may be missing.
func properties(value any) iter.Seq2[string, any] {
	if o := obj(value); o != nil {
		return o.All()
	}
	return func(func(string, any) bool) {}
}
