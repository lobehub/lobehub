package js

import (
	"bufio"
	"os"
	"testing"
)

// The expected messages are what Node reports; see loop/scripts/record-syntax.mts.
func TestSyntaxErrorsAreWordedLikeV8(t *testing.T) {
	file, err := os.Open("testdata/syntax.jsonl")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = file.Close() }()
	for lines := bufio.NewScanner(file); lines.Scan(); {
		line, err := Parse(lines.Text())
		if err != nil {
			t.Fatal(err)
		}
		text, want := line.([]any)[0].(string), line.([]any)[1]
		var got any
		if _, err := Parse(text); err != nil {
			got = err.Error()
		}
		if got != want {
			t.Errorf("Parse(%q)\n got %v\nwant %v", text, got, want)
		}
	}
}

func TestTextGrowsLikeConcat(t *testing.T) {
	half := func(text string) string {
		value, err := Parse(text)
		if err != nil {
			t.Fatal(err)
		}
		return value.(string)
	}
	high, low := half(`"\ud83d"`), half(`"\ude00"`)
	var text Text
	var parts []string
	want := ""
	for _, more := range []string{"", "a", high, low, high, high, low + "b", low, "", "c" + high, "d"} {
		want = Concat(want, more)
		parts = append(parts, text.Add(more), want)
	}
	for i := 0; i < len(parts); i += 2 {
		if parts[i] != parts[i+1] {
			t.Errorf("after %d additions: %q, want %q", i/2+1, parts[i], parts[i+1])
		}
	}
}
