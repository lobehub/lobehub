package agentruntime

import (
	"slices"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// ConflictOf reads which arguments a tool refused together from the error of a
// failed result. The refusal holds for the whole run whatever the other
// arguments say.
func ConflictOf(result *js.Object) []string {
	if js.Truthy(result.Get("success")) {
		return nil
	}
	var names []string
	for _, item := range array(get(result, "error", "conflictingArguments")) {
		name, ok := item.(string)
		if !ok {
			return nil
		}
		names = append(names, name)
	}
	if len(names) < 2 {
		return nil
	}
	return names
}

// rememberConflicts adds the conflicts the outcomes of a step named to the guard.
func rememberConflicts(guard *js.Object, step []ToolOutcome) *js.Object {
	for _, one := range step {
		if len(one.Conflict) == 0 || one.Success {
			continue
		}
		conflicts, key := js.AsObject(guard.Get("argumentConflicts")).Clone(), apiKey(one.Call)
		known := array(conflicts.Get(key))
		if slices.ContainsFunc(known, func(names any) bool { return slices.Equal(texts(names), one.Conflict) }) {
			continue
		}
		conflicts.Set(key, append(slices.Clone(known), any(anyOf(one.Conflict))))
		if guard == nil {
			guard = js.Obj("counts", js.Obj())
		}
		guard = guard.With("argumentConflicts", conflicts)
	}
	return guard
}

// conflictIn finds arguments the call sends together although its API already
// refused them together. An argument left out can be null or an empty string.
func conflictIn(guard, call *js.Object) []string {
	known := array(get(guard, "argumentConflicts", apiKey(call)))
	if len(known) == 0 {
		return nil
	}
	value, _ := js.Parse(js.AsString(call.Get("arguments")))
	sent := js.AsObject(value)
	for _, item := range known {
		names := texts(item)
		if !slices.ContainsFunc(names, func(name string) bool { return js.Nullish(sent.Get(name)) || sent.Get(name) == "" }) {
			return names
		}
	}
	return nil
}

func together(names []string) string { return strings.Join(names, " and ") + " together" }

func anyOf(names []string) []any {
	out := make([]any, len(names))
	for i, name := range names {
		out[i] = name
	}
	return out
}

func texts(value any) []string {
	var out []string
	for _, item := range array(value) {
		out = append(out, js.AsString(item))
	}
	return out
}
