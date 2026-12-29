package js

import (
	"errors"
	"maps"
	"sync"
	"unicode"
)

// Regexp is a JavaScript regular expression without the u flag. It works on
// UTF-16 code units and backtracks like the original, so it needs a bounded
// pattern. A back-reference has to follow the group it names by number.
type Regexp struct {
	groups int
	match  matcher
}

type (
	next    func(at int) bool
	matcher func(m *machine, at int, then next) bool
	machine struct {
		input    []uint16
		captures []int
	}
	unitSet func(unit uint16) bool
	flags   struct{ ignoreCase, multiline, dotAll bool }
)

var errRegexp = errors.New("Invalid regular expression")

// Match is one result: the text and its groups, with their positions counted in
// code units.
type Match struct {
	Start, End int
	Groups     []string
}

// MustRegexp compiles a pattern that is known to be good.
func MustRegexp(pattern string, ignoreCase bool) *Regexp {
	re, err := CompileRegexp(pattern, ignoreCase)
	if err != nil {
		panic(err)
	}
	return re
}

// CompileRegexp is new RegExp(pattern), with the i flag if wanted.
func CompileRegexp(pattern string, ignoreCase bool) (*Regexp, error) {
	p := &patternParser{src: ToUnits(pattern), flags: flags{ignoreCase: ignoreCase}, names: map[string]bool{}}
	match, err := p.alternatives()
	if err != nil {
		return nil, err
	}
	if p.at < len(p.src) || p.reference && p.named {
		return nil, errRegexp
	}
	return &Regexp{groups: p.groups, match: match}, nil
}

// Test reports whether the pattern matches anywhere.
func (re *Regexp) Test(s string) bool { return re.find(ToUnits(s), 0) != nil }

// Find returns the first match, or nil.
func (re *Regexp) Find(s string) *Match { return re.find(ToUnits(s), 0) }

// All returns every match, like String.prototype.matchAll.
func (re *Regexp) All(s string) []*Match {
	units := ToUnits(s)
	var all []*Match
	for at := 0; at <= len(units); {
		m := re.find(units, at)
		if m == nil {
			break
		}
		all = append(all, m)
		if at = m.End; m.End == m.Start {
			at++
		}
	}
	return all
}

func (re *Regexp) find(units []uint16, from int) *Match {
	m := &machine{input: units, captures: make([]int, 2*(re.groups+1))}
	for start := from; start <= len(units); start++ {
		for i := range m.captures {
			m.captures[i] = -1
		}
		end := -1
		if !re.match(m, start, func(at int) bool { end = at; return true }) {
			continue
		}
		groups := make([]string, re.groups+1)
		groups[0] = FromUnits(units[start:end])
		for i := 1; i <= re.groups; i++ {
			if m.captures[2*i] >= 0 {
				groups[i] = FromUnits(units[m.captures[2*i]:m.captures[2*i+1]])
			}
		}
		return &Match{Start: start, End: end, Groups: groups}
	}
	return nil
}

type patternParser struct {
	src      []uint16
	at       int
	groups   int
	flags    flags
	backward bool
	names    map[string]bool
	// \k is a back-reference if the pattern names a group.
	reference, named bool
}

func (p *patternParser) peek(c rune) bool { return p.at < len(p.src) && rune(p.src[p.at]) == c }

func (p *patternParser) take(s string) bool {
	if len(p.src)-p.at < len(s) {
		return false
	}
	for i := range len(s) {
		if p.src[p.at+i] != uint16(s[i]) {
			return false
		}
	}
	p.at += len(s)
	return true
}

func (p *patternParser) alternatives() (matcher, error) {
	var options []matcher
	// Alternatives may share a group name.
	before, names := p.names, maps.Clone(p.names)
	defer func() { p.names = names }()
	for {
		p.names = maps.Clone(before)
		option, err := p.sequence()
		maps.Copy(names, p.names)
		if err != nil {
			return nil, err
		}
		options = append(options, option)
		if !p.take("|") {
			break
		}
	}
	if len(options) == 1 {
		return options[0], nil
	}
	return func(m *machine, at int, then next) bool {
		for _, option := range options {
			if option(m, at, then) {
				return true
			}
		}
		return false
	}, nil
}

