package js

import (
	"crypto/sha256"
	"encoding/hex"
	"slices"

	"golang.org/x/text/collate"
	"golang.org/x/text/language"
)

// StableDigest is LobeHub's stableJsonDigest: the hash of a value whose keys
// are sorted with localeCompare.
func StableDigest(value any) string {
	collator := collate.New(language.English)
	var canonical func(any) any
	canonical = func(value any) any {
		if items, ok := AsArray(value); ok {
			out := make([]any, len(items))
			for i, item := range items {
				out[i] = canonical(item)
			}
			return out
		}
		record := AsObject(value)
		if record == nil {
			return value
		}
		var keys []string
		for key := range record.All() {
			keys = append(keys, key)
		}
		slices.SortStableFunc(keys, collator.CompareString)
		out := Obj()
		for _, key := range keys {
			out.Set(key, canonical(record.Get(key)))
		}
		return out
	}
	digest := sha256.Sum256(Stringify(canonical(value)))
	return hex.EncodeToString(digest[:])
}
