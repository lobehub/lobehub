package store

import (
	"bytes"
	"encoding/json"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/lobehub/lobehub/go/agent/js"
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

// Kept is a value as the database gives it back. Raw is the JSON of it.
func Kept(value any, raw []byte) any {
	if storable(raw) {
		return value
	}
	return kept(value)
}

func kept(value any) any {
	if items, ok := js.AsArray(value); ok {
		out := make([]any, len(items))
		for i, item := range items {
			out[i] = kept(item)
		}
		return out
	}
	switch value := value.(type) {
	case string:
		return clean(value)
	case *js.Object:
		out := js.Obj()
		for key, field := range value.All() {
			out.Set(clean(key), kept(field))
		}
		return out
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
		return nil, err
	}
	return js.Stringify(kept(value)), nil
}

// storable reports whether jsonb can take the text as it is. It refuses NUL and
// half of a surrogate pair. Text that only spells such an escape out counts too:
// it is read like the rest and keeps its characters.
func storable(raw []byte) bool {
	return utf8.Valid(raw) && !bytes.Contains(raw, []byte(`\u0000`)) &&
		!bytes.Contains(raw, []byte(`\ud`)) && !bytes.Contains(raw, []byte(`\uD`))
}
