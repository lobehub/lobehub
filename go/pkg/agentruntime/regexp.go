package agentruntime

import (
	"errors"
	"slices"
	"unicode/utf8"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// Manifests and security rules carry JavaScript regular expressions. Go's
// regexp lacks look-around and reads other parts differently, so this is a
// matcher for RegExp.prototype.test without flags. It works on UTF-16 units and
// follows all alternatives at once, so no pattern can make it backtrack.

var (
	errRegexpSyntax      = errors.New("invalid regular expression")
	errRegexpUnsupported = errors.New("unsupported regular expression")
)

const maxRegexpSize = 50_000

type unitRange struct{ low, high uint16 }

type unitSet struct {
	ranges  []unitRange
	negated bool
}

func (s *unitSet) has(unit uint16) bool {
	return s.negated != slices.ContainsFunc(s.ranges, func(r unitRange) bool { return unit >= r.low && unit <= r.high })
}

type operation byte

const (
	opSet operation = iota
	opSplit
	opJump
	opStart
	opEnd
	opBoundary
	opNotBoundary
	opLook
	opMatch
)

type step struct {
	op   operation
	x, y int
	set  *unitSet
	look *look
}

type look struct {
	steps          []step
	behind, negate bool
}

// jsRegexp is `new RegExp(pattern)`.
type jsRegexp struct{ steps []step }

type matcher struct {
	text []uint16
	// behind caches, for each look-behind, the positions one ends at.
	behind map[*look][]bool
}

// test is RegExp.prototype.test.
func (re *jsRegexp) test(text string) bool {
	m := &matcher{text: js.ToUnits(text), behind: map[*look][]bool{}}
	return m.run(re.steps, 0, true, nil)
}

func isWordUnit(c uint16) bool {
	return c < utf8.RuneSelf && (c == '_' || c >= '0' && c <= '9' || c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z')
}

func (m *matcher) atBoundary(at int) bool {
	return (at > 0 && isWordUnit(m.text[at-1])) != (at < len(m.text) && isWordUnit(m.text[at]))
}

// run reports whether steps match from start, or from anywhere after it when
// floating. With ends it records every end position instead of stopping.
func (m *matcher) run(steps []step, start int, floating bool, ends []bool) bool {
	seen := make([]int, len(steps))
	var current, next []int
	for at := start; at <= len(m.text); at++ {
		matched := false
		stack := make([]int, 0, 8)
		visit := func(pc int) {
			if seen[pc] != at+1 {
				seen[pc] = at + 1
				stack = append(stack, pc)
			}
		}
		if at == start || floating {
			current = append(current, 0)
		}
		next = next[:0]
		for _, pc := range current {
			visit(pc)
			for len(stack) > 0 {
				pc := stack[len(stack)-1]
				stack = stack[:len(stack)-1]
				s := &steps[pc]
				holds := false
				switch s.op {
				case opSet:
					if at < len(m.text) && s.set.has(m.text[at]) {
						next = append(next, pc+1)
					}
					continue
				case opSplit:
					visit(s.x)
					visit(s.y)
					continue
				case opJump:
					visit(s.x)
					continue
				case opMatch:
					matched = true
					continue
				case opStart:
					holds = at == 0
				case opEnd:
					holds = at == len(m.text)
				case opBoundary:
					holds = m.atBoundary(at)
				case opNotBoundary:
					holds = !m.atBoundary(at)
				case opLook:
					holds = m.looks(s.look, at) != s.look.negate
				}
				if holds {
					visit(pc + 1)
				}
			}
		}
		if ends != nil {
			ends[at] = matched
		} else if matched {
			return true
		}
		if len(next) == 0 && !floating {
			return false
		}
		current, next = next, current
	}
	return false
}

func (m *matcher) looks(l *look, at int) bool {
	if !l.behind {
		return m.run(l.steps, at, false, nil)
	}
	ends, ok := m.behind[l]
	if !ok {
		ends = make([]bool, len(m.text)+1)
		m.run(l.steps, 0, true, ends)
		m.behind[l] = ends
	}
	return ends[at]
}
