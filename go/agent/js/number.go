package js

import (
	"errors"
	"math"
	"strconv"
	"strings"
)

// ToNumber is Number(value).
func ToNumber(value any) float64 {
	switch v := value.(type) {
	case nil:
		return 0
	case bool:
		if v {
			return 1
		}
		return 0
	case float64:
		return v
	case int:
		return float64(v)
	case string:
		text := Trim(v)
		if text == "" {
			return 0
		}
		for prefix, base := range map[string]float64{"0x": 16, "0o": 8, "0b": 2} {
			if len(text) > 2 && strings.EqualFold(text[:2], prefix) {
				n := 0.0
				for _, c := range strings.ToLower(text[2:]) {
					digit := strings.IndexRune("0123456789abcdef", c)
					if digit < 0 || float64(digit) >= base {
						return math.NaN()
					}
					n = n*base + float64(digit)
				}
				return n
			}
		}
		if unsigned := strings.TrimLeft(text, "+-"); unsigned == "Infinity" && len(text) <= len("+Infinity") {
			return math.Inf(1 - 2*strings.Count(text, "-"))
		}
		if strings.Trim(text, "0123456789+-.eE") != "" {
			return math.NaN()
		}
		n, err := strconv.ParseFloat(text, 64)
		if err != nil && !errors.Is(err, strconv.ErrRange) {
			return math.NaN()
		}
		return n
	case []any:
		return ToNumber(ToString(v))
	}
	return math.NaN()
}

// Add is a + b.
func Add(a, b any) any {
	if isText(a) || isText(b) {
		return Concat(ToString(a), ToString(b))
	}
	return ToNumber(a) + ToNumber(b)
}

func isText(value any) bool {
	switch value.(type) {
	case string, *Object, []any:
		return true
	}
	return false
}

// Or is a || b.
func Or(a, b any) any {
	if Truthy(a) {
		return a
	}
	return b
}

// Coalesce is a ?? b.
func Coalesce(a, b any) any {
	if Nullish(a) {
		return b
	}
	return a
}
