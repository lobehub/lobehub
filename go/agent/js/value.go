// Package js reproduces the parts of JavaScript that decide the bytes of a
// model request: property order, JSON.parse, JSON.stringify, number formatting
// and UTF-16 strings.
//
// A value is nil (null), Undefined, bool, float64, string, []any or *Object.
// Strings are Go strings in WTF-8: valid UTF-8, except that an unpaired UTF-16
// surrogate is kept as its three-byte encoding, so it survives a round trip.
package js

import (
	"iter"
	"slices"
	"strconv"
)

type undefined struct{}

// Undefined is an absent value. An object may hold it: the property keeps its
// position when it is overwritten later, and is skipped when serialized.
var Undefined any = undefined{}

type property struct {
	key   string
	value any
}

// Object is a JavaScript object with its own property order.
type Object struct {
	properties []property
	index      map[string]int
	hasIndexed bool
}

const indexThreshold = 12

// Obj builds an object from alternating keys and values.
func Obj(pairs ...any) *Object {
	o := &Object{properties: make([]property, 0, len(pairs)/2)}
	for i := 0; i+1 < len(pairs); i += 2 {
		o.Set(pairs[i].(string), pairs[i+1])
	}
	return o
}

func (o *Object) find(key string) int {
	if o == nil {
		return -1
	}
	if o.index != nil {
		if i, ok := o.index[key]; ok {
			return i
		}
		return -1
	}
	for i := range o.properties {
		if o.properties[i].key == key {
			return i
		}
	}
	return -1
}

// Get returns Undefined for a property the object does not have.
func (o *Object) Get(key string) any {
	if i := o.find(key); i >= 0 {
		return o.properties[i].value
	}
	return Undefined
}

// Has is the `in` operator: a property that holds Undefined still exists.
func (o *Object) Has(key string) bool { return o.find(key) >= 0 }

// Set assigns a property in place. An existing one keeps its position.
func (o *Object) Set(key string, value any) *Object {
	if i := o.find(key); i >= 0 {
		o.properties[i].value = value
		return o
	}
	o.properties = append(o.properties, property{key, value})
	if o.index != nil {
		o.index[key] = len(o.properties) - 1
	} else if len(o.properties) > indexThreshold {
		o.reindex()
	}
	if isArrayIndex(key) {
		o.hasIndexed = true
	}
	return o
}

func (o *Object) reindex() {
	o.index = nil
	if len(o.properties) <= indexThreshold {
		return
	}
	o.index = make(map[string]int, len(o.properties))
	for i := range o.properties {
		o.index[o.properties[i].key] = i
	}
}

// Delete removes a property in place.
func (o *Object) Delete(key string) *Object {
	if i := o.find(key); i >= 0 {
		o.properties = slices.Delete(o.properties, i, i+1)
		o.reindex()
	}
	return o
}

// Clone is `{...o}`.
func (o *Object) Clone() *Object {
	next := &Object{}
	if o == nil {
		return next
	}
	next.properties = slices.Clone(o.properties)
	next.hasIndexed = o.hasIndexed
	next.reindex()
	return next
}

// Assign is `Object.assign(o, other)`, the effect of a spread after o's own keys.
func (o *Object) Assign(other *Object) *Object {
	for key, value := range other.All() {
		o.Set(key, value)
	}
	return o
}

// With is `{...o, key: value, ...}`.
func (o *Object) With(pairs ...any) *Object {
	next := o.Clone()
	for i := 0; i+1 < len(pairs); i += 2 {
		next.Set(pairs[i].(string), pairs[i+1])
	}
	return next
}

// Without is the rest object of `const {a, b, ...rest} = o`.
func (o *Object) Without(keys ...string) *Object {
	next := &Object{}
	for key, value := range o.All() {
		if !slices.Contains(keys, key) {
			next.Set(key, value)
		}
	}
	return next
}

// Len counts properties, including those that hold Undefined.
func (o *Object) Len() int {
	if o == nil {
		return 0
	}
	return len(o.properties)
}

// All iterates in JavaScript order: array indices ascending, then insertion order.
func (o *Object) All() iter.Seq2[string, any] {
	return func(yield func(string, any) bool) {
		if o == nil {
			return
		}
		if !o.hasIndexed {
			for i := range o.properties {
				if !yield(o.properties[i].key, o.properties[i].value) {
					return
				}
			}
			return
		}
		var indexed, named []property
		for _, p := range o.properties {
			if isArrayIndex(p.key) {
				indexed = append(indexed, p)
			} else {
				named = append(named, p)
			}
		}
		slices.SortFunc(indexed, func(a, b property) int {
			x, _ := strconv.ParseUint(a.key, 10, 64)
			y, _ := strconv.ParseUint(b.key, 10, 64)
			if x < y {
				return -1
			}
			return 1
		})
		for _, p := range append(indexed, named...) {
			if !yield(p.key, p.value) {
				return
			}
		}
	}
}

// isArrayIndex reports a canonical integer below 2^32-1, which JavaScript
// orders before every other property.
func isArrayIndex(key string) bool {
	if key == "" || len(key) > 10 || (key[0] == '0' && len(key) > 1) {
		return false
	}
	for i := 0; i < len(key); i++ {
		if key[i] < '0' || key[i] > '9' {
			return false
		}
	}
	n, err := strconv.ParseUint(key, 10, 64)
	return err == nil && n < 1<<32-1
}

// Truthy is JavaScript's Boolean(value).
func Truthy(value any) bool {
	switch v := value.(type) {
	case nil, undefined:
		return false
	case bool:
		return v
	case float64:
		return v != 0 && v == v
	case string:
		return v != ""
	}
	return true
}

// Nullish reports null or undefined.
func Nullish(value any) bool {
	if value == nil {
		return true
	}
	_, ok := value.(undefined)
	return ok
}

// IsUndefined reports an absent value.
func IsUndefined(value any) bool {
	_, ok := value.(undefined)
	return ok
}

// AsObject returns nil when the value is not an object. Reading from a nil
// object yields Undefined, like optional chaining.
func AsObject(value any) *Object {
	o, _ := value.(*Object)
	return o
}

// AsString returns "" when the value is not a string.
func AsString(value any) string {
	s, _ := value.(string)
	return s
}

// AsArray reports whether the value is an array.
func AsArray(value any) ([]any, bool) {
	a, ok := value.([]any)
	return a, ok
}

// MarshalJSON lets saved state hold an object. Undefined properties are gone
// after a round trip.
func (o *Object) MarshalJSON() ([]byte, error) { return Stringify(o), nil }

func (o *Object) UnmarshalJSON(text []byte) error {
	value, err := Parse(string(text))
	if read := AsObject(value); read != nil {
		*o = *read
	}
	return err
}

// Array is a list of values in saved state.
type Array []any

func (a Array) MarshalJSON() ([]byte, error) { return Stringify([]any(a)), nil }

func (a *Array) UnmarshalJSON(text []byte) error {
	value, err := Parse(string(text))
	*a, _ = AsArray(value)
	return err
}
