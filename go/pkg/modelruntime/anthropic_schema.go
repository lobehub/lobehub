package modelruntime

import (
	"slices"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
)

var (
	schemaMaps = []string{
		"$defs", "definitions", "properties", "patternProperties", "dependentSchemas", "dependencies",
	}
	schemaChildren = []string{
		"allOf", "anyOf", "oneOf", "prefixItems", "items", "additionalItems", "additionalProperties",
		"unevaluatedProperties", "unevaluatedItems", "contains", "propertyNames", "not", "if", "then", "else",
	}
)

// normalizeAnthropicToolSchema moves root unions, which Claude rejects, into an
// equivalent conditional.
func normalizeAnthropicToolSchema(value any) any {
	schema := js.AsObject(value)
	if schema == nil || !schema.Has("oneOf") && !schema.Has("anyOf") && !schema.Has("allOf") {
		return value
	}
	var moved []string
	constraints := js.Obj()
	for _, key := range []string{"oneOf", "anyOf", "allOf", "if", "then", "else"} {
		if schema.Has(key) {
			moved = append(moved, key)
			constraints.Set(key, schema.Get(key))
		}
	}
	root := schema.Without(moved...)

	var relocate func(value any, isRoot bool) any
	relocate = func(value any, isRoot bool) any {
		if items, ok := js.AsArray(value); ok {
			out := make([]any, len(items))
			for i, item := range items {
				out[i] = relocate(item, false)
			}
			return out
		}
		record := js.AsObject(value)
		if record == nil {
			return value
		}
		if _, ok := record.Get("$id").(string); ok && !isRoot {
			return value
		}
		out := js.Obj()
		for key, child := range record.All() {
			if ref, ok := child.(string); ok && (key == "$ref" || key == "$dynamicRef") {
				if slices.ContainsFunc(moved, func(m string) bool {
					return ref == "#/"+m || strings.HasPrefix(ref, "#/"+m+"/")
				}) {
					out.Set(key, strings.Replace(ref, "#/", "#/if/", 1))
					continue
				}
			}
			if nested := js.AsObject(child); nested != nil && slices.Contains(schemaMaps, key) {
				next := js.Obj()
				for name, schema := range nested.All() {
					next.Set(name, relocate(schema, false))
				}
				out.Set(key, next)
				continue
			}
			if slices.Contains(schemaChildren, key) {
				child = relocate(child, false)
			}
			out.Set(key, child)
		}
		return out
	}
	return relocate(root.Set("if", constraints).Set("then", true).Set("else", false), true)
}