func (p *patternParser) sequence() (matcher, error) {
	var terms []matcher
	for p.at < len(p.src) && !p.peek('|') && !p.peek(')') {
		term, err := p.term()
		if err != nil {
			return nil, err
		}
		terms = append(terms, term)
	}
	if p.backward {
		for i, j := 0, len(terms)-1; i < j; i, j = i+1, j-1 {
			terms[i], terms[j] = terms[j], terms[i]
		}
	}
	if len(terms) == 1 {
		return terms[0], nil
	}
	return func(m *machine, at int, then next) bool { return runTerms(terms, m, at, then) }, nil
}

func runTerms(terms []matcher, m *machine, at int, then next) bool {
	if len(terms) == 0 {
		return then(at)
	}
	if len(terms) == 1 {
		return terms[0](m, at, then)
	}
	return terms[0](m, at, func(at int) bool { return runTerms(terms[1:], m, at, then) })
}

func isWordUnit(c uint16) bool {
	return c < 128 && (c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '_')
}

func isLineEnd(c uint16) bool { return c == '\n' || c == '\r' || c == 0x2028 || c == 0x2029 }

func isDigitUnit(c uint16) bool { return c >= '0' && c <= '9' }

func isSpaceUnit(c uint16) bool { return IsSpace(rune(c)) }

func negate(set unitSet) unitSet { return func(c uint16) bool { return !set(c) } }

func (p *patternParser) term() (matcher, error) {
	firstGroup, quantifiable := p.groups, true
	var atom matcher
	var single unitSet
	multiline := p.flags.multiline
	c := p.src[p.at]
	switch {
	case p.take("^"):
		return func(m *machine, at int, then next) bool {
			return (at == 0 || multiline && isLineEnd(m.input[at-1])) && then(at)
		}, nil
	case p.take("$"):
		return func(m *machine, at int, then next) bool {
			return (at == len(m.input) || multiline && isLineEnd(m.input[at])) && then(at)
		}, nil
	case p.take(`\b`):
		return func(m *machine, at int, then next) bool { return m.boundary(at) && then(at) }, nil
	case p.take(`\B`):
		return func(m *machine, at int, then next) bool { return !m.boundary(at) && then(at) }, nil
	case p.take("("):
		var err error
		if atom, quantifiable, err = p.group(); err != nil {
			return nil, err
		}
	case p.take("."):
		single = negate(isLineEnd)
		if p.flags.dotAll {
			single = func(uint16) bool { return true }
		}
	case p.take("["):
		set, err := p.class()
		if err != nil {
			return nil, err
		}
		single = set
	case c == '\\' && p.at+1 < len(p.src) && p.src[p.at+1] >= '1' && p.src[p.at+1] <= '9':
		p.at++
		index := 0
		for p.at < len(p.src) && isDigitUnit(p.src[p.at]) && index <= p.groups {
			index = index*10 + int(p.src[p.at]-'0')
			p.at++
		}
		if index > p.groups {
			return nil, errRegexp
		}
		atom = p.backReference(index)
	case c == '\\':
		p.at++
		set, unit, err := p.escape(false)
		if err != nil {
			return nil, err
		}
		if set == nil {
			set = p.literal(unit)
		}
		single = set
	case c == '*' || c == '+' || c == '?':
		return nil, errRegexp
	case c == '{':
		if _, _, ok := p.braces(); ok {
			return nil, errRegexp
		}
		p.at++
		single = p.literal(c)
	default:
		p.at++
		single = p.literal(c)
	}
	backward := p.backward
	if single != nil {
		atom = func(m *machine, at int, then next) bool {
			if backward {
				return at > 0 && single(m.input[at-1]) && then(at-1)
			}
			return at < len(m.input) && single(m.input[at]) && then(at+1)
		}
	}

	low, high, quantified := 0, 0, true
	switch {
	case p.take("*"):
		high = -1
	case p.take("+"):
		low, high = 1, -1
	case p.take("?"):
		high = 1
	default:
		low, high, quantified = p.braces()
	}
	if !quantified {
		return atom, nil
	}
	if !quantifiable || high >= 0 && low > high {
		return nil, errRegexp
	}
	lazy := p.take("?")
	if single != nil {
		return repeatUnit(single, low, high, lazy, backward), nil
	}
	return repeat(atom, low, high, lazy, 2*(firstGroup+1), 2*(p.groups+1)), nil
}

