package js

import (
	"errors"
	"fmt"
	"math"
	"math/bits"
	"strconv"
	"strings"
	"unicode/utf8"
)

// Parse is JSON.parse: it rejects what JavaScript rejects, keeps the last value
// of a repeated key at the first one's position, and keeps lone surrogates,
// also those the text itself holds in this package's three-byte form.
func Parse(text string) (any, error) {
	p := parser{text: text}
	p.space()
	value, err := p.value(0)
	if err != nil {
		return nil, err
	}
	p.space()
	if p.at < len(p.text) {
		return nil, p.broken("Unexpected non-whitespace character after")
	}
	return value, nil
}

const maxDepth = 5000

type parser struct {
	text string
	at   int
}

func (p *parser) space() {
	for p.at < len(p.text) {
		switch p.text[p.at] {
		case ' ', '\t', '\n', '\r':
			p.at++
		default:
			return
		}
	}
}

func (p *parser) literal(word string, value any) (any, error) {
	for i := range len(word) {
		if p.at >= len(p.text) || p.text[p.at] != word[i] {
			return nil, p.unexpected()
		}
		p.at++
	}
	return value, nil
}

func (p *parser) value(depth int) (any, error) {
	if depth > maxDepth {
		return nil, errors.New("JSON is nested too deeply")
	}
	if p.at >= len(p.text) {
		return nil, p.unexpected()
	}
	switch c := p.text[p.at]; {
	case c == '{':
		return p.object(depth)
	case c == '[':
		return p.array(depth)
	case c == '"':
		return p.str()
	case c == 't':
		return p.literal("true", true)
	case c == 'f':
		return p.literal("false", false)
	case c == 'n':
		return p.literal("null", nil)
	case c == '-' || c >= '0' && c <= '9':
		return p.number()
	}
	return nil, p.unexpected()
}

func (p *parser) object(depth int) (any, error) {
	p.at++
	o := &Object{}
	p.space()
	if p.at < len(p.text) && p.text[p.at] == '}' {
		p.at++
		return o, nil
	}
	for first := true; ; first = false {
		p.space()
		if p.at >= len(p.text) || p.text[p.at] != '"' {
			if first {
				return nil, p.broken("Expected property name or '}'")
			}
			return nil, p.broken("Expected double-quoted property name")
		}
		key, err := p.str()
		if err != nil {
			return nil, err
		}
		p.space()
		if p.at >= len(p.text) || p.text[p.at] != ':' {
			return nil, p.broken("Expected ':' after property name")
		}
		p.at++
		p.space()
		value, err := p.value(depth + 1)
		if err != nil {
			return nil, err
		}
		o.Set(key, value)
		p.space()
		if p.at >= len(p.text) {
			return nil, p.broken("Expected ',' or '}' after property value")
		}
		switch p.text[p.at] {
		case ',':
			p.at++
		case '}':
			p.at++
			return o, nil
		default:
			return nil, p.broken("Expected ',' or '}' after property value")
		}
	}
}

func (p *parser) array(depth int) (any, error) {
	p.at++
	items := []any{}
	p.space()
	if p.at < len(p.text) && p.text[p.at] == ']' {
		p.at++
		return items, nil
	}
	for {
		p.space()
		value, err := p.value(depth + 1)
		if err != nil {
			return nil, err
		}
		items = append(items, value)
		p.space()
		if p.at >= len(p.text) {
			return nil, p.broken("Expected ',' or ']' after array element")
		}
		switch p.text[p.at] {
		case ',':
			p.at++
		case ']':
			p.at++
			return items, nil
		default:
			return nil, p.broken("Expected ',' or ']' after array element")
		}
	}
}

func (p *parser) digits() int {
	start := p.at
	for p.at < len(p.text) && p.text[p.at] >= '0' && p.text[p.at] <= '9' {
		p.at++
	}
	return p.at - start
}

func (p *parser) number() (any, error) {
	start := p.at
	if p.text[p.at] == '-' {
		p.at++
	}
	if p.at < len(p.text) && p.text[p.at] == '0' {
		p.at++
		if p.at < len(p.text) && p.text[p.at] >= '0' && p.text[p.at] <= '9' {
			return nil, p.unexpected()
		}
	} else if p.digits() == 0 {
		return nil, p.broken("No number after minus sign")
	}
	if p.at < len(p.text) && p.text[p.at] == '.' {
		p.at++
		if p.digits() == 0 {
			return nil, p.broken("Unterminated fractional number")
		}
	}
	if p.at < len(p.text) && (p.text[p.at] == 'e' || p.text[p.at] == 'E') {
		p.at++
		if p.at < len(p.text) && (p.text[p.at] == '+' || p.text[p.at] == '-') {
			p.at++
		}
		if p.digits() == 0 {
			return nil, p.broken("Exponent part is missing a number")
		}
	}
	// A value outside the double range becomes an infinity, as in JavaScript.
	n, err := strconv.ParseFloat(p.text[start:p.at], 64)
	if err != nil && !errors.Is(err, strconv.ErrRange) {
		return nil, err
	}
	return n, nil
}

