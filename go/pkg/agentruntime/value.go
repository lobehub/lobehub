// Package agentruntime holds the decisions of the agent loop as functions of plain
// data: what a tool call may do, what the model is told, when a run stops, what
// a call cost, when history is compressed, and which failures are retried. They
// answer exactly like LobeHub's TypeScript runtime, texts and oddities included.
//
// Values and property order follow pkg/js. No function changes its input.
package agentruntime

import (
	"slices"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// get follows a path of properties with optional chaining.
func get(value any, path ...string) any {
	for _, key := range path {
		value = js.AsObject(value).Get(key)
	}
	return value
}

func array(value any) []any {
	items, _ := js.AsArray(value)
	return items
}

// coalesce is `a ?? b ?? ...`.
func coalesce(values ...any) any {
	for _, value := range values[:len(values)-1] {
		if !js.Nullish(value) {
			return value
		}
	}
	return values[len(values)-1]
}

// same is `===` for primitives and objects; two arrays are never the same one.
func same(a, b any) bool {
	if _, ok := a.([]any); ok {
		return false
	}
	return a == b
}

func include(items []any, value any) bool {
	return slices.ContainsFunc(items, func(item any) bool { return same(item, value) })
}

// find returns the first item whose property has the value, or nil.
func find(items []any, key string, value any) *js.Object {
	for _, item := range items {
		if same(get(item, key), value) {
			return js.AsObject(item)
		}
	}
	return nil
}

// isObjectLike is `typeof value === 'object' && value !== null`.
func isObjectLike(value any) bool {
	_, isArray := js.AsArray(value)
	return isArray || js.AsObject(value) != nil
}

func isBlank(s string) bool { return js.Trim(s) == "" }

// list turns a slice into a JavaScript array.
func list[T any](items []T) []any {
	out := make([]any, len(items))
	for i, item := range items {
		out[i] = item
	}
	return out
}

// clone is structuredClone for JSON values.
func clone(value any) any {
	switch v := value.(type) {
	case []any:
		out := make([]any, len(v))
		for i, item := range v {
			out[i] = clone(item)
		}
		return out
	case *js.Object:
		if v == nil {
			return v
		}
		out := &js.Object{}
		for key, item := range v.All() {
			out.Set(key, clone(item))
		}
		return out
	}
	return value
}

func cloneObject(o *js.Object) *js.Object { return js.AsObject(clone(o)) }

// text joins values the way template literals do.
func text(parts ...any) string {
	var b strings.Builder
	for _, part := range parts {
		b.WriteString(js.String(part))
	}
	return b.String()
}
