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
