package request

import (
	"bufio"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

var sentVersion = regexp.MustCompile(`(?i)"lobehub/(\d[^" ]*)`)

// recordedVersion is LobeHub's version at the revision a request was recorded
// from. Every release has another one. Few requests name it.
func recordedVersion(line string) string {
	if found := sentVersion.FindStringSubmatch(line); found != nil {
		return found[1]
	}
	return "2.3.11"
}

func readLines(t *testing.T, name string) []string {
	t.Helper()
	file, err := os.Open(name)
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	scanner := bufio.NewScanner(file)
	scanner.Buffer(nil, 256<<20)
	var lines []string
	for scanner.Scan() {
		lines = append(lines, scanner.Text())
	}
	if err := scanner.Err(); err != nil {
		t.Fatal(err)
	}
	return lines
}

// TestRequestsMatchTypeScript compares every byte with what the TypeScript
// runtime sent for the same call. scripts/record-parity.sh writes the files.
// AGENT_RUNTIME_PARITY_DIR points it at a larger generated set.
func TestRequestsMatchTypeScript(t *testing.T) {
	dir := "testdata"
	if other := os.Getenv("AGENT_RUNTIME_PARITY_DIR"); other != "" {
		dir = other
	}
	files, _ := filepath.Glob(filepath.Join(dir, "*.calls.jsonl"))
	if len(files) == 0 {
		t.Fatal("no recorded calls")
	}
	for _, file := range files {
		t.Run(strings.TrimSuffix(filepath.Base(file), ".calls.jsonl"), func(t *testing.T) {
			calls := readLines(t, file)
			want := readLines(t, strings.TrimSuffix(file, ".calls.jsonl")+".requests.jsonl")
			if len(calls) != len(want) {
				t.Fatalf("%d calls, %d requests", len(calls), len(want))
			}
			failed := 0
			for i, line := range calls {
				if diff := compare(t, line, want[i]); diff != "" {
					if failed++; failed <= 10 {
						t.Errorf("line %d: %s", i+1, diff)
					}
				}
			}
			t.Logf("%d of %d differ", failed, len(calls))
		})
	}
}

func compare(t *testing.T, line, wantLine string) string {
	in, err := ParseInput(line, "testdata/blobs")
	if err != nil {
		t.Fatal(err)
	}
	in.Request.Version = recordedVersion(wantLine)
	value, err := js.Parse(wantLine)
	if err != nil {
		t.Fatal(err)
	}
	record := js.AsObject(value)
	got, err := modelruntime.Convert(&in.Request)
	if refusal := refusalOf(line); refusal != "" && err == nil {
		// The request the TypeScript runtime sent last.
		answer := &http.Response{StatusCode: 400, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(refusal))}
		_, failed := got.Read(t.Context(), answer, modelruntime.ReadOptions{}, func(modelruntime.Event) error { return nil })
		var failure *modelruntime.Failure
		if !errors.As(failed, &failure) || failure.ImagesRefused != (record.Get("resent") == true) {
			return "the refusal is read as " + describe(failed)
		}
		if failure.ImagesRefused {
			in.Request.InlineImages = true
			got, err = modelruntime.Convert(&in.Request)
		}
	}
	if record.Has("refused") {
		refused := js.AsString(record.Get("refused"))
		var refusal *modelruntime.RefusedError
		if errors.As(err, &refusal) && refused == "" && in.Request.Route.APIType == "huggingface" {
			// Asked for a whole answer, the runtime loses the reason and reports an empty one.
			return ""
		}
		if !errors.As(err, &refusal) || refusal.Type != refused {
			return "TypeScript refuses with " + refused + ", Go returned " + describe(err)
		}
		return ""
	}
	if err != nil {
		return describe(err)
	}
	want := js.AsObject(record.Get("request"))
	if got.URL != want.Get("url") || got.Method != want.Get("method") {
		return "sends to " + got.Method + " " + got.URL + ", want " + js.AsString(want.Get("url"))
	}
	headers := js.AsObject(want.Get("headers"))
	for name, value := range headers.All() {
		if got.Header(name) != value {
			return "header " + name + ": " + got.Header(name) + ", want " + js.AsString(value)
		}
	}
	if len(got.Headers) != headers.Len() {
		return "sends extra headers"
	}
	if body := js.AsString(want.Get("body")); string(got.Body) != body {
		at := 0
		for at < len(body) && at < len(got.Body) && body[at] == got.Body[at] {
			at++
		}
		from := max(0, at-120)
		return "body differs at " + body[from:at] + "\n   go: " + clip(string(got.Body[at:])) + "\n want: " + clip(body[at:])
	}
	return ""
}

// refusalOf is what the upstream answered to the first request of a call.
func refusalOf(line string) string {
	value, _ := js.Parse(line)
	if refusal := js.AsObject(value).Get("refusal"); js.Truthy(refusal) {
		return string(js.Stringify(js.Obj("error", js.Obj("message", refusal, "type", "invalid_request_error"))))
	}
	return ""
}

func describe(err error) string {
	if err == nil {
		return "a request"
	}
	return err.Error()
}

func clip(s string) string { return s[:min(len(s), 200)] }
