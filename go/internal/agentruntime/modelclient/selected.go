package modelclient

import (
	"errors"
	"slices"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

// modelKeys name the model of a request in the details of an error.
var modelKeys = []string{"model", "pricingModel", "requestModel", "resolvedModel", "routingModel"}

// unnamed is an error that says Auto wherever it named the model that Auto
// chose, by its id here or by the one the vendor has for it. What the vendor
// sent is left out: the fields in it are the vendor's own.
func unnamed(err error, route, options string) error {
	var failure *modelruntime.Failure
	if !errors.As(err, &failure) {
		return err
	}
	names := []string{route}
	if known, _ := js.Parse(options); known != nil {
		if mapped := js.AsString(js.AsObject(js.AsObject(known).Get("modelIdMapping")).Get(route)); mapped != "" {
			names = append(names, mapped)
		}
	}
	// One name can be a part of the other.
	slices.SortFunc(names, func(a, b string) int { return len(b) - len(a) })
	h := hidden{names}
	shown := *failure
	shown.Message = h.text(failure.Message)
	shown.Detail, shown.Cause = h.object(failure.Detail), h.object(failure.Cause)
	return &shown
}

type hidden struct{ names []string }

func (h hidden) text(text string) string {
	for _, name := range h.names {
		if name != "" {
			text = strings.ReplaceAll(text, name, autoModel)
		}
	}
	return text
}

func (h hidden) object(from *js.Object) *js.Object {
	if from == nil {
		return nil
	}
	out := js.Obj()
	for key, value := range from.All() {
		_, text := value.(string)
		switch {
		case key == "chunk":
		case text && slices.Contains(modelKeys, key):
			out.Set(key, autoModel)
		default:
			out.Set(key, h.value(value))
		}
	}
	return out
}

func (h hidden) value(value any) any {
	switch value := value.(type) {
	case string:
		return h.text(value)
	case *js.Object:
		return h.object(value)
	case []any:
		out := make([]any, len(value))
		for i, item := range value {
			out[i] = h.value(item)
		}
		return out
	}
	return value
}