// backReference matches what the group holds, and nothing while it holds nothing.
func (p *patternParser) backReference(index int) matcher {
	ignoreCase, backward := p.flags.ignoreCase, p.backward
	return func(m *machine, at int, then next) bool {
		start, end := m.captures[2*index], m.captures[2*index+1]
		if start < 0 {
			return then(at)
		}
		from, to := at, at+end-start
		if backward {
			from, to = at-(end-start), at
		}
		if from < 0 || to > len(m.input) {
			return false
		}
		for i := range end - start {
			a, b := m.input[start+i], m.input[from+i]
			if a != b && !(ignoreCase && canonical(a) == canonical(b)) {
				return false
			}
		}
		if backward {
			return then(from)
		}
		return then(to)
	}
}

func (m *machine) boundary(at int) bool {
	before := at > 0 && isWordUnit(m.input[at-1])
	after := at < len(m.input) && isWordUnit(m.input[at])
	return before != after
}

const manyTimes = 1 << 40

// braces reads {n}, {n,} or {n,m}. Anything else leaves the brace a literal.
func (p *patternParser) braces() (low, high int, ok bool) {
	start := p.at
	number := func() (n int, ok bool) {
		for p.at < len(p.src) && isDigitUnit(p.src[p.at]) {
			n, ok = min(n*10+int(p.src[p.at]-'0'), manyTimes), true
			p.at++
		}
		return n, ok
	}
	if p.take("{") {
		if low, ok = number(); ok {
			if high = low; p.take(",") {
				var bounded bool
				if high, bounded = number(); !bounded {
					high = -1
				}
			}
			if p.take("}") {
				return low, high, true
			}
		}
	}
	p.at = start
	return 0, 0, false
}

// repeatUnit repeats a single character without growing the stack.
func repeatUnit(single unitSet, low, high int, lazy, backward bool) matcher {
	return func(m *machine, at int, then next) bool {
		step, room := 1, len(m.input)-at
		if backward {
			step, room = -1, at
		}
		if high >= 0 {
			room = min(room, high)
		}
		matches := func(count int) bool {
			if backward {
				return single(m.input[at-count-1])
			}
			return single(m.input[at+count])
		}
		count := 0
		if lazy {
			for ; ; count++ {
				if count >= low && then(at+step*count) {
					return true
				}
				if count >= room || !matches(count) {
					return false
				}
			}
		}
		for count < room && matches(count) {
			count++
		}
		for ; count >= low; count-- {
			if then(at + step*count) {
				return true
			}
		}
		return false
	}
}

func repeat(atom matcher, low, high int, lazy bool, from, to int) matcher {
	var run func(m *machine, at, low, high int, then next) bool
	run = func(m *machine, at, low, high int, then next) bool {
		if high == 0 {
			return then(at)
		}
		again := func() bool {
			saved := append([]int(nil), m.captures[from:to]...)
			for i := from; i < to; i++ {
				m.captures[i] = -1
			}
			if atom(m, at, func(end int) bool {
				if low == 0 && end == at {
					return false
				}
				rest := high
				if rest > 0 {
					rest--
				}
				return run(m, end, max(0, low-1), rest, then)
			}) {
				return true
			}
			copy(m.captures[from:to], saved)
			return false
		}
		if low > 0 {
			return again()
		}
		if lazy {
			return then(at) || again()
		}
		return again() || then(at)
	}
	return func(m *machine, at int, then next) bool { return run(m, at, low, high, then) }
}

