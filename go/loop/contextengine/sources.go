package contextengine

import (
	"cmp"
	"slices"
	"strings"

	"github.com/lobehub/lobehub/go/agent/js"
)

// isDocumentTool tells whether every id a tool returns names a document or a
// file.
func (p *params) isDocumentTool(identifier any) bool {
	switch p.current(js.AsString(identifier)) {
	case "builtin-knowledge-base", "lobe-agent-documents":
		return true
	}
	return false
}

// documentSources are the agent documents each provider puts into this prompt.
// The others are no sources, so what is checked grows with the prompt and not
// with the number of documents.
func (e *engine) documentSources(messages []any) *sourceMap {
	sources := &sourceMap{ids: map[string][]string{}}
	at := func(positions ...string) (ids []string) {
		for _, position := range positions {
			ids = append(ids, e.documentsShown(position)...)
		}
		return ids
	}
	noted := newSet()
	if e.isAgentMode {
		known := map[any]bool{}
		for _, item := range e.params.documents {
			known[obj(item).Get("id")] = true
		}
		for _, message := range messages {
			for _, change := range listedChanges(list(e.params.documentChanges.Get(text(obj(message).Get("id"))))) {
				// Of a document the agent has no more, a note has only the title.
				if id := obj(change).Get("id"); known[id] {
					noted.add("document:" + text(id))
				}
			}
		}
	}
	sources.set("AgentDocumentChangesInjector", noted.order)
	sources.set("AgentDocumentContextInjector", at("before-first-user"))
	sources.set("AgentDocumentMessageInjector", at("after-first-user", "context-end"))
	sources.set("SystemDocumentSources", at("before-system", "system-append", "system-replace"))
	return sources
}

// documentsShown are the sources of what documentsAt renders. A plain folder is
// not a document.
func (e *engine) documentsShown(position string) (ids []string) {
	docs := e.documentsPlaced(position)
	add := func(items []any) {
		for _, item := range items {
			if id := obj(item).Get("id"); !js.Nullish(id) {
				ids = append(ids, "document:"+text(id))
			}
		}
	}
	add(filter(docs, func(d object) bool { return d.Get("policyLoad") == "always" }))
	index := selectIndexRows(filter(docs, isProgressive), e.injectable)
	add(index.flat)
	for _, f := range index.folders {
		if f.kind == "document" {
			ids = append(ids, "document:"+f.id)
		}
	}
	return ids
}

// listedChanges are the changes a note spells out. The rest are only counted.
func listedChanges(changes []any) []any {
	if len(changes) <= mostChanges {
		return changes
	}
	order := []any{"deleted", "edited", "created"}
	changes = slices.Clone(changes)
	slices.SortStableFunc(changes, func(a, b any) int {
		left, right := obj(a), obj(b)
		return cmp.Or(cmp.Compare(slices.Index(order, left.Get("kind")), slices.Index(order, right.Get("kind"))),
			cmp.Compare(js.AsString(right.Get("updatedAt")), js.AsString(left.Get("updatedAt"))))
	})
	return changes[:mostChanges]
}

// namedDocuments is collectNamedDocumentIds: the ids in tool calls and results
// that look like the id of a document. A tool can show the text of a document
// that the prompt does not list.
func namedDocuments(messages []any) []string {
	ids := newSet()
	add := func(parts ...any) {
		for _, part := range parts {
			if s, ok := isString(part); ok {
				addDocumentIDs(ids, s)
			} else if js.Truthy(part) {
				addDocumentIDs(ids, string(js.Stringify(part)))
			}
		}
	}
	walk(messages, func(node object) {
		if role(node) == "tool" {
			add(node.Get("content"), obj(node.Get("plugin")).Get("arguments"), node.Get("pluginState"))
		} else if _, ok := isString(node.Get("apiName")); ok {
			result := obj(node.Get("result"))
			add(node.Get("arguments"), result.Get("content"), result.Get("state"))
		}
	})
	return ids.order
}

// addDocumentIDs finds what the expression NAMED_ID of LobeHub does. It reads
// every tool result in each request, for which Go's expressions are too slow.
func addDocumentIDs(ids *set, s string) {
	for i := 0; i < len(s); {
		switch c := s[i]; {
		case isHex(c) && isUUID(s[i:]):
			ids.add(strings.ToLower(s[i : i+uuidLength]))
			i += uuidLength
		case c|0x20 == 'd' || c|0x20 == 'f':
			end := i
			if head := s[i:min(i+5, len(s))]; strings.EqualFold(head, "docs_") || strings.EqualFold(head, "file_") {
				for end = i + 5; end < len(s) && isWordByte(s[end]); end++ {
				}
			}
			if end > i+5 {
				ids.add(s[i:end])
				i = end
			} else {
				i++
			}
		default:
			i++
		}
	}
}

const uuidLength = 36

func isUUID(s string) bool {
	if len(s) < uuidLength {
		return false
	}
	for i := range uuidLength {
		switch i {
		case 8, 13, 18, 23:
			if s[i] != '-' {
				return false
			}
		default:
			if !isHex(s[i]) {
				return false
			}
		}
	}
	return true
}

func isHex(c byte) bool {
	return '0' <= c && c <= '9' || 'a' <= c|0x20 && c|0x20 <= 'f'
}

func isWordByte(c byte) bool {
	return '0' <= c && c <= '9' || 'a' <= c|0x20 && c|0x20 <= 'z' || c == '_'
}
