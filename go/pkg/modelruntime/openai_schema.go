package modelruntime

import (
	"slices"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// Port of core/contextBuilders/normalizeToolSchema.ts and of the tool
// conversion in core/protocols/openaiResponses/tools.ts.

func normalizeSchemas(items []any) []any {
	out := make([]any, len(items))
	for i, item := range items {
		out[i] = normalizeToolSchema(item)
	}
	return out
}

func normalizeSchemaMap(value any) any {
	if items, ok := js.AsArray(value); ok { // Object.keys of an array
		out := js.Obj()
		for i, item := range items {
			out.Set(string(js.AppendNumber(nil, float64(i))), normalizeToolSchema(item))
		}
		return out
	}
	record := js.AsObject(value)
	if record == nil {
		return value
	}
	out := js.Obj()
	for key, schema := range record.All() {
		out.Set(key, normalizeToolSchema(schema))
	}
	return out
}

func replaceProperty(o *js.Object, key string, f func(any) any) {
	if o.Has(key) {
		o.Set(key, f(o.Get(key)))
	}
}

// normalizeToolSchema rewrites valid JSON Schema that upstream validators refuse.
func normalizeToolSchema(value any) any {
	if _, ok := value.(bool); ok {
		return js.Obj()
	}
	if items, ok := js.AsArray(value); ok {
		return normalizeSchemas(items)
	}
	schema := js.AsObject(value)
	if schema == nil {
		return value
	}
	out := schema.Clone()
	replaceProperty(out, "properties", normalizeSchemaMap)
	if out.Has("items") {
		out.Set("items", normalizeToolSchema(out.Get("items")))
		if js.IsUndefined(out.Get("type")) {
			out.Set("type", "array")
		}
	}
	list := func(value any) any {
		if items, ok := js.AsArray(value); ok {
			return normalizeSchemas(items)
		}
		return value
	}
	replaceProperty(out, "prefixItems", list)
	replaceProperty(out, "additionalProperties", func(value any) any {
		if _, ok := value.(bool); ok {
			return value
		}
		return normalizeToolSchema(value)
	})
	for _, key := range []string{"anyOf", "oneOf", "allOf"} {
		replaceProperty(out, key, list)
	}
	replaceProperty(out, "definitions", normalizeSchemaMap)
	replaceProperty(out, "$defs", normalizeSchemaMap)
	if options, ok := js.AsArray(out.Get("enum")); ok && len(options) == 0 {
		out.Delete("enum")
	}
	return out
}

func normalizeTools(tools []any) []any {
	return mapObjects(tools, func(tool *js.Object) *js.Object {
		fn := js.AsObject(tool.Get("function"))
		if tool.Get("type") != "function" || !js.Truthy(fn.Get("parameters")) {
			return tool
		}
		return tool.With("function", fn.With("parameters", normalizeToolSchema(fn.Get("parameters"))))
	})
}

var (
	strictUnsupported = []string{"oneOf", "allOf", "not", "if", "then", "else", "dependentRequired", "dependentSchemas", "uniqueItems"}
	strictMaps        = []string{"$defs", "definitions", "dependentSchemas", "patternProperties", "properties"}
	strictChildren    = []string{
		"additionalItems", "additionalProperties", "allOf", "anyOf", "contains", "else", "if", "items", "not", "oneOf",
		"prefixItems", "propertyNames", "then", "unevaluatedItems", "unevaluatedProperties",
	}
)

// tightened reports an object schema that OpenAI's strict mode would change:
// it makes every property required and allows none that is not listed.
func tightened(schema *js.Object) bool {
	if schema.Has("additionalProperties") && schema.Get("additionalProperties") != false {
		return true
	}
	properties := js.AsObject(schema.Get("properties"))
	if properties == nil {
		kinds, _ := js.AsArray(schema.Get("type"))
		return schema.Get("type") == "object" || slices.Contains(kinds, any("object"))
	}
	required, _ := js.AsArray(schema.Get("required"))
	for name := range properties.All() {
		if !slices.Contains(required, any(name)) {
			return true
		}
	}
	return false
}

// breaksStrictMode reports a schema that OpenAI's strict mode cannot enforce as
// it is written.
func breaksStrictMode(value any) bool {
	if items, ok := js.AsArray(value); ok {
		for _, item := range items {
			if breaksStrictMode(item) {
				return true
			}
		}
		return false
	}
	schema := js.AsObject(value)
	if schema == nil {
		return false
	}
	for _, key := range strictUnsupported {
		if schema.Has(key) {
			return true
		}
	}
	if tightened(schema) {
		return true
	}
	for _, key := range strictMaps {
		for _, child := range js.AsObject(schema.Get(key)).All() {
			if breaksStrictMode(child) {
				return true
			}
		}
	}
	for _, key := range strictChildren {
		if breaksStrictMode(schema.Get(key)) {
			return true
		}
	}
	return false
}

// responsesTool turns a Chat Completions tool into a Responses tool.
func responsesTool(tool *js.Object) *js.Object {
	fn := js.AsObject(tool.Get("function"))
	out := js.Obj("type", tool.Get("type")).Assign(fn)
	parameters := fn.Get("parameters")
	if js.Nullish(fn.Get("strict")) && (js.AsObject(parameters).Has("anyOf") || breaksStrictMode(parameters)) {
		out.Set("strict", false)
	}
	return out
}
