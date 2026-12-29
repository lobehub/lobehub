package contextengine

import (
	"strings"

	"github.com/lobehub/lobehub/go/agent/js"
)

// Text people and models wrote may hold `{{name}}`. A mark between the braces
// keeps those from being filled in like the engine's own placeholders.
const (
	literalMarkOpen  = "\uE000"
	literalMarkClose = "\uE001"
)

func mapMessageText(content any, transform func(string) string) (any, bool) {
	switch content := content.(type) {
	case string:
		next := transform(content)
		return next, next != content
	case []any:
		changed := false
		next := make([]any, len(content))
		for i, item := range content {
			next[i] = item
			part := obj(item)
			before, ok := isString(part.Get("text"))
			if part.Get("type") != "text" || !ok {
				continue
			}
			if after := transform(before); after != before {
				next[i], changed = part.With("text", after), true
			}
		}
		return next, changed
	}
	return content, false
}

func mapConversationText(value any, transform func(string, object) string, skip func(object) bool) (any, bool) {
	message := obj(value)
	if message == nil || skip(message) {
		return value, false
	}
	next, changed := message, false
	if content, ok := mapMessageText(message.Get("content"), func(s string) string { return transform(s, message) }); ok {
		next, changed = next.With("content", content), true
	}
	for _, key := range []string{"children", "members", "tasks"} {
		nested := list(message.Get(key))
		mapped, any := make([]any, len(nested)), false
		for i, item := range nested {
			child, ok := mapConversationText(item, transform, skip)
			mapped[i], any = child, any || ok
		}
		if any {
			next, changed = next.With(key, mapped), true
		}
	}
	return next, changed
}

func hasSelectionTag(node object) bool {
	if node == nil {
		return false
	}
	if node.Get("type") == "action-tag" {
		switch node.Get("actionCategory") {
		case "credential", "skill", "tool":
			return true
		}
	}
	for _, child := range list(node.Get("children")) {
		if hasSelectionTag(obj(child)) {
			return true
		}
	}
	return false
}

// markBraces puts the mark after every brace that another brace follows.
func markBraces(s, brace string) string {
	if !strings.Contains(s, "{{") {
		return s
	}
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		if s[i] == '{' && i+1 < len(s) && s[i+1] == '{' {
			b.WriteString(brace)
		} else {
			b.WriteByte(s[i])
		}
	}
	return b.String()
}

// selectionBlock finds the next block of a skill or tool the person picked. It
// was saved with the message, so its placeholders are the engine's.
func selectionBlock(s string) (start, end int, ok bool) {
	head := systemContextStart + "\n" + contextInstruction + "\n"
	for from := 0; ; {
		at := strings.Index(s[from:], head)
		if at < 0 {
			return 0, 0, false
		}
		start = from + at
		for _, kind := range []string{"skill", "tool"} {
			open := "<selected_" + kind + "_context>\n"
			body := s[start+len(head):]
			if !strings.HasPrefix(body, open) {
				continue
			}
			tail := "\n</selected_" + kind + "_context>\n" + systemContextEnd
			if close := strings.Index(body[len(open):], tail); close >= 0 {
				return start, start + len(head) + len(open) + close + len(tail), true
			}
		}
		from = start + 1
	}
}

func markOutsideSelections(s, brace string) string {
	var b strings.Builder
	for {
		start, end, ok := selectionBlock(s)
		if !ok {
			break
		}
		b.WriteString(markBraces(s[:start], brace))
		b.WriteString(s[start:end])
		s = s[end:]
	}
	b.WriteString(markBraces(s, brace))
	return b.String()
}

// protectLiterals is ConversationLiteralGuardProcessor.
func (e *engine) protectLiterals(s *state) *state {
	s = s.clone()
	serialized := string(js.Stringify(s.messages))
	mark := ""
	for mark == "" || strings.Contains(serialized, mark) {
		mark = literalMarkOpen + e.env.LiteralMark() + literalMarkClose
	}
	for i, item := range s.messages {
		message := obj(item)
		selected := role(message) == "user" && hasSelectionTag(obj(obj(message.Get("editorData")).Get("root")))
		s.messages[i], _ = mapConversationText(item, func(text string, owner object) string {
			if selected && owner == message {
				return markOutsideSelections(text, "{"+mark)
			}
			return markBraces(text, "{"+mark)
		}, func(m object) bool { return role(m) == "system" || role(m) == "tool" })
	}
	s.metadata.Set("conversationLiteralMark", mark)
	return s
}

func restoreLiterals(messages []any, mark string) []any {
	out := make([]any, len(messages))
	for i, item := range messages {
		out[i], _ = mapConversationText(item, func(text string, _ object) string {
			return strings.ReplaceAll(text, "{"+mark, "{")
		}, func(object) bool { return false })
	}
	return out
}
