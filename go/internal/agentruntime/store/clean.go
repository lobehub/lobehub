package store

import (
	"bytes"
	"cmp"
	"encoding/json"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// PostgreSQL stores no U+0000. A NUL followed by two hex digits is a character
// that was decoded twice, so it becomes that character again. This follows
// sanitizeNullBytes of LobeHub.
var brokenEscape = regexp.MustCompile("\x00([0-9a-fA-F]{2})")

func clean(s string) string {
	if strings.Contains(s, "\x00") {
		s = brokenEscape.ReplaceAllStringFunc(s, func(m string) string {
			n, _ := strconv.ParseUint(m[1:], 16, 8)
			return string(rune(n))
		})
		s = strings.ReplaceAll(s, "\x00", "")
	}
	if utf8.ValidString(s) {
		return s
	}
	// Writing half of a surrogate pair, as a cut string can hold, gives U+FFFD.
	var b strings.Builder
	for r := range js.CodePoints(s) {
		b.WriteRune(r)
	}
	return b.String()
}

// jsonColumns are the fields of a message that the database keeps as jsonb.
var jsonColumns = map[string]bool{
	"editorData": true, "error": true, "metadata": true, "pluginError": true, "pluginIntervention": true, "pluginState": true,
	"reasoning": true, "search": true, "tools": true, "usage": true,
}

// Kept is the value of a jsonb column as the database gives it back.
func Kept(value any) any { return kept(value, true) }

// KeptRow is a message, or some fields of one, as the database gives it back.
func KeptRow(row *js.Object) *js.Object {
	out := js.Obj()
	for key, field := range row.All() {
		out.Set(key, kept(field, jsonColumns[key]))
	}
	return out
}

// kept cleans the text in a value. With sorted set the keys get the order
// jsonb has them in: short ones first, and those of one length by their bytes.
func kept(value any, sorted bool) any {
	if items, ok := js.AsArray(value); ok {
		out := make([]any, len(items))
		for i, item := range items {
			out[i] = kept(item, sorted)
		}
		return out
	}
	switch value := value.(type) {
	case string:
		return clean(value)
	case *js.Object:
		if value == nil {
			return nil
		}
		out := js.Obj()
		for key, field := range value.All() {
			if sorted && field == js.Undefined {
				continue
			}
			out.Set(clean(key), kept(field, sorted))
		}
		if !sorted {
			return out
		}
		keys := make([]string, 0, out.Len())
		for key := range out.All() {
			keys = append(keys, key)
		}
		slices.SortFunc(keys, func(a, b string) int { return cmp.Or(len(a)-len(b), strings.Compare(a, b)) })
		inOrder := js.Obj()
		for _, key := range keys {
			inOrder.Set(key, out.Get(key))
		}
		return inOrder
	}
	return value
}

func cleanJSON(raw json.RawMessage) ([]byte, error) {
	if len(raw) == 0 || string(raw) == "null" {
		return nil, nil
	}
	if storable(raw) {
		return raw, nil
	}
	value, err := js.Parse(string(raw))
	if err != nil {
		return nil, refuse(invalidJSON, "invalid JSON column")
	}
	return js.Stringify(kept(value, false)), nil
}

// storable reports whether jsonb can take the text as it is. It refuses NUL and
// half of a surrogate pair. Text that only spells such an escape out counts too:
// it is read like the rest and keeps its characters.
func storable(raw []byte) bool {
	return utf8.Valid(raw) && !bytes.Contains(raw, []byte(`\u0000`)) &&
		!bytes.Contains(raw, []byte(`\ud`)) && !bytes.Contains(raw, []byte(`\uD`))
}
