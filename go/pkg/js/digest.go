package js

import (
	"crypto/sha256"
	"encoding/hex"
	"slices"

	"golang.org/x/text/collate"
	"golang.org/x/text/language"
)

// SortKeys orders the keys of every object in a value with localeCompare.
func SortKeys(value any) any { return sortKeys(value, collate.New(language.English)) }

func sortKeys(value any, order *collate.Collator) any {
	if items, ok := AsArray(value); ok {
		out := make([]any, len(items))
		for i, item := range items {
			out[i] = sortKeys(item, order)
		}
		return out
	}
	object := AsObject(value)
	if object == nil {
		return value
	}
	var keys []string
	for key := range object.All() {
		keys = append(keys, key)
	}
	slices.SortStableFunc(keys, order.CompareString)
	out := Obj()
	for _, key := range keys {
		out.Set(key, sortKeys(object.Get(key), order))
	}
	return out
}

// StableDigest is LobeHub's stableJsonDigest: the hash of a value whose keys
// are sorted with localeCompare.
func StableDigest(value any) string {
	digest := sha256.Sum256(Stringify(SortKeys(value)))
	return hex.EncodeToString(digest[:])
}
