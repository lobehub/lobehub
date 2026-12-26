package contextengine

import (
	"math"
	"strings"

	"github.com/lobehub/lobehub/go/agent/js"
)

// The by-regexp load rule accepts patterns whose cost is predictable, and runs
// them against the start of the user message.
const (
	loadRulePatternLimit = 512
	loadRuleInputLimit   = 500
	loadRuleWorkLimit    = 1_000_000
)

func loadRuleMatches(pattern, input string) bool {
	if pattern == "" || input == "" || loadRuleWork(js.ToUnits(pattern)) > loadRuleWorkLimit {
		return false
	}
	re, err := js.CompileRegexp(pattern, true)
	return err == nil && re.Test(js.Head(input, loadRuleInputLimit))
}

type ruleGroup struct {
	alternatives, sequence, last float64
	quantified, alternated       bool
}

func (g *ruleGroup) close() float64 { return g.alternatives + g.sequence*g.last }

func (g *ruleGroup) push(paths float64) {
	g.sequence *= g.last
	g.last = paths
}

// loadRuleWork estimates the steps of the worst match, +Inf for a pattern that
// is not allowed: back-references and a repeated group that holds a quantifier
// or an alternation.
func loadRuleWork(pattern []uint16) float64 {
	rejected := math.Inf(1)
	n := len(pattern)
	if n > loadRulePatternLimit {
		return rejected
	}
	at := func(i int) uint16 {
		if i < n {
			return pattern[i]
		}
		return 0
	}
	stack := []*ruleGroup{{sequence: 1, last: 1}}
	var closed *ruleGroup
	for i := 0; i < n; {
		top := stack[len(stack)-1]
		low, high, size := 0.0, 0.0, 0
		switch c := pattern[i]; c {
		case '\\':
			if next := at(i + 1); next >= '1' && next <= '9' || next == 'k' && at(i+2) == '<' {
				return rejected
			}
			top.push(1)
			closed = nil
			i += 2
			continue
		case '[':
			for i++; i < n && pattern[i] != ']'; i++ {
				if pattern[i] == '\\' {
					i++
				}
			}
			top.push(1)
			closed = nil
			i++
			continue
		case '(':
			stack = append(stack, &ruleGroup{sequence: 1, last: 1})
			closed = nil
			if i++; at(i) != '?' {
				continue
			}
			if i++; at(i) == '<' && at(i+1) != '=' && at(i+1) != '!' {
				for i < n && pattern[i] != '>' {
					i++
				}
				i++
			} else if at(i) == '<' {
				i += 2
			} else {
				i++
			}
			continue
		case ')':
			if len(stack) == 1 {
				return rejected
			}
			stack = stack[:len(stack)-1]
			parent := stack[len(stack)-1]
			parent.alternated = parent.alternated || top.alternated
			parent.quantified = parent.quantified || top.quantified
			parent.push(top.close())
			closed = top
			i++
			continue
		case '|':
			top.alternatives, top.sequence, top.last, top.alternated = top.close(), 1, 1, true
			closed = nil
			i++
			continue
		case '*':
			high, size = math.Inf(1), 1
		case '+':
			low, high, size = 1, math.Inf(1), 1
		case '?':
			high, size = 1, 1
		case '{':
			low, high, size = braceQuantifier(js.FromUnits(pattern[i:]))
		}
		if size == 0 {
			top.push(1)
			closed = nil
			i++
			continue
		}
		if high > 1 && closed != nil && (closed.quantified || closed.alternated) {
			return rejected
		}
		top.last *= max(min(high-low+1, loadRuleInputLimit), 1)
		top.quantified = true
		closed = nil
		if i += size; at(i) == '?' {
			i++
		}
	}
	if len(stack) != 1 {
		return rejected
	}
	work := stack[0].close()
	if at(0) == '^' && stack[0].alternatives == 0 {
		return work
	}
	return work * loadRuleInputLimit
}

func braceQuantifier(s string) (low, high float64, size int) {
	end := strings.IndexByte(s, '}')
	if end < 0 {
		return 0, 0, 0
	}
	first, second, open := strings.Cut(s[1:end], ",")
	digits := func(s string) (n float64, ok bool) {
		for _, c := range []byte(s) {
			if c < '0' || c > '9' {
				return 0, false
			}
			n = n*10 + float64(c-'0')
		}
		return n, true
	}
	low, ok := digits(first)
	if !ok || first == "" {
		return 0, 0, 0
	}
	high = low
	if open {
		if high, ok = digits(second); !ok {
			return 0, 0, 0
		}
		if second == "" {
			high = math.Inf(1)
		}
	}
	return low, high, end + 1
}
