package js

import (
	"strconv"
	"strings"
	"unicode/utf8"
)

// SyntaxError is what JSON.parse throws, worded as V8 does: LobeHub shows and
// classifies the text.
type SyntaxError struct{ Message string }

func (e *SyntaxError) Error() string { return e.Message }

// broken reports a problem the grammar names, at the current position.
func (p *parser) broken(what string) error {
	line, column := 1, 1
	for i := 0; i < p.at; i++ {
		switch c := p.text[i]; {
		case c == '\n' || c == '\r' && !strings.HasPrefix(p.text[i+1:], "\n"):
			line, column = line+1, 1
		case c == '\r':
		case c >= 0x80 && c < 0xC0:
		case c >= 0xF0:
			column += 2
		default:
			column++
		}
	}
	if !strings.HasSuffix(what, " after") {
		what += " in"
	}
	at := strconv.Itoa(Units(p.text[:p.at]))
	return &SyntaxError{what + " JSON at position " + at + " (line " + strconv.Itoa(line) + " column " + strconv.Itoa(column) + ")"}
}

// contextUnits is how much of the text V8 quotes on each side of a token.
const contextUnits = 10

// unexpected reports a token no rule of the grammar expects.
func (p *parser) unexpected() error {
	if p.at >= len(p.text) {
		return &SyntaxError{"Unexpected end of JSON input"}
	}
	switch p.text {
	case "[object Object]", "NaN", "Infinity", "undefined":
		return &SyntaxError{`"` + p.text + `" is not valid JSON`}
	}
	switch c := p.text[p.at]; {
	case c == '"':
		return p.broken("Unexpected string")
	case c == '-' || c >= '0' && c <= '9':
		return p.broken("Unexpected number")
	}
	token, _ := CutUnits(p.text[p.at:], 1)
	at, length := Units(p.text[:p.at]), Units(p.text)
	quoted, before, after := p.text, "", ""
	if length > 2*contextUnits {
		start, end := 0, length
		if at >= contextUnits {
			start, before = at-contextUnits, "..."
		}
		if at < contextUnits || at < length-contextUnits {
			end, after = at+contextUnits, "..."
		}
		_, quoted = CutUnits(p.text, start)
		quoted, _ = CutUnits(quoted, end-start)
	}
	return &SyntaxError{"Unexpected token '" + token + "', " + before + `"` + quoted + `"` + after + " is not valid JSON"}
}

// Concat is a + b. Two halves of a pair that arrive apart become one character.
func Concat(a, b string) string {
	if joint := jointOf(a, b); joint != "" {
		return a[:len(a)-3] + joint + b[3:]
	}
	return a + b
}

// Text is a string that grows. What it has is not copied with every addition,
// which Concat does.
type Text struct{ b strings.Builder }

// Add is Concat with what was added before. It returns the whole text.
func (t *Text) Add(more string) string {
	whole := t.b.String()
	if joint := jointOf(whole, more); joint != "" {
		// Strings that were returned share these bytes and must not change.
		t.b = strings.Builder{}
		t.b.Grow(2 * len(whole))
		t.b.WriteString(whole[:len(whole)-3])
		t.b.WriteString(joint)
		more = more[3:]
	}
	t.b.WriteString(more)
	return t.b.String()
}

// jointOf is the character that the end of a and the start of b make together,
// "" when they do not.
func jointOf(a, b string) string {
	if len(a) >= 3 && len(b) >= 3 {
		high, ok := surrogateAt(a, len(a)-3)
		low, paired := surrogateAt(b, 0)
		if ok && paired && high < 0xDC00 && low >= 0xDC00 {
			r := (high-0xD800)<<10 + (low - 0xDC00) + 0x10000
			return string(utf8.AppendRune(nil, r))
		}
	}
	return ""
}
