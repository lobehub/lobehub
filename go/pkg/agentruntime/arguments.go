package agentruntime

import (
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// EmptyArgumentsReason marks a call that was rejected because its arguments
// arrived empty.
const EmptyArgumentsReason = "tool_arguments_empty"

const emptyArgumentsText = "Tool call rejected: the arguments of this call arrived empty — the parameters were lost before execution, a known failure mode when several tool calls are emitted in parallel. The call was not executed. Call the tool again one call at a time and include the complete arguments JSON for the call."

// SanitizeArguments returns valid JSON for the arguments of a call: the text
// itself, what can be recovered of it, or `{}`.
func SanitizeArguments(arguments any) string {
	source := js.AsString(arguments)
	if source == "" {
		return "{}"
	}
	if _, err := js.Parse(source); err == nil {
		return source
	}
	if recovered, err := js.ParsePartial(source); err == nil && isObjectLike(recovered) {
		return string(js.Stringify(recovered))
	}
	return "{}"
}

// ParseArguments reads the arguments of a call as an object, which is empty
// when they are anything else.
func ParseArguments(arguments any) *js.Object {
	if source, ok := arguments.(string); ok {
		arguments, _ = js.Parse(source)
	}
	if o := js.AsObject(arguments); o != nil {
		return o
	}
	return js.Obj()
}

// EmptyArgumentsText is what the model reads for a call whose arguments
// arrived empty.
func EmptyArgumentsText(call *js.Object) string {
	name := js.String(call.Get("identifier"))
	if api := call.Get("apiName"); js.Truthy(api) {
		name += "." + js.String(api)
	}
	return js.Replace(emptyArgumentsText, "the arguments of this call arrived empty",
		"the arguments of this call (tool: "+name+", call id: "+js.String(call.Get("id"))+") arrived empty")
}

// Keywords that cannot make an object without properties invalid.
var emptyObjectKeywords = map[string]bool{
	"type": true, "properties": true, "required": true, "additionalProperties": true, "patternProperties": true,
	"propertyNames": true, "$schema": true, "$id": true, "$defs": true, "definitions": true, "title": true,
	"description": true, "default": true, "examples": true,
}

func acceptsEmptyObject(schema *js.Object) bool {
	for key := range schema.All() {
		if !emptyObjectKeywords[key] {
			return false
		}
	}
	if kind := schema.Get("type"); !js.IsUndefined(kind) && kind != "object" {
		return false
	}
	required := schema.Get("required")
	items, ok := js.AsArray(required)
	return js.IsUndefined(required) || ok && len(items) == 0
}

func expectsNoArguments(call, manifests *js.Object) bool {
	manifest := js.AsObject(manifests.Get(js.String(call.Get("identifier"))))
	api := find(array(manifest.Get("api")), "name", call.Get("apiName"))
	schema := js.AsObject(coalesce(api.Get("parameters"), manifest.Get("parameters")))
	return schema != nil && acceptsEmptyObject(schema)
}

// PartitionEmptyArguments separates the calls whose arguments were lost from
// those that can run. A tool that needs no arguments gets `{}`.
func PartitionEmptyArguments(calls []any, manifests *js.Object) (empty, executable []any) {
	for _, item := range calls {
		call := js.AsObject(item)
		switch {
		case !isBlank(js.AsString(call.Get("arguments"))):
			executable = append(executable, call)
		case expectsNoArguments(call, manifests):
			executable = append(executable, call.With("arguments", "{}"))
		default:
			empty = append(empty, call)
		}
	}
	return empty, executable
}

// EffectiveManifests is every manifest a run can use, by identifier: the static
// ones, the deferred ones and those a step activated. The state is the run's,
// with `operationToolSet` and `activatedStepTools`.
func EffectiveManifests(state *js.Object) *js.Object {
	tools := js.AsObject(state.Get("operationToolSet"))
	static := js.AsObject(coalesce(tools.Get("manifestMap"), state.Get("toolManifestMap")))
	manifests := static.Clone().Assign(js.AsObject(tools.Get("deferredManifestMap")))
	activated := js.Obj()
	for _, activation := range array(state.Get("activatedStepTools")) {
		if manifest := get(activation, "manifest"); js.Truthy(manifest) {
			activated.Set(js.String(get(activation, "id")), manifest)
		}
	}
	return manifests.Assign(activated)
}

func resourceOf(call *js.Object, argument any) string {
	name := js.AsString(argument)
	if name == "" {
		return ""
	}
	arguments, _ := js.Parse(js.AsString(call.Get("arguments")))
	return js.Trim(js.AsString(get(arguments, name)))
}

// PlanLanes splits a batch into lanes. The calls of a lane run one after
// another; lanes run at the same time. Todo changes and APIs marked `ordered`
// share the first lane, and calls of one tool on the same resource share one.
func PlanLanes(calls []any, manifests *js.Object) [][]any {
	var ordered []any
	var lanes [][]any
	byResource := map[string]int{}
	for _, item := range calls {
		call := js.AsObject(item)
		identifier := js.String(call.Get("identifier"))
		api := find(array(get(manifests.Get(identifier), "api")), "name", call.Get("apiName"))
		if api.Get("ordered") == true || IsTodoChange(call.Get("identifier"), call.Get("apiName")) {
			ordered = append(ordered, call)
			continue
		}
		resource := resourceOf(call, api.Get("serializeBy"))
		key := strings.Join([]string{identifier, resource}, "\x00")
		if at, ok := byResource[key]; ok && resource != "" {
			lanes[at] = append(lanes[at], call)
			continue
		}
		byResource[key] = len(lanes)
		lanes = append(lanes, []any{call})
	}
	if ordered == nil {
		return lanes
	}
	return append([][]any{ordered}, lanes...)
}