// group reads what follows an opening parenthesis.
func (p *patternParser) group() (group matcher, quantifiable bool, err error) {
	outer, backward := p.flags, p.backward
	defer func() { p.flags, p.backward = outer, backward }()
	index := 0
	look, wanted := false, true
	quantifiable = true
	switch {
	case p.take("?:"):
	case p.take("?="):
		look, p.backward = true, false
	case p.take("?!"):
		look, wanted, p.backward = true, false, false
	case p.take("?<="):
		look, p.backward, quantifiable = true, true, false
	case p.take("?<!"):
		look, wanted, p.backward, quantifiable = true, false, true, false
	case p.take("?<"):
		if err := p.groupName(); err != nil {
			return nil, false, err
		}
		p.groups++
		index = p.groups
	case p.take("?"):
		if err := p.modifiers(); err != nil {
			return nil, false, err
		}
	default:
		p.groups++
		index = p.groups
	}
	body, err := p.alternatives()
	if err != nil {
		return nil, false, err
	}
	if !p.take(")") {
		return nil, false, errRegexp
	}
	switch {
	case look:
		return func(m *machine, at int, then next) bool {
			saved := append([]int(nil), m.captures...)
			found := body(m, at, func(int) bool { return true })
			if !wanted {
				copy(m.captures, saved)
				return !found && then(at)
			}
			if found && then(at) {
				return true
			}
			copy(m.captures, saved)
			return false
		}, quantifiable, nil
	case index > 0:
		return func(m *machine, at int, then next) bool {
			return body(m, at, func(end int) bool {
				start, last := m.captures[2*index], m.captures[2*index+1]
				m.captures[2*index], m.captures[2*index+1] = min(at, end), max(at, end)
				if then(end) {
					return true
				}
				m.captures[2*index], m.captures[2*index+1] = start, last
				return false
			})
		}, true, nil
	}
	return body, true, nil
}

func (p *patternParser) groupName() error {
	start := p.at
	for p.at < len(p.src) && p.src[p.at] != '>' {
		p.at++
	}
	name := FromUnits(p.src[start:p.at])
	if name == "" || !p.take(">") || p.names[name] {
		return errRegexp
	}
	for i, r := range name {
		letter := unicode.IsLetter(r) || unicode.Is(unicode.Nl, r) || r == '$' || r == '_'
		if !letter && (i == 0 || !unicode.Is(unicode.Mn, r) && !unicode.Is(unicode.Mc, r) && !unicode.Is(unicode.Nd, r) && !unicode.Is(unicode.Pc, r) && r != 0x200C && r != 0x200D) {
			return errRegexp
		}
	}
	p.names[name], p.named = true, true
	return nil
}

// modifiers reads (?ims-ims:
func (p *patternParser) modifiers() error {
	seen, on := map[uint16]bool{}, true
	any := false
	for p.at < len(p.src) {
		c := p.src[p.at]
		p.at++
		switch c {
		case ':':
			if !any {
				return errRegexp
			}
			return nil
		case '-':
			if !on {
				return errRegexp
			}
			on = false
			continue
		case 'i':
			p.flags.ignoreCase = on
		case 'm':
			p.flags.multiline = on
		case 's':
			p.flags.dotAll = on
		default:
			return errRegexp
		}
		if seen[c] {
			return errRegexp
		}
		seen[c], any = true, true
	}
	return errRegexp
}

func (p *patternParser) literal(unit uint16) unitSet {
	if !p.flags.ignoreCase {
		return func(c uint16) bool { return c == unit }
	}
	want := canonical(unit)
	return func(c uint16) bool { return c == unit || canonical(c) == want }
}

func hexUnit(c uint16) (int, bool) {
	switch {
	case c >= '0' && c <= '9':
		return int(c - '0'), true
	case c >= 'a' && c <= 'f':
		return int(c-'a') + 10, true
	case c >= 'A' && c <= 'F':
		return int(c-'A') + 10, true
	}
	return 0, false
}

func (p *patternParser) hex(digits int) (uint16, bool) {
	if len(p.src)-p.at < digits {
		return 0, false
	}
	value := 0
	for i := range digits {
		d, ok := hexUnit(p.src[p.at+i])
		if !ok {
			return 0, false
		}
		value = value<<4 | d
	}
	p.at += digits
	return uint16(value), true
}

