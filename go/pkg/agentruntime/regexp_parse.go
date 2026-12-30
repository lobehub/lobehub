package agentruntime

import (
	"math"
	"strconv"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// The grammar is the one browsers keep for patterns without the u flag: a stray
// `{`, `}` or `]` is a literal, and so is an escape that means nothing.
// Back-references and inline flags are refused.

type nodeKind byte

const (
	nodeEmpty nodeKind = iota
	nodeSet
	nodeSequence
	nodeChoice
	nodeRepeat
	nodeAssertion
	nodeLook
)

type node struct {
	kind           nodeKind
	set            *unitSet
	parts          []*node
	low, high      int // of a repeat; high is -1 without a limit
	op             operation
	behind, negate bool
}

type regexpParser struct {
	pattern []uint16
	at      int
	groups  int
	named   bool
}

func compileRegexp(pattern string) (*jsRegexp, error) {
	p := &regexpParser{pattern: js.ToUnits(pattern)}
	p.countGroups()
	tree, err := p.choice()
	if err != nil {
		return nil, err
	}
	if p.at < len(p.pattern) {
		return nil, errRegexpSyntax
	}
	budget := maxRegexpSize
	steps, err := assemble(tree, &budget)
	if err != nil {
		return nil, err
	}
	return &jsRegexp{steps}, nil
}

// countGroups looks ahead because `\3` is an octal escape unless the pattern
// has a third group anywhere.
func (p *regexpParser) countGroups() {
	inClass := false
	for i := 0; i < len(p.pattern); i++ {
		switch p.pattern[i] {
		case '\\':
			i++
		case '[':
			inClass = true
		case ']':
			inClass = false
		case '(':
			if inClass {
				continue
			}
			if !p.hasAt(i+1, "?") {
				p.groups++
			} else if p.hasAt(i+1, "?<") && !p.hasAt(i+1, "?<=") && !p.hasAt(i+1, "?<!") {
				p.groups++
				p.named = true
			}
		}
	}
}

func (p *regexpParser) hasAt(at int, text string) bool {
	if at+len(text) > len(p.pattern) {
		return false
	}
	for i := range len(text) {
		if p.pattern[at+i] != uint16(text[i]) {
			return false
		}
	}
	return true
}

func (p *regexpParser) take(text string) bool {
	if !p.hasAt(p.at, text) {
		return false
	}
	p.at += len(text)
	return true
}

func (p *regexpParser) choice() (*node, error) {
	var options []*node
	for {
		option, err := p.sequence()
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
	return &node{kind: nodeChoice, parts: options}, nil
}

func (p *regexpParser) sequence() (*node, error) {
	sequence := &node{kind: nodeSequence}
	for p.at < len(p.pattern) && p.pattern[p.at] != '|' && p.pattern[p.at] != ')' {
		item, repeatable, err := p.term()
		if err != nil {
			return nil, err
		}
		low, high, found, err := p.quantifier()
		if err != nil {
			return nil, err
		}
		if found {
			if !repeatable {
				return nil, errRegexpSyntax
			}
			item = &node{kind: nodeRepeat, parts: []*node{item}, low: low, high: high}
		}
		sequence.parts = append(sequence.parts, item)
	}
	return sequence, nil
}

func (p *regexpParser) quantifier() (low, high int, found bool, err error) {
	switch {
	case p.take("*"):
		low, high = 0, -1
	case p.take("+"):
		low, high = 1, -1
	case p.take("?"):
		low, high = 0, 1
	default:
		if low, high, found = p.braces(); !found {
			return 0, 0, false, nil
		}
		if high >= 0 && high < low {
			return 0, 0, false, errRegexpSyntax
		}
	}
	p.take("?") // lazy or greedy makes no difference to whether it matches
	return low, high, true, nil
}

func (p *regexpParser) digits() (int, bool) {
	start, n := p.at, 0
	for ; p.at < len(p.pattern) && p.pattern[p.at] >= '0' && p.pattern[p.at] <= '9'; p.at++ {
		n = min(n*10+int(p.pattern[p.at]-'0'), math.MaxInt32)
	}
	return n, p.at > start
}

// braces reads `{n}`, `{n,}` or `{n,m}`, or nothing.
func (p *regexpParser) braces() (low, high int, ok bool) {
	start := p.at
	if p.take("{") {
		if low, ok = p.digits(); ok {
			high = low
			if p.take(",") {
				if high, ok = p.digits(); !ok {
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

func units(ranges ...unitRange) *node {
	return &node{kind: nodeSet, set: &unitSet{ranges: ranges}}
}

func (p *regexpParser) term() (item *node, repeatable bool, err error) {
	switch {
	case p.take("^"):
		return &node{kind: nodeAssertion, op: opStart}, false, nil
	case p.take("$"):
		return &node{kind: nodeAssertion, op: opEnd}, false, nil
	case p.take(`\b`):
		return &node{kind: nodeAssertion, op: opBoundary}, false, nil
	case p.take(`\B`):
		return &node{kind: nodeAssertion, op: opNotBoundary}, false, nil
	case p.take("."):
		return &node{kind: nodeSet, set: &unitSet{lineBreaks, true}}, true, nil
	case p.take("("):
		return p.group()
	case p.take("["):
		item, err = p.class()
		return item, true, err
	case p.take(`\`):
		item, err = p.escape()
		return item, true, err
	}
	if _, _, ok := p.braces(); ok {
		return nil, false, errRegexpSyntax
	}
	c := p.pattern[p.at]
	if c == '*' || c == '+' || c == '?' {
		return nil, false, errRegexpSyntax
	}
	p.at++
	return units(unitRange{c, c}), true, nil
}

func (p *regexpParser) group() (*node, bool, error) {
	result := &node{kind: nodeLook, parts: make([]*node, 1)}
	repeatable := true
	switch {
	case p.take("?:"):
		result.kind = nodeSequence
	case p.take("?="):
	case p.take("?!"):
		result.negate = true
	case p.take("?<="):
		result.behind, repeatable = true, false
	case p.take("?<!"):
		result.behind, result.negate, repeatable = true, true, false
	case p.take("?<"):
		result.kind = nodeSequence
		if !p.groupName() {
			return nil, false, errRegexpSyntax
		}
	case p.hasAt(p.at, "?"):
		return nil, false, errRegexpUnsupported
	default:
		result.kind = nodeSequence
	}
	inner, err := p.choice()
	if err != nil {
		return nil, false, err
	}
	if !p.take(")") {
		return nil, false, errRegexpSyntax
	}
	result.parts[0] = inner
	return result, repeatable, nil
}

func (p *regexpParser) groupName() bool {
	start := p.at
	for p.at < len(p.pattern) {
		c := p.pattern[p.at]
		p.at++
		if c == '>' {
			return p.at-1 > start
		}
		if !isWordUnit(c) && c != '$' || p.at-1 == start && c >= '0' && c <= '9' {
			return false
		}
	}
	return false
}

var (
	lineBreaks  = []unitRange{{'\n', '\n'}, {'\r', '\r'}, {0x2028, 0x2029}}
	digitRanges = []unitRange{{'0', '9'}}
	wordRanges  = []unitRange{{'0', '9'}, {'A', 'Z'}, {'_', '_'}, {'a', 'z'}}
	spaceRanges = []unitRange{{'\t', '\r'}, {' ', ' '}, {0xA0, 0xA0}, {0x1680, 0x1680}, {0x2000, 0x200A}, {0x2028, 0x2029}, {0x202F, 0x202F}, {0x205F, 0x205F}, {0x3000, 0x3000}, {0xFEFF, 0xFEFF}}
)

func complement(ranges []unitRange) []unitRange {
	var out []unitRange
	from := 0
	for _, r := range ranges {
		if int(r.low) > from {
			out = append(out, unitRange{uint16(from), r.low - 1})
		}
		from = int(r.high) + 1
	}
	if from <= 0xFFFF {
		out = append(out, unitRange{uint16(from), 0xFFFF})
	}
	return out
}

// shorthand reads the letter of `\d`, `\w`, `\s` and their opposites.
func (p *regexpParser) shorthand() []unitRange {
	switch {
	case p.take("d"):
		return digitRanges
	case p.take("D"):
		return complement(digitRanges)
	case p.take("w"):
		return wordRanges
	case p.take("W"):
		return complement(wordRanges)
	case p.take("s"):
		return spaceRanges
	case p.take("S"):
		return complement(spaceRanges)
	}
	return nil
}

// escape reads what follows a backslash outside a class.
func (p *regexpParser) escape() (*node, error) {
	if ranges := p.shorthand(); ranges != nil {
		return units(ranges...), nil
	}
	if p.hasAt(p.at, "k") && p.named {
		return nil, errRegexpUnsupported
	}
	if p.at < len(p.pattern) && p.pattern[p.at] >= '1' && p.pattern[p.at] <= '9' {
		start := p.at
		if n, _ := p.digits(); n <= p.groups {
			return nil, errRegexpUnsupported
		}
		p.at = start
	}
	c, err := p.character(false)
	if err != nil {
		return nil, err
	}
	return units(unitRange{c, c}), nil
}

func (p *regexpParser) hex(size int) (uint16, bool) {
	if p.at+size > len(p.pattern) {
		return 0, false
	}
	text := make([]byte, size)
	for i := range text {
		if p.pattern[p.at+i] > 0x7F {
			return 0, false
		}
		text[i] = byte(p.pattern[p.at+i])
	}
	n, err := strconv.ParseUint(string(text), 16, 16)
	if err != nil {
		return 0, false
	}
	p.at += size
	return uint16(n), true
}

// character reads an escape that stands for one unit.
func (p *regexpParser) character(inClass bool) (uint16, error) {
	if p.at >= len(p.pattern) {
		return 0, errRegexpSyntax
	}
	c := p.pattern[p.at]
	p.at++
	switch c {
	case 't':
		return '\t', nil
	case 'n':
		return '\n', nil
	case 'v':
		return '\v', nil
	case 'f':
		return '\f', nil
	case 'r':
		return '\r', nil
	case 'x':
		if n, ok := p.hex(2); ok {
			return n, nil
		}
	case 'u':
		if n, ok := p.hex(4); ok {
			return n, nil
		}
	case 'c':
		if p.at < len(p.pattern) {
			letter := p.pattern[p.at]
			if letter >= 'a' && letter <= 'z' || letter >= 'A' && letter <= 'Z' || inClass && (letter == '_' || letter >= '0' && letter <= '9') {
				p.at++
				return letter % 32, nil
			}
		}
		p.at--
		return '\\', nil
	}
	if c >= '0' && c <= '7' {
		n := c - '0'
		for size := 1; size < 3 && p.at < len(p.pattern) && p.pattern[p.at] >= '0' && p.pattern[p.at] <= '7'; size++ {
			next := n*8 + p.pattern[p.at] - '0'
			if next > 0xFF {
				break
			}
			n = next
			p.at++
		}
		return n, nil
	}
	return c, nil
}

// member reads one item of a class: a shorthand, or a single unit.
func (p *regexpParser) member() ([]unitRange, uint16, error) {
	if p.take(`\`) {
		if ranges := p.shorthand(); ranges != nil {
			return ranges, 0, nil
		}
		if p.take("b") {
			return nil, '\b', nil
		}
		c, err := p.character(true)
		return nil, c, err
	}
	c := p.pattern[p.at]
	p.at++
	return nil, c, nil
}

func (p *regexpParser) class() (*node, error) {
	set := &unitSet{negated: p.take("^")}
	for {
		if p.at >= len(p.pattern) {
			return nil, errRegexpSyntax
		}
		if p.take("]") {
			return &node{kind: nodeSet, set: set}, nil
		}
		ranges, low, err := p.member()
		if err != nil {
			return nil, err
		}
		if !p.hasAt(p.at, "-") || p.hasAt(p.at, "-]") || p.at+1 >= len(p.pattern) {
			if ranges == nil {
				ranges = []unitRange{{low, low}}
			}
			set.ranges = append(set.ranges, ranges...)
			continue
		}
		p.at++
		others, high, err := p.member()
		if err != nil {
			return nil, err
		}
		if ranges == nil && others == nil {
			if high < low {
				return nil, errRegexpSyntax
			}
			set.ranges = append(set.ranges, unitRange{low, high})
			continue
		}
		// A shorthand cannot bound a range: both ends and the dash stand alone.
		if ranges == nil {
			ranges = []unitRange{{low, low}}
		}
		if others == nil {
			others = []unitRange{{high, high}}
		}
		set.ranges = append(append(append(set.ranges, ranges...), unitRange{'-', '-'}), others...)
	}
}

// The budget bounds counted repeats, nested ones and those of nothing included.
type assembler struct {
	steps  []step
	budget *int
}

func assemble(tree *node, budget *int) ([]step, error) {
	a := &assembler{budget: budget}
	if err := a.add(tree); err != nil {
		return nil, err
	}
	return append(a.steps, step{op: opMatch}), nil
}

func (a *assembler) emit(s step) int {
	a.steps = append(a.steps, s)
	return len(a.steps) - 1
}

func (a *assembler) add(n *node) error {
	if *a.budget--; *a.budget < 0 {
		return errRegexpUnsupported
	}
	switch n.kind {
	case nodeSet:
		a.emit(step{op: opSet, set: n.set})
	case nodeAssertion:
		a.emit(step{op: n.op})
	case nodeLook:
		steps, err := assemble(n.parts[0], a.budget)
		if err != nil {
			return err
		}
		a.emit(step{op: opLook, look: &look{steps, n.behind, n.negate}})
	case nodeSequence:
		for _, part := range n.parts {
			if err := a.add(part); err != nil {
				return err
			}
		}
	case nodeChoice:
		var exits []int
		for i, part := range n.parts {
			last := i == len(n.parts)-1
			split := -1
			if !last {
				split = a.emit(step{op: opSplit})
				a.steps[split].x = split + 1
			}
			if err := a.add(part); err != nil {
				return err
			}
			if !last {
				exits = append(exits, a.emit(step{op: opJump}))
				a.steps[split].y = len(a.steps)
			}
		}
		for _, exit := range exits {
			a.steps[exit].x = len(a.steps)
		}
	case nodeRepeat:
		return a.repeat(n)
	}
	return nil
}

func (a *assembler) repeat(n *node) error {
	for range n.low {
		if err := a.add(n.parts[0]); err != nil {
			return err
		}
	}
	if n.high < 0 {
		split := a.emit(step{op: opSplit})
		a.steps[split].x = split + 1
		if err := a.add(n.parts[0]); err != nil {
			return err
		}
		a.emit(step{op: opJump, x: split})
		a.steps[split].y = len(a.steps)
		return nil
	}
	var exits []int
	for range n.high - n.low {
		split := a.emit(step{op: opSplit})
		a.steps[split].x = split + 1
		exits = append(exits, split)
		if err := a.add(n.parts[0]); err != nil {
			return err
		}
	}
	for _, exit := range exits {
		a.steps[exit].y = len(a.steps)
	}
	return nil
}
