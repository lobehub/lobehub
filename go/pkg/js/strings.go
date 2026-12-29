package js

import (
	"math"
	"math/big"
	"strings"
	"unicode"
	"unicode/utf8"
)

// Slice is String.prototype.slice(start, end), counted in UTF-16 code units. A
// negative position counts from the end.
func Slice(s string, start, end int) string {
	if start < 0 || end < 0 {
		n := Units(s)
		if start < 0 {
			start = max(0, n+start)
		}
		if end < 0 {
			end = max(0, n+end)
		}
	}
	if end <= start {
		return ""
	}
	_, s = CutUnits(s, start)
	s, _ = CutUnits(s, end-start)
	return s
}

// Head is s.slice(0, units).
func Head(s string, units int) string {
	if len(s) <= units {
		return s
	}
	before, _ := CutUnits(s, units)
	return before
}

// PadEnd is String.prototype.padEnd with spaces.
func PadEnd(s string, width int) string {
	if n := width - Units(s); n > 0 {
		return s + strings.Repeat(" ", n)
	}
	return s
}

// TrimEnd is String.prototype.trimEnd.
func TrimEnd(s string) string { return strings.TrimRightFunc(s, IsSpace) }

// CollapseSpaces is s.replaceAll(/\s+/g, with).
func CollapseSpaces(s, with string) string {
	var b strings.Builder
	space := false
	for i, r := range s {
		if IsSpace(r) {
			space = true
			continue
		}
		if space {
			b.WriteString(with)
			space = false
		}
		_, size := utf8.DecodeRuneInString(s[i:])
		b.WriteString(s[i : i+size])
	}
	if space {
		b.WriteString(with)
	}
	return b.String()
}

// String is String(value) for any value: an object is "[object Object]" and an
// array joins its items with commas.
func String(value any) string {
	switch v := value.(type) {
	case []any:
		return Join(v, ",")
	case *Object:
		return "[object Object]"
	}
	return ToString(value)
}

// Join is Array.prototype.join: null and undefined items are empty.
func Join(items []any, separator string) string {
	var b strings.Builder
	for i, item := range items {
		if i > 0 {
			b.WriteString(separator)
		}
		if !Nullish(item) {
			b.WriteString(String(item))
		}
	}
	return b.String()
}

// Fixed is Number.prototype.toFixed(digits). It rounds the exact binary value
// and, unlike strconv, a tie away from zero.
func Fixed(n float64, digits int) string {
	exact, _ := new(big.Float).SetFloat64(n).Rat(nil)
	return exact.FloatString(digits)
}

// Round is Math.round: a half rounds towards positive infinity.
func Round(n float64) float64 {
	floor := math.Floor(n)
	if n-floor >= 0.5 {
		return floor + 1
	}
	return floor
}

// ToLower is String.prototype.toLowerCase, including the two mappings that
// strings.ToLower lacks: the dotted capital I and the final sigma.
func ToLower(s string) string {
	ascii := true
	for i := 0; i < len(s) && ascii; i++ {
		ascii = s[i] < utf8.RuneSelf
	}
	if ascii {
		return strings.ToLower(s)
	}
	var b strings.Builder
	for i := 0; i < len(s); {
		r, size := utf8.DecodeRuneInString(s[i:])
		switch {
		case r == utf8.RuneError && size == 1:
			b.WriteByte(s[i])
		case r == 0x130:
			b.WriteString("i\u0307")
		case r == 0x3A3 && finalSigma(s[:i], s[i+size:]):
			b.WriteRune(0x3C2)
		default:
			b.WriteRune(unicode.ToLower(r))
		}
		i += size
	}
	return b.String()
}

func cased(r rune) bool {
	return unicode.IsUpper(r) || unicode.IsLower(r) || unicode.IsTitle(r) ||
		unicode.In(r, unicode.Other_Lowercase, unicode.Other_Uppercase)
}

func caseIgnorable(r rune) bool {
	return unicode.In(r, unicode.Mn, unicode.Me, unicode.Cf, unicode.Lm, unicode.Sk) ||
		strings.ContainsRune("'.:\u00b7\u0387\u055f\u05f4\u2018\u2019\u2024\u2027\ufe13\ufe52\ufe55\uff07\uff0e\uff1a", r)
}

func finalSigma(before, after string) bool {
	for {
		r, size := utf8.DecodeLastRuneInString(before)
		if size == 0 {
			return false
		}
		if !caseIgnorable(r) {
			if !cased(r) {
				return false
			}
			break
		}
		before = before[:len(before)-size]
	}
	for _, r := range after {
		if !caseIgnorable(r) {
			return !cased(r)
		}
	}
	return true
}

// Replace is s.replace(old, with) for string arguments: the first occurrence
// only, with JavaScript's `$` patterns in the replacement.
func Replace(s, old, with string) string {
	at := strings.Index(s, old)
	if at < 0 {
		return s
	}
	return s[:at] + expand(with, s, at, len(old)) + s[at+len(old):]
}

// ReplaceAll is s.replaceAll(old, with) for string arguments.
func ReplaceAll(s, old, with string) string {
	if !strings.Contains(with, "$") || old == "" {
		return strings.ReplaceAll(s, old, with)
	}
	var b strings.Builder
	from := 0
	for {
		at := strings.Index(s[from:], old)
		if at < 0 {
			break
		}
		at += from
		b.WriteString(s[from:at])
		b.WriteString(expand(with, s, at, len(old)))
		from = at + len(old)
	}
	b.WriteString(s[from:])
	return b.String()
}

// expand is GetSubstitution without captures.
func expand(with, s string, at, size int) string {
	if !strings.Contains(with, "$") {
		return with
	}
	var b strings.Builder
	for i := 0; i < len(with); i++ {
		if with[i] == '$' && i+1 < len(with) {
			switch with[i+1] {
			case '$':
				b.WriteByte('$')
				i++
				continue
			case '&':
				b.WriteString(s[at : at+size])
				i++
				continue
			case '`':
				b.WriteString(s[:at])
				i++
				continue
			case '\'':
				b.WriteString(s[at+size:])
				i++
				continue
			}
		}
		b.WriteByte(with[i])
	}
	return b.String()
}

// Indented is JSON.stringify(value, null, 2).
func Indented(value any) string {
	if IsUndefined(value) {
		return ""
	}
	return string(appendIndented(nil, value, "\n"))
}

func appendIndented(out []byte, value any, line string) []byte {
	inner := line + "  "
	switch v := value.(type) {
	case []any:
		if len(v) == 0 {
			return append(out, "[]"...)
		}
		out = append(out, '[')
		for i, item := range v {
			if i > 0 {
				out = append(out, ',')
			}
			out = appendIndented(append(out, inner...), item, inner)
		}
		return append(append(out, line...), ']')
	case *Object:
		first := true
		for key, item := range v.All() {
			if IsUndefined(item) {
				continue
			}
			if first {
				out = append(out, '{')
			} else {
				out = append(out, ',')
			}
			first = false
			out = appendString(append(out, inner...), key)
			out = appendIndented(append(out, ": "...), item, inner)
		}
		if first {
			return append(out, "{}"...)
		}
		return append(append(out, line...), '}')
	}
	return appendValue(out, value)
}

// TrimHighSurrogate drops a high surrogate at the end, which is what a cut
// through a pair leaves.
func TrimHighSurrogate(s string) string {
	if n := len(s); n >= 3 && s[n-3] == 0xED && s[n-2] >= 0xA0 && s[n-2] <= 0xAF {
		return s[:n-3]
	}
	return s
}
