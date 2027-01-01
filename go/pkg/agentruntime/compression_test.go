package agentruntime

import (
	"errors"
	"slices"
	"strings"
	"testing"

	rows "github.com/lobehub/lobehub/go/pkg/conversationflow"
	"github.com/lobehub/lobehub/go/pkg/js"
)

func modelOf(value any) Model {
	return Model{js.AsString(get(value, "provider")), js.AsString(get(value, "model"))}
}

func TestCompression(t *testing.T) {
	compare(t, "compression", map[string]answer{
		"request": func(in *js.Object) (any, error) {
			return RequestTokens(messagesOf(in), array(in.Get("tools"))), nil
		},
		"context": func(in *js.Object) (any, error) {
			var totals []any
			for _, count := range countMessages(messagesOf(in), stringsOf(in.Get("previews"))) {
				totals = append(totals, count.total())
			}
			return totals, nil
		},
		"cut": func(in *js.Object) (any, error) {
			return float64(cutHistory(array(in.Get("rows")), in.Get("keep").(float64))), nil
		},
		"files": func(in *js.Object) (any, error) {
			return attachmentText(in.Get("message"), stringsOf(in.Get("previews"))), nil
		},
		"previews": func(in *js.Object) (any, error) {
			return list(PlanPreviews(messagesOf(in), array(in.Get("tools")), in.Get("threshold").(float64))), nil
		},
		"threshold": func(in *js.Object) (any, error) {
			threshold := CompressionThreshold(in.Get("window"), messagesOf(in))
			return []any{threshold, KeepRecentTokens(threshold)}, nil
		},
		"choose": func(in *js.Object) (any, error) {
			rates := array(in.Get("rates"))
			choice := ChooseCompression(CompressionInput{
				Accounting: js.AsObject(in.Get("accounting")), Messages: messagesOf(in), Previews: stringsOf(in.Get("previews")),
				Window: in.Get("window"), Model: modelOf(in.Get("model")), PendingID: js.AsString(in.Get("pendingId")),
				Summarizer: modelOf(in.Get("summarizer")), ModelRate: rates[0], SummarizerRate: rates[1], Now: testClock,
			})
			if choice == nil {
				return nil, nil
			}
			cache := js.Obj()
			if choice.Cache.Gap != nil {
				cache.Set("gapMs", choice.Cache.Gap)
			}
			cache.Set("ttlMs", choice.Cache.TTL).Set("warm", choice.Cache.Warm)
			return js.Obj("cache", cache, "cheapModelOnly", choice.CheapOnly, "tokens", choice.Tokens), nil
		},
		"compress": func(in *js.Object) (any, error) {
			plan := PlanSummary(messagesOf(in), array(in.Get("rows")), in.Get("threadId"), in.Get("keep").(float64))
			if plan == nil {
				return nil, nil
			}
			choice := Compression{Cache: Cache{Warm: in.Get("warm") == true}, CheapOnly: in.Get("cheapOnly") == true}
			attempts := []any{}
			var instruction, hasKept any
			for _, attempt := range SummaryAttempts(choice, modelOf(in.Get("model")), modelOf(in.Get("summarizer")), in.Get("toolChoice")) {
				attempts = append(attempts, js.Obj("strategy", attempt.Strategy, "model", attempt.Model.ID, "provider", attempt.Model.Provider))
				if attempt.Strategy == "warm_prefix" {
					_, ending, _ := strings.Cut(plan.Instruction(), "closing remarks or questions.")
					instruction = ending
				} else {
					hasKept = len(plan.Kept) > 0 || plan.User != nil
				}
			}
			out := js.Obj("attempts", attempts, "groupIds", list(plan.SourceGroupIDs), "hasKept", hasKept, "instruction", instruction, "messageIds", list(plan.MessageIDs))
			if len(attempts) > 0 {
				messages := plan.Messages(array(in.Get("stored")), "new")
				// The engine keeps its own list while a message in it is not stored.
				if current := messagesOf(in); rows.Unstored(current) {
					stored := array(in.Get("stored"))
					group := js.AsObject(find(stored, "id", "new"))
					// Unlike a database, the made up one can still show what was summarized.
					taken := slices.DeleteFunc(list(plan.MessageIDs), func(id any) bool { return find(stored, "id", id) != nil })
					memory := &rows.Memory{History: current}
					messages = memory.Compress(group, taken, list(plan.SourceGroupIDs), array(in.Get("rows"))).Messages()
					// Only its place is asked for here. A database would fill in the row.
					messages[slices.IndexFunc(messages, func(message any) bool { return get(message, "id") == "new" })] = group
				}
				out.Set("messages", messages).Set("parentId", coalesce(plan.ParentID, nil))
			}
			return out, nil
		},
		"summarize": func(in *js.Object) (any, error) {
			plan := &SummaryPlan{}
			if in.Get("kept") == true {
				plan.User = js.Obj()
				withRow := &SummaryPlan{Kept: []any{js.Obj()}}
				if !slices.Equal(js.Stringify(plan.Request(nil, "")), js.Stringify(withRow.Request(nil, ""))) {
					return nil, errors.New("a kept row is not mentioned like a kept user message")
				}
			}
			return plan.Request(messagesOf(in), js.AsString(in.Get("existing")))[1], nil
		},
		"instruction": func(in *js.Object) (any, error) {
			first, tools := js.AsObject(in.Get("keptTailStart")), []any{}
			for _, name := range array(first.Get("toolNames")) {
				tools = append(tools, js.Obj("apiName", name))
			}
			plan := &SummaryPlan{Kept: slices.Repeat([]any{first.With("tools", tools)}, int(in.Get("keptRecentMessageCount").(float64)))}
			if in.Get("hasPreservedUserMessage") == true {
				plan.User = js.Obj("id", "user")
			}
			_, ending, _ := strings.Cut(plan.Instruction(), "closing remarks or questions.")
			return ending, nil
		},
		"emptySummary": func(*js.Object) (any, error) { return EmptySummaryText, nil },
		"prompts": func(*js.Object) (any, error) {
			plan := &SummaryPlan{}
			return []any{plan.Request(nil, "")[0], plan.Instruction()}, nil
		},
		"resources": func(in *js.Object) (any, error) {
			return orNull(CompressionResources(messagesOf(in), array(in.Get("previous")))), nil
		},
		"rate": func(in *js.Object) (any, error) { return InputRate(in), nil },
	})
}
