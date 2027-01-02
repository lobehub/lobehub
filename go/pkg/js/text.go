package js

import (
	"iter"
	"math"
	"strconv"
	"strings"
	"unicode/utf8"
)

// IsSpace is JavaScript's `\s`, the set String.prototype.trim removes. It
// differs from unicode.IsSpace: it has U+FEFF and lacks U+0085.
func IsSpace(r rune) bool {
	switch r {
	case '\t', '\n', '\v', '\f', '\r', ' ', 0xA0, 0x1680, 0x2028, 0x2029, 0x202F, 0x205F, 0x3000, 0xFEFF:
		return true
	}
	return r >= 0x2000 && r <= 0x200A
}

// Trim is String.prototype.trim.
func Trim(s string) string { return strings.TrimFunc(s, IsSpace) }

// Units counts UTF-16 code units, JavaScript's string length.
func Units(s string) int {
	n := 0
	for i := 0; i < len(s); {
		c := s[i]
		switch {
		case c < 0x80:
			i++
			n++
		case c < 0xE0:
			i += 2
			n++
		case c < 0xF0: // also a lone surrogate
			i += 3
			n++
		default:
			i += 4
			n += 2
		}
	}
	return n
}

// CutUnits splits s at a UTF-16 offset. Splitting inside a pair leaves each
// half as a lone surrogate, as slice does.
func CutUnits(s string, units int) (before, after string) {
	if units <= 0 {
		return "", s
	}
	n := 0
	for i := 0; i < len(s); {
		if n == units {
			return s[:i], s[i:]
		}
		size, width := 1, 1
		switch c := s[i]; {
		case c < 0x80:
		case c < 0xE0:
			size = 2
		case c < 0xF0:
			size = 3
		default:
			size, width = 4, 2
		}
		if n+width > units {
			r, _ := utf8.DecodeRuneInString(s[i:])
			var high, low strings.Builder
			writeUnit(&high, 0xD800+(r-0x10000)>>10)
			writeUnit(&low, 0xDC00+(r-0x10000)&0x3FF)
			return s[:i] + high.String(), low.String() + s[i+size:]
		}
		i += size
		n += width
	}
	return s, ""
}

// StripLoneSurrogates drops every surrogate that is not part of a pair.
func StripLoneSurrogates(s string) string { return replaceLoneSurrogates(s, "") }

// WellFormed is String.prototype.toWellFormed, and what a TextEncoder makes of
// a text.
func WellFormed(s string) string { return replaceLoneSurrogates(s, "\uFFFD") }

func replaceLoneSurrogates(s, with string) string {
	if !strings.Contains(s, "\xED") {
		return s
	}
	var b strings.Builder
	for i := 0; i < len(s); {
		unit, ok := surrogateAt(s, i)
		if !ok {
			b.WriteByte(s[i])
			i++
			continue
		}
		if low, ok := surrogateAt(s, i+3); ok && unit < 0xDC00 && low >= 0xDC00 {
			b.WriteRune((unit-0xD800)<<10 + (low - 0xDC00) + 0x10000)
			i += 6
			continue
		}
		b.WriteString(with)
		i += 3
	}
	return b.String()
}

// Number is Number(text) for the decimal forms an environment variable uses.
func Number(text string) (float64, bool) {
	text = Trim(text)
	if text == "" {
		return 0, true
	}
	n, err := strconv.ParseFloat(text, 64)
	return n, err == nil
}

// CodePoints yields what iterating a JavaScript string does: code points, with
// an unpaired surrogate as one value.
func CodePoints(s string) iter.Seq[rune] {
	return func(yield func(rune) bool) {
		for i := 0; i < len(s); {
			r, size := rune(s[i]), 1
			if r >= utf8.RuneSelf {
				var ok bool
				if r, ok = surrogateAt(s, i); ok {
					size = 3
					if low, paired := surrogateAt(s, i+3); paired && r < 0xDC00 && low >= 0xDC00 {
						r, size = (r-0xD800)<<10+(low-0xDC00)+0x10000, 6
					}
				} else {
					r, size = utf8.DecodeRuneInString(s[i:])
				}
			}
			if !yield(r) {
				return
			}
			i += size
		}
	}
}

// ToString is String(value).
func ToString(value any) string {
	switch v := value.(type) {
	case string:
		return v
	case nil:
		return "null"
	case undefined:
		return "undefined"
	case float64:
		switch {
		case math.IsNaN(v):
			return "NaN"
		case math.IsInf(v, 1):
			return "Infinity"
		case math.IsInf(v, -1):
			return "-Infinity"
		}
	case []any:
		parts := make([]string, len(v))
		for i, item := range v {
			if !Nullish(item) {
				parts[i] = ToString(item)
			}
		}
		return strings.Join(parts, ",")
	case *Object:
		return "[object Object]"
	}
	return string(Stringify(value))
}

// ToUnits splits a string into its UTF-16 code units.
func ToUnits(s string) []uint16 {
	units := make([]uint16, 0, len(s))
	for r := range CodePoints(s) {
		if r > 0xFFFF {
			units = append(units, uint16((r-0x10000)>>10+0xD800), uint16((r-0x10000)&0x3FF+0xDC00))
		} else {
			units = append(units, uint16(r))
		}
	}
	return units
}

// FromUnits is the reverse of ToUnits. A surrogate without its other half
// keeps its place as three bytes.
func FromUnits(units []uint16) string {
	out := make([]byte, 0, len(units))
	for i := 0; i < len(units); i++ {
		c := rune(units[i])
		if c < 0xD800 || c >= 0xE000 {
			out = utf8.AppendRune(out, c)
			continue
		}
		if c < 0xDC00 && i+1 < len(units) && units[i+1] >= 0xDC00 && units[i+1] < 0xE000 {
			i++
			out = utf8.AppendRune(out, (c-0xD800)<<10+rune(units[i])-0xDC00+0x10000)
			continue
		}
		out = append(out, 0xED, byte(0x80|c>>6&0x3F), byte(0x80|c&0x3F))
	}
	return string(out)
}

// DecodeUTF8 is TextDecoder.decode: each invalid sequence becomes U+FFFD.
func DecodeUTF8(b []byte) string {
	if utf8.Valid(b) {
		return string(b)
	}
	var out strings.Builder
	for i := 0; i < len(b); {
		r, size := utf8.DecodeRune(b[i:])
		if r == utf8.RuneError && size == 1 {
			size = brokenSequence(b[i:])
		}
		out.WriteRune(r)
		i += size
	}
	return out.String()
}

// brokenSequence is how many bytes one replacement character stands for: as
// far as the bytes could still have started a character.
func brokenSequence(b []byte) int {
	need, low, high := 0, byte(0x80), byte(0xBF)
	switch c := b[0]; {
	case c >= 0xC2 && c <= 0xDF:
		need = 1
	case c >= 0xE0 && c <= 0xEF:
		need = 2
		if c == 0xE0 {
			low = 0xA0
		} else if c == 0xED {
			high = 0x9F
		}
	case c >= 0xF0 && c <= 0xF4:
		need = 3
		if c == 0xF0 {
			low = 0x90
		} else if c == 0xF4 {
			high = 0x8F
		}
	}
	size := 1
	for size <= need && size < len(b) && b[size] >= low && b[size] <= high {
		size, low, high = size+1, 0x80, 0xBF
	}
	return size
}
