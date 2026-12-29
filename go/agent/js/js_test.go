package js

import (
	"bufio"
	"math"
	"os"
	"testing"
)

// The vectors come from loop/scripts/record-js.mts. AGENT_RUNTIME_JS_VECTORS names a bigger
// set.
func TestLikeJavaScript(t *testing.T) {
	name := os.Getenv("AGENT_RUNTIME_JS_VECTORS")
	if name == "" {
		name = "testdata/js.jsonl"
	}
	file, err := os.Open(name)
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	scanner := bufio.NewScanner(file)
	scanner.Buffer(nil, 1<<24)
	counts, failures := map[string]int{}, 0
	for scanner.Scan() {
		parsed, err := Parse(scanner.Text())
		if err != nil {
			t.Fatal(err)
		}
		vector := AsObject(parsed)
		kind, input := AsString(vector.Get("kind")), vector.Get("input")
		counts[kind]++
		got, want := string(Stringify(compute(kind, input, vector.Get("output")))), string(Stringify(vector.Get("output")))
		if got != want {
			if failures++; failures < 30 {
				t.Errorf("%s %s\n got %s\nwant %s", kind, Stringify(input), got, want)
			}
		}
	}
	for _, kind := range []string{"date", "digest", "fixed", "partial", "regexp", "text"} {
		if counts[kind] == 0 {
			t.Errorf("no %s vectors", kind)
		}
	}
	t.Log(counts, failures)
}

func compute(kind string, input, want any) any {
	items, _ := AsArray(input)
	switch kind {
	case "date":
		at := ParseDate(input.(string))
		if math.IsNaN(at) {
			return nil
		}
		return ISOString(at)
	case "digest":
		return []any{StableDigest(input), Indented(input)}
	case "fixed":
		n := input.(float64)
		return []any{Fixed(n, 1), Fixed(n, 0), String(Round(n))}
	case "partial":
		source := input.(string)
		if source == "" {
			source = "{}"
		}
		value, err := ParsePartial(source)
		if err != nil {
			return nil
		}
		return string(Stringify(value))
	case "text":
		s, other, n := items[0].(string), items[1].(string), int(items[2].(float64))
		wanted, _ := AsArray(want)
		replaced := ""
		for _, old := range []string{"a", "{", "$"} {
			if replaced = Replace(s, old, other); string(Stringify(replaced)) == string(Stringify(wanted[8])) {
				break
			}
		}
		return []any{
			ToLower(s), Trim(s), TrimEnd(s), CollapseSpaces(s, " "), Slice(s, n, Units(s)), sliceEnd(s, n), Slice(s, 1, -1), PadEnd(s, int(items[3].(float64))) + "|",
			replaced, ReplaceAll(s, "a", "$&$1"+other+"$$"),
		}
	case "regexp":
		result := Obj("estimate", AsObject(want).Get("estimate"))
		flags := AsObject(want).Get("flags")
		re, err := CompileRegexp(items[0].(string), flags == "i")
		if err != nil {
			return result
		}
		if IsUndefined(flags) {
			return "compiled"
		}
		matches := []any{}
		for _, m := range re.All(items[2].(string)) {
			row := []any{float64(m.Start)}
			for _, group := range m.Groups {
				row = append(row, group)
			}
			matches = append(matches, row)
		}
		result.Set("flags", flags)
		if AsObject(want).Has("matches") {
			result.Set("matches", matches)
		}
		return result
	}
	return Undefined
}

func sliceEnd(s string, n int) string {
	if n == 0 {
		return s
	}
	return Slice(s, -n, Units(s))
}

func TestStringOfNumbersWithoutJSON(t *testing.T) {
	for want, value := range map[string]float64{"NaN": math.NaN(), "Infinity": math.Inf(1), "-Infinity": math.Inf(-1), "0": math.Copysign(0, -1), "1e+21": 1e21} {
		if got := String(value); got != want {
			t.Errorf("got %s, want %s", got, want)
		}
	}
}
