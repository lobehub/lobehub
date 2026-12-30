package modelclient

import (
	"errors"
	"net/http"
	"slices"
	"strings"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentruntime/engine"
	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

// modelKeys name the model of a request in the details of an error.
var modelKeys = []string{"model", "pricingModel", "requestModel", "resolvedModel", "routingModel"}

// otherNames are the names that an error replaces by the selected one: those the
// gateway lists and, for Auto, those of the route. It is nil if the error stays as
// it is.
func otherNames(request *engine.Request, route *agentruntimev1.ModelRoute, header http.Header) []string {
	if request.Model == "" {
		return nil
	}
	var names []string
	add := func(value any) {
		if name := js.AsString(value); name != "" && name != request.Model {
			names = append(names, name)
		}
	}
	listed, _ := js.Parse(header.Get(namesHeader))
	list, ok := js.AsArray(listed)
	if ok {
		names = []string{}
	}
	for _, name := range list {
		add(name)
	}
	if request.Model == autoModel {
		options, _ := js.Parse(route.GetOptionsJson())
		add(route.GetModel())
		add(js.AsObject(js.AsObject(options).Get("modelIdMapping")).Get(route.GetModel()))
	}
	return names
}

// renamed is an error that says selected wherever it had one of the names, and in
// the fields that name a model. It has no raw chunk.
func renamed(err error, selected string, names []string) error {
	var failure *modelruntime.Failure
	if names == nil || !errors.As(err, &failure) {
		return err
	}
	// One name can be a part of the other.
	slices.SortFunc(names, func(a, b string) int { return len(b) - len(a) })
	r := renaming{selected, names}
	out := *failure
	out.Message = r.text(failure.Message)
	out.Detail, out.Cause = r.object(failure.Detail), r.object(failure.Cause)
	return &out
}

type renaming struct {
	selected string
	names    []string
}

func (r renaming) text(text string) string {
	for _, name := range r.names {
		text = strings.ReplaceAll(text, name, r.selected)
	}
	return text
}

func (r renaming) object(from *js.Object) *js.Object {
	if from == nil {
		return nil
	}
	out := js.Obj()
	for key, value := range from.All() {
		_, text := value.(string)
		switch {
		case key == "chunk":
		case text && slices.Contains(modelKeys, key):
			out.Set(key, r.selected)
		default:
			out.Set(key, r.value(value))
		}
	}
	return out
}

func (r renaming) value(value any) any {
	switch value := value.(type) {
	case string:
		return r.text(value)
	case *js.Object:
		return r.object(value)
	case []any:
		out := make([]any, len(value))
		for i, item := range value {
			out[i] = r.value(item)
		}
		return out
	}
	return value
}