// escape reads what follows a backslash: a class such as \d or one character.
func (p *patternParser) escape(inClass bool) (unitSet, uint16, error) {
	if p.at >= len(p.src) {
		return nil, 0, errRegexp
	}
	c := p.src[p.at]
	p.at++
	switch c {
	case 'd':
		return isDigitUnit, 0, nil
	case 'D':
		return negate(isDigitUnit), 0, nil
	case 's':
		return isSpaceUnit, 0, nil
	case 'S':
		return negate(isSpaceUnit), 0, nil
	case 'w':
		return isWordUnit, 0, nil
	case 'W':
		return negate(isWordUnit), 0, nil
	case 't':
		return nil, '\t', nil
	case 'n':
		return nil, '\n', nil
	case 'v':
		return nil, '\v', nil
	case 'f':
		return nil, '\f', nil
	case 'r':
		return nil, '\r', nil
	case 'b':
		if inClass {
			return nil, '\b', nil
		}
	case 'c':
		if p.at < len(p.src) {
			if l := p.src[p.at]; l >= 'a' && l <= 'z' || l >= 'A' && l <= 'Z' || inClass && (isDigitUnit(l) || l == '_') {
				p.at++
				return nil, l % 32, nil
			}
		}
		p.at--
		return nil, '\\', nil
	case 'x':
		if unit, ok := p.hex(2); ok {
			return nil, unit, nil
		}
	case 'u':
		if unit, ok := p.hex(4); ok {
			return nil, unit, nil
		}
	case 'k':
		p.reference = true
	}
	if c >= '0' && c <= '7' {
		value := c - '0'
		for i := 0; i < 2 && p.at < len(p.src) && p.src[p.at] >= '0' && p.src[p.at] <= '7' && value*8+p.src[p.at]-'0' < 256; i++ {
			value = value*8 + p.src[p.at] - '0'
			p.at++
		}
		return nil, value, nil
	}
	return nil, c, nil
}

func (p *patternParser) class() (unitSet, error) {
	inverted := p.take("^")
	var sets []unitSet
	type span struct{ low, high uint16 }
	var spans []span
	one := func() (unitSet, uint16, error) {
		if p.take(`\`) {
			return p.escape(true)
		}
		c := p.src[p.at]
		p.at++
		return nil, c, nil
	}
	for {
		if p.at >= len(p.src) {
			return nil, errRegexp
		}
		if p.take("]") {
			break
		}
		set, low, err := one()
		if err != nil {
			return nil, err
		}
		if !p.peek('-') || p.at+1 >= len(p.src) || p.src[p.at+1] == ']' {
			if set != nil {
				sets = append(sets, set)
			} else {
				spans = append(spans, span{low, low})
			}
			continue
		}
		p.at++
		upper, high, err := one()
		if err != nil {
			return nil, err
		}
		if set != nil || upper != nil {
			spans = append(spans, span{'-', '-'})
			for _, end := range []struct {
				set  unitSet
				unit uint16
			}{{set, low}, {upper, high}} {
				if end.set != nil {
					sets = append(sets, end.set)
				} else {
					spans = append(spans, span{end.unit, end.unit})
				}
			}
			continue
		}
		if low > high {
			return nil, errRegexp
		}
		spans = append(spans, span{low, high})
	}
	has := func(c uint16) bool {
		for _, s := range spans {
			if c >= s.low && c <= s.high {
				return true
			}
		}
		for _, set := range sets {
			if set(c) {
				return true
			}
		}
		return false
	}
	ignoreCase := p.flags.ignoreCase
	return func(c uint16) bool {
		found := has(c)
		if !found && ignoreCase {
			for _, other := range caseVariants()[canonical(c)] {
				if has(other) {
					found = true
					break
				}
			}
		}
		return found != inverted
	}, nil
}

// canonical is Canonicalize for the i flag without u: the upper case form, when
// it is one code unit and does not turn a non-ASCII letter into an ASCII one.
func canonical(c uint16) uint16 {
	if c < 128 {
		if c >= 'a' && c <= 'z' {
			return c - 'a' + 'A'
		}
		return c
	}
	switch {
	// These have an upper case of two letters.
	case c >= 0x1F80 && c <= 0x1FAF, c == 0x1FB3, c == 0x1FBC, c == 0x1FC3, c == 0x1FCC, c == 0x1FF3, c == 0x1FFC:
		return c
	}
	upper := unicode.ToUpper(rune(c))
	if upper < 128 || upper > 0xFFFF {
		return c
	}
	return uint16(upper)
}

var caseVariants = sync.OnceValue(func() map[uint16][]uint16 {
	variants := map[uint16][]uint16{}
	for c := range 0x10000 {
		if upper := canonical(uint16(c)); upper != uint16(c) {
			if variants[upper] == nil {
				variants[upper] = []uint16{upper}
			}
			variants[upper] = append(variants[upper], uint16(c))
		}
	}
	return variants
})
