package modelruntime

import (
	"regexp"
	"strconv"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// Port of core/protocols/anthropicMessages/toolUseId.ts.

// acceptedToolUseID is an ID the Messages API accepts for a call that another
// provider numbered. It depends on the ID alone, so a call keeps its ID in every
// later request, which the prompt cache needs.
func acceptedToolUseID(id string) string {
	var b strings.Builder
	for r := range js.CodePoints(id) {
		if r == '-' || r == '_' || r >= '0' && r <= '9' || r >= 'A' && r <= 'Z' || r >= 'a' && r <= 'z' {
			b.WriteRune(r)
			continue
		}
		b.WriteString("_x" + strconv.FormatInt(int64(r), 16) + "_")
	}
	return b.String()
}

// Without (?i), which also folds letters that are not ASCII.
var (
	namesKimi   = regexp.MustCompile(`[kK][iI][mM][iI]|[mM][oO][oO][nN][sS][hH][oO][tT]|^[kK]\d+[pP]\d+$`)
	namesClaude = regexp.MustCompile(`[cC][lL][aA][uU][dD][eE]`)
)

// withAcceptedToolUseIDs rewrites the IDs of calls and of their results. A Kimi
// model gets its own IDs back unchanged. A channel can map the model to another
// one, which decides unless it names neither family, as an endpoint ID does.
func withAcceptedToolUseIDs(messages []any, model, requestModel string) []any {
	if namesKimi.MatchString(requestModel) || namesKimi.MatchString(model) && !namesClaude.MatchString(requestModel) {
		return messages
	}
	accepted := func(object *js.Object, key string) *js.Object {
		if id := js.AsString(object.Get(key)); id != "" {
			if next := acceptedToolUseID(id); next != id {
				return object.With(key, next)
			}
		}
		return object
	}
	return mapped(messages, func(item any) any {
		message := accepted(js.AsObject(item), "tool_call_id")
		if calls := toolCalls(message); len(calls) > 0 {
			message = message.With("tool_calls", mapped(calls, func(call any) any { return accepted(js.AsObject(call), "id") }))
		}
		return message
	})
}
