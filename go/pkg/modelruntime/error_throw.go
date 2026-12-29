package modelruntime

import (
	"net/http"
	"strconv"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// Responses are arbitrary JSON. Where the TypeScript runtime trips over one,
// what it says about it reaches the user, so the port trips the same way.

// ModelError is an error the TypeScript runtime throws while it reads a response.
type ModelError struct {
	Name, Message string
	// Cause is the error a vendor SDK wrapped.
	Cause *ModelError
	// code and body come from an error the vendor reported.
	code, body any
	// api marks the APIError of a vendor SDK, status its HTTP status. bodyOnly
	// is for an SDK that does not copy fields out of the body.
	api      bool
	bodyOnly bool
	// observed marks an error of the diagnostics, which ends the stream where
	// one of the transform would break it.
	observed  bool
	status    int
	requestID any
	// header is the response an AWS error came with. modeled marks an error the
	// AWS SDK has a class for, first one from the start of a stream.
	header         http.Header
	modeled, first bool
	// unsent marks a request that got no response.
	unsent bool
}

func (e *ModelError) Error() string { return e.Message }

// throw ends the enclosing try.
func throw(name, message string) { panic(&ModelError{Name: name, Message: message}) }

// try runs f and returns what it threw.
func try(f func()) (thrown *ModelError) {
	defer func() {
		if cause := recover(); cause != nil {
			err, ok := cause.(*ModelError)
			if !ok {
				panic(cause)
			}
			thrown = err
		}
	}()
	f()
	return nil
}

// get is value.key, which throws on null and undefined.
func get(value any, key string) any {
	switch v := value.(type) {
	case *js.Object:
		if v != nil {
			return v.Get(key)
		}
	case []any:
		return listProperty(len(v), key, func(i int) any { return v[i] })
	case string:
		return listProperty(js.Units(v), key, func(i int) any {
			_, rest := js.CutUnits(v, i)
			unit, _ := js.CutUnits(rest, 1)
			return unit
		})
	case nil:
		throw("TypeError", "Cannot read properties of null (reading '"+key+"')")
	}
	if js.IsUndefined(value) {
		throw("TypeError", "Cannot read properties of undefined (reading '"+key+"')")
	}
	return js.Undefined
}

func listProperty(length int, key string, at func(int) any) any {
	if key == "length" {
		return float64(length)
	}
	if i, err := strconv.Atoi(key); err == nil && i >= 0 && i < length && strconv.Itoa(i) == key {
		return at(i)
	}
	return js.Undefined
}

// maybe is value?.key.
func maybe(value any, key string) any {
	if js.Nullish(value) {
		return js.Undefined
	}
	return get(value, key)
}

// has is `key in value`.
func has(value any, key string) bool {
	switch v := value.(type) {
	case *js.Object:
		return v.Has(key)
	case []any:
		return !js.IsUndefined(listProperty(len(v), key, func(i int) any { return v[i] }))
	}
	throw("TypeError", "Cannot use 'in' operator to search for '"+key+"' in "+js.ToString(value))
	return false
}

// listed is a for…of loop over value ?? [], where V8 names the value itself.
func listed(value any) []any {
	if js.Nullish(value) {
		return nil
	}
	list, ok := js.AsArray(value)
	if !ok {
		shown := "object"
		switch v := value.(type) {
		case string:
			// A loop over its characters finds nothing to trip over.
			return nil
		case float64:
			shown = "number " + js.ToString(v)
		case bool:
			shown = "boolean " + js.ToString(v)
		}
		throw("TypeError", shown+" is not iterable (cannot read property Symbol(Symbol.iterator))")
	}
	return list
}

// items is the receiver of an array method; name is how the source calls it.
func items(value any, name, method string) []any {
	list, ok := js.AsArray(value)
	if !ok {
		get(value, method)
		throw("TypeError", name+"."+method+" is not a function")
	}
	return list
}

func filter(list []any, keep func(any) bool) []any {
	out := []any{}
	for _, item := range list {
		if keep(item) {
			out = append(out, item)
		}
	}
	return out
}

func mapped(list []any, f func(any) any) []any {
	out := make([]any, len(list))
	for i, item := range list {
		out[i] = f(item)
	}
	return out
}

func longer(value any, than float64) bool { return js.ToNumber(maybe(value, "length")) > than }
