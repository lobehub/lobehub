package rules

import (
	"bufio"
	"compress/gzip"
	"os"
	"path/filepath"
	"testing"

	"github.com/lobehub/lobehub/go/agent/js"
)

type answer func(input *js.Object) (any, error)

func messagesOf(in *js.Object) []any { return array(in.Get("messages")) }

// compare checks a file written by loop/scripts/record-rules.sh. AGENT_RUNTIME_RULES_DIR
// names a directory with a bigger set.
func compare(t *testing.T, area string, answers map[string]answer) {
	t.Helper()
	t.Parallel()
	directory := os.Getenv("AGENT_RUNTIME_RULES_DIR")
	if directory == "" {
		directory = "testdata"
	}
	file, err := os.Open(filepath.Join(directory, area+".jsonl.gz"))
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	text, err := gzip.NewReader(file)
	if err != nil {
		t.Fatal(err)
	}
	scanner := bufio.NewScanner(text)
	scanner.Buffer(nil, 1<<26)
	counts, failures := map[string]int{}, map[string]int{}
	for scanner.Scan() {
		parsed, err := js.Parse(scanner.Text())
		if err != nil {
			t.Fatal(err)
		}
		vector := js.AsObject(parsed)
		kind := js.AsString(vector.Get("kind"))
		input := js.AsObject(vector.Get("input"))
		counts[kind]++
		before := string(js.Stringify(input))
		output, err := answers[kind](input)
		got, want := string(js.Stringify(output)), string(js.Stringify(vector.Get("output")))
		if err != nil {
			got = "throws"
		}
		if thrown := vector.Get("throws"); !js.IsUndefined(thrown) {
			want = "throws"
			if message, ok := thrown.(string); ok && err != nil {
				got, want = err.Error(), message
			}
		}
		if got != want {
			if failures[kind]++; failures[kind] <= 5 {
				t.Errorf("%s %s\n got %s\nwant %s", kind, before, got, want)
			}
		}
		if after := string(js.Stringify(input)); after != before {
			t.Errorf("%s changed its input\nfrom %s\n  to %s", kind, before, after)
		}
	}
	if err := scanner.Err(); err != nil {
		t.Fatal(err)
	}
	for kind := range answers {
		if counts[kind] == 0 {
			t.Errorf("no %s cases", kind)
		}
	}
	t.Log(counts, "failures", failures)
}
