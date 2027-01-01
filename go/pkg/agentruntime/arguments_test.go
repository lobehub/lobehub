package agentruntime

import (
	"testing"

	"github.com/lobehub/lobehub/go/pkg/js"
)

func TestArguments(t *testing.T) {
	compare(t, "arguments", map[string]answer{
		"sanitize":  func(in *js.Object) (any, error) { return SanitizeArguments(in.Get("arguments")), nil },
		"parse":     func(in *js.Object) (any, error) { return ParseArguments(in.Get("arguments")), nil },
		"emptyText": func(in *js.Object) (any, error) { return EmptyArgumentsText(in), nil },
		"manifests": func(in *js.Object) (any, error) { return EffectiveManifests(in), nil },
		"partitionEmpty": func(in *js.Object) (any, error) {
			empty, executable := PartitionEmptyArguments(array(in.Get("calls")), EffectiveManifests(js.AsObject(in.Get("state"))))
			return js.Obj("emptyArgsCalls", list(empty), "executableCalls", list(executable)), nil
		},
		"lanes": func(in *js.Object) (any, error) {
			lanes := []any{}
			for _, lane := range PlanLanes(array(in.Get("calls")), EffectiveManifests(js.AsObject(in.Get("state")))) {
				lanes = append(lanes, lane)
			}
			return lanes, nil
		},
	})
}
