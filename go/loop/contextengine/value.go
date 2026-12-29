package contextengine

import (
	"strings"

	"github.com/lobehub/lobehub/go/agent/js"
)

// Short forms for reading loosely typed values.

type object = *js.Object

func obj(value any) object { return js.AsObject(value) }

func list(value any) []any {
	items, _ := js.AsArray(value)
	return items
}

// text is the value of a template placeholder.
func text(value any) string { return js.String(value) }

func isString(value any) (string, bool) {
	s, ok := value.(string)
	return s, ok
}

// or is `value || fallback`.
func or(values ...any) any {
	for _, value := range values[:len(values)-1] {
		if js.Truthy(value) {
			return value
		}
	}
	return values[len(values)-1]
}

// first is `a ?? b ?? c`.
func first(values ...any) any {
	for _, value := range values[:len(values)-1] {
		if !js.Nullish(value) {
			return value
		}
	}
	return values[len(values)-1]
}

func number(value any) (float64, bool) {
	n, ok := value.(float64)
	return n, ok
}

// trimmed is `value?.trim()`, "" for anything that is not text.
func trimmed(value any) string { return js.Trim(js.AsString(value)) }

func nonEmpty(value any) bool { return trimmed(value) != "" }

func strs(values []string) []any {
	out := make([]any, len(values))
	for i, value := range values {
		out[i] = value
	}
	return out
}

func mapText(items []any, separator string, render func(object) string) string {
	parts := make([]string, len(items))
	for i, item := range items {
		parts[i] = render(obj(item))
	}
	return strings.Join(parts, separator)
}

func filter(items []any, keep func(object) bool) []any {
	out := []any{}
	for _, item := range items {
		if keep(obj(item)) {
			out = append(out, item)
		}
	}
	return out
}

func find(items []any, match func(object) bool) object {
	for _, item := range items {
		if match(obj(item)) {
			return obj(item)
		}
	}
	return nil
}

// set is a JavaScript Set of strings: unique, in insertion order.
type set struct {
	order []string
	has   map[string]bool
}

func newSet(values ...string) *set {
	s := &set{has: map[string]bool{}}
	s.add(values...)
	return s
}

func (s *set) add(values ...string) {
	for _, value := range values {
		if !s.has[value] {
			s.has[value] = true
			s.order = append(s.order, value)
		}
	}
}

func setOf(values []any) *set {
	s := newSet()
	for _, value := range values {
		if v, ok := isString(value); ok {
			s.add(v)
		}
	}
	return s
}

var (
	xmlAll     = strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;", `"`, "&quot;", "'", "&apos;")
	xmlAttr    = strings.NewReplacer("&", "&amp;", `"`, "&quot;", "<", "&lt;", ">", "&gt;")
	xmlContent = strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;")
)

func escapeXML(value any) string        { return xmlAll.Replace(js.AsString(value)) }
func escapeXMLAttr(value any) string    { return xmlAttr.Replace(js.AsString(value)) }
func escapeXMLContent(value any) string { return xmlContent.Replace(js.AsString(value)) }