func (p *parser) str() (string, error) {
	p.at++
	start := p.at
	for p.at < len(p.text) {
		switch c := p.text[p.at]; {
		case c == '"':
			s := p.text[start:p.at]
			p.at++
			return s, nil
		case c == '\\':
			return p.escaped(start)
		case c < 0x20:
			return "", p.broken("Bad control character in string literal")
		}
		p.at++
	}
	return "", p.broken("Unterminated string")
}

func (p *parser) hex4() (rune, bool) {
	n := rune(0)
	for range 4 {
		if p.at >= len(p.text) {
			return 0, false
		}
		digit := strings.IndexByte("0123456789abcdefABCDEF", p.text[p.at])
		if digit < 0 {
			return 0, false
		}
		if digit > 15 {
			digit -= 6
		}
		n = n<<4 | rune(digit)
		p.at++
	}
	return n, true
}

func (p *parser) escaped(start int) (string, error) {
	var b strings.Builder
	b.WriteString(p.text[start:p.at])
	for p.at < len(p.text) {
		c := p.text[p.at]
		if c == '"' {
			p.at++
			return b.String(), nil
		}
		if c < 0x20 {
			return "", p.broken("Bad control character in string literal")
		}
		if c != '\\' {
			b.WriteByte(c)
			p.at++
			continue
		}
		p.at++
		if p.at >= len(p.text) {
			return "", p.unexpected()
		}
		c = p.text[p.at]
		p.at++
		switch c {
		case '"', '\\', '/':
			b.WriteByte(c)
		case 'b':
			b.WriteByte('\b')
		case 'f':
			b.WriteByte('\f')
		case 'n':
			b.WriteByte('\n')
		case 'r':
			b.WriteByte('\r')
		case 't':
			b.WriteByte('\t')
		case 'u':
			r, ok := p.hex4()
			if !ok {
				return "", p.broken("Bad Unicode escape")
			}
			if r >= 0xD800 && r < 0xDC00 && strings.HasPrefix(p.text[p.at:], `\u`) {
				back := p.at
				p.at += 2
				low, ok := p.hex4()
				if !ok {
					return "", p.broken("Bad Unicode escape")
				}
				if low >= 0xDC00 && low < 0xE000 {
					b.WriteRune((r-0xD800)<<10 + (low - 0xDC00) + 0x10000)
					continue
				}
				p.at = back
			}
			writeUnit(&b, r)
		default:
			p.at--
			if r, _ := utf8.DecodeRuneInString(p.text[p.at:]); r > 0xFF {
				return "", p.unexpected()
			}
			return "", p.broken("Bad escaped character")
		}
	}
	return "", p.broken("Unterminated string")
}

// writeUnit appends one UTF-16 code unit, keeping a surrogate as three bytes.
func writeUnit(b *strings.Builder, r rune) {
	if r >= 0xD800 && r < 0xE000 {
		b.Write([]byte{0xED, byte(0x80 | (r>>6)&0x3F), byte(0x80 | r&0x3F)})
		return
	}
	b.WriteRune(r)
}

// Stringify is JSON.stringify(value) without indentation. Undefined at the top
// level yields nil.
func Stringify(value any) []byte {
	if IsUndefined(value) {
		return nil
	}
	return appendValue(make([]byte, 0, roomFor(value)), value)
}

// roomFor is about how long the text of a value gets, so that a long one is not
// copied each time it outgrows its buffer.
func roomFor(value any) int {
	switch v := value.(type) {
	case string:
		// Some of it is escaped.
		return len(v) + len(v)/16 + 8
	case []any:
		n := 2
		for _, item := range v {
			n += roomFor(item) + 1
		}
		return n
	case *Object:
		n := 2
		for key, item := range v.All() {
			n += len(key) + 4 + roomFor(item)
		}
		return n
	}
	return 8
}

func appendValue(out []byte, value any) []byte {
	switch v := value.(type) {
	case nil, undefined:
		return append(out, "null"...)
	case bool:
		return strconv.AppendBool(out, v)
	case float64:
		if math.IsNaN(v) || math.IsInf(v, 0) {
			return append(out, "null"...)
		}
		return AppendNumber(out, v)
	case int:
		return strconv.AppendInt(out, int64(v), 10)
	case string:
		return appendString(out, v)
	case []any:
		out = append(out, '[')
		for i, item := range v {
			if i > 0 {
				out = append(out, ',')
			}
			out = appendValue(out, item)
		}
		return append(out, ']')
	case *Object:
		if v == nil {
			return append(out, "null"...)
		}
		out = append(out, '{')
		first := true
		for key, item := range v.All() {
			if IsUndefined(item) {
				continue
			}
			if !first {
				out = append(out, ',')
			}
			first = false
			out = appendString(out, key)
			out = append(out, ':')
			out = appendValue(out, item)
		}
		return append(out, '}')
	}
	panic(fmt.Sprintf("js: cannot serialize %T", value))
}

