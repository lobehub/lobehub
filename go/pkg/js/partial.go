package js

import (
	"errors"
	"math"
	"strings"
)

// ParsePartial is `parse` of the partial-json package: it completes JSON that
// ends early. It is not a tolerant parser, so its quirks are kept.
func ParsePartial(text string) (any, error) {
	text = Trim(text)
	if text == "" {
		return nil, errors.New("empty JSON")
	}
	p := partial{text: text}
	return p.any(0)
}

type partial struct {
	text string
	at   int
}

var errPartial = errors.New("malformed partial JSON")

func (p *partial) blank() {
	for p.at < len(p.text) && strings.IndexByte(" \n\r\t", p.text[p.at]) >= 0 {
		p.at++
	}
}

func (p *partial) is(c byte) bool { return p.at < len(p.text) && p.text[p.at] == c }

func (p *partial) any(depth int) (any, error) {
	p.blank()
	if p.at >= len(p.text) || depth > maxDepth {
		return nil, errPartial
	}
	switch p.text[p.at] {
	case '"':
		return p.str()
	case '{':
		return p.object(depth), nil
	case '[':
		return p.array(depth), nil
	}
	rest := p.text[p.at:]
	for _, word := range []struct {
		text  string
		value any
	}{{"null", nil}, {"true", true}, {"false", false}, {"Infinity", math.Inf(1)}, {"-Infinity", math.Inf(-1)}, {"NaN", math.NaN()}} {
		short := len(rest) < len(word.text) && strings.HasPrefix(word.text, rest) && (word.text[0] != '-' || len(rest) > 1)
		if short || strings.HasPrefix(rest, word.text) {
			p.at += len(word.text)
			return word.value, nil
		}
	}
	return p.number()
}

func (p *partial) cut(from, to int) string {
	from, to = min(max(from, 0), len(p.text)), min(max(to, 0), len(p.text))
	if from > to {
		from, to = to, from
	}
	return p.text[from:to]
}

func (p *partial) str() (any, error) {
	start, escape := p.at, false
	p.at++
	for p.at < len(p.text) && (p.text[p.at] != '"' || escape && p.text[p.at-1] == '\\') {
		escape = p.text[p.at] == '\\' && !escape
		p.at++
	}
	back := 0
	if escape {
		back = 1
	}
	if p.is('"') {
		p.at++
		return Parse(p.cut(start, p.at-back))
	}
	if value, err := Parse(p.cut(start, p.at-back) + `"`); err == nil {
		return value, nil
	}
	return Parse(p.cut(start, strings.LastIndexByte(p.text, '\\')) + `"`)
}

func (p *partial) object(depth int) any {
	p.at++
	p.blank()
	o := &Object{}
	for !p.is('}') {
		p.blank()
		if p.at >= len(p.text) {
			return o
		}
		key, err := p.str()
		if err != nil {
			return o
		}
		p.blank()
		// Whatever stands where the colon should be is skipped, one code unit.
		_, rest := CutUnits(p.text[min(p.at, len(p.text)):], 1)
		p.at = max(len(p.text)-len(rest), p.at+1)
		value, err := p.any(depth + 1)
		if err != nil {
			return o
		}
		o.Set(String(key), value)
		p.blank()
		if p.is(',') {
			p.at++
		}
	}
	p.at++
	return o
}

func (p *partial) array(depth int) any {
	p.at++
	items := []any{}
	for !p.is(']') {
		item, err := p.any(depth + 1)
		if err != nil {
			return items
		}
		items = append(items, item)
		p.blank()
		if p.is(',') {
			p.at++
		}
	}
	p.at++
	return items
}

func (p *partial) number() (any, error) {
	if p.at == 0 {
		if value, err := Parse(p.text); err == nil {
			return value, nil
		}
		return Parse(p.cut(0, strings.LastIndexByte(p.text, 'e')))
	}
	start := p.at
	if p.is('-') {
		p.at++
	}
	for p.at < len(p.text) && strings.IndexByte(",]}", p.text[p.at]) < 0 {
		p.at++
	}
	if value, err := Parse(p.cut(start, p.at)); err == nil {
		return value, nil
	}
	return Parse(p.cut(start, strings.LastIndexByte(p.text, 'e')))
}