const lowerHex = "0123456789abcdef"

// surrogateAt decodes the three-byte form of a surrogate.
func surrogateAt(s string, i int) (rune, bool) {
	if i+2 < len(s) && s[i] == 0xED && s[i+1] >= 0xA0 {
		return 0xD000 | rune(s[i+1]&0x3F)<<6 | rune(s[i+2]&0x3F), true
	}
	return 0, false
}

// wordAt is the eight bytes of a text from i on, which the compiler reads at once.
func wordAt(s string, i int) uint64 {
	b := s[i : i+8]
	return uint64(b[0]) | uint64(b[1])<<8 | uint64(b[2])<<16 | uint64(b[3])<<24 |
		uint64(b[4])<<32 | uint64(b[5])<<40 | uint64(b[6])<<48 | uint64(b[7])<<56
}

// escapable has the high bit set of each byte in a word that JSON may not write
// as it is: one beyond ASCII, a control character, a quote or a backslash. Bytes
// after the first of them can be marked by mistake, those before it never are.
func escapable(word uint64) uint64 {
	const ones, highs = 0x0101010101010101, 0x8080808080808080
	return (word | (word - ones*' ') | ((word ^ ones*'"') - ones) | ((word ^ ones*'\\') - ones)) & highs
}

func appendString(out []byte, s string) []byte {
	out = append(out, '"')
	start := 0
	for i := 0; i < len(s); {
		// Images are megabytes of ASCII without an escape.
		if i+8 <= len(s) {
			marks := escapable(wordAt(s, i))
			if marks == 0 {
				i += 8
				continue
			}
			i += bits.TrailingZeros64(marks) / 8
		}
		c := s[i]
		if c >= 0x20 && c != '"' && c != '\\' && c != 0xED {
			i++
			// What is beyond ASCII seldom comes alone.
			for i < len(s) && s[i] >= utf8.RuneSelf && s[i] != 0xED {
				i++
			}
			continue
		}
		if c == 0xED {
			unit, ok := surrogateAt(s, i)
			if !ok {
				i++
				continue
			}
			out = append(out, s[start:i]...)
			// Two halves joined by concatenation are one character again.
			if low, ok := surrogateAt(s, i+3); ok && unit < 0xDC00 && low >= 0xDC00 {
				out = utf8.AppendRune(out, (unit-0xD800)<<10+(low-0xDC00)+0x10000)
				i += 6
			} else {
				out = append(out, '\\', 'u', lowerHex[unit>>12&15], lowerHex[unit>>8&15], lowerHex[unit>>4&15], lowerHex[unit&15])
				i += 3
			}
			start = i
			continue
		}
		out = append(out, s[start:i]...)
		switch c {
		case '"', '\\':
			out = append(out, '\\', c)
		case '\b':
			out = append(out, '\\', 'b')
		case '\f':
			out = append(out, '\\', 'f')
		case '\n':
			out = append(out, '\\', 'n')
		case '\r':
			out = append(out, '\\', 'r')
		case '\t':
			out = append(out, '\\', 't')
		default:
			out = append(out, '\\', 'u', '0', '0', lowerHex[c>>4], lowerHex[c&15])
		}
		i++
		start = i
	}
	out = append(out, s[start:]...)
	return append(out, '"')
}

// AppendNumber writes a finite number as JavaScript's Number::toString does.
func AppendNumber(out []byte, n float64) []byte {
	if n == 0 {
		return append(out, '0')
	}
	if n < 0 {
		out = append(out, '-')
		n = -n
	}
	// Shortest digits as d.ddde±xx.
	raw := strconv.AppendFloat(nil, n, 'e', -1, 64)
	mark := strings.IndexByte(string(raw), 'e')
	exponent, _ := strconv.Atoi(string(raw[mark+1:]))
	digits := append([]byte{raw[0]}, raw[min(2, mark):mark]...)
	k, point := len(digits), exponent+1
	switch {
	case k <= point && point <= 21:
		out = append(out, digits...)
		for range point - k {
			out = append(out, '0')
		}
	case 0 < point && point <= 21:
		out = append(out, digits[:point]...)
		out = append(out, '.')
		out = append(out, digits[point:]...)
	case -6 < point && point <= 0:
		out = append(out, '0', '.')
		for range -point {
			out = append(out, '0')
		}
		out = append(out, digits...)
	default:
		out = append(out, digits[0])
		if k > 1 {
			out = append(out, '.')
			out = append(out, digits[1:]...)
		}
		out = append(out, 'e')
		if exponent >= 0 {
			out = append(out, '+')
		}
		out = strconv.AppendInt(out, int64(exponent), 10)
	}
	return out
}
