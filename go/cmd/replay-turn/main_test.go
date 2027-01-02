package main

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const example = "testdata/turn.jsonl"

// lines are the values of a field of every output line.
func lines(t *testing.T, text, field string) string {
	t.Helper()
	var out []string
	for line := range strings.Lines(text) {
		var record map[string]any
		if err := json.Unmarshal([]byte(line), &record); err != nil {
			t.Fatal(err)
		}
		value, _ := record[field].(string)
		out = append(out, value)
	}
	return strings.Join(out, " ")
}

func capture(t *testing.T) (address string, seen func() string) {
	var requests bytes.Buffer
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		requests.WriteString(r.URL.Path + " " + string(body) + "\n")
		w.WriteHeader(http.StatusBadRequest)
	}))
	t.Cleanup(server.Close)
	return server.URL, func() string { defer requests.Reset(); return requests.String() }
}

// The example of the README runs with and without a capture service, and in two
// steps with render-request.
func TestTheExample(t *testing.T) {
	var out, errors bytes.Buffer
	if code := run([]string{"-in", example}, nil, &out, &errors); code != 0 {
		t.Fatalf("exit %d: %s%s", code, &out, &errors)
	}
	if got := lines(t, out.String(), "status"); got != "built built built replayed" {
		t.Fatalf("got %s", got)
	}
	address, seen := capture(t)
	payloads := filepath.Join(t.TempDir(), "calls.jsonl")
	out.Reset()
	if code := run([]string{"-in", example, "-capture", address, "-payloads", payloads}, nil, &out, &errors); code != 0 {
		t.Fatalf("exit %d: %s", code, &out)
	}
	requests := seen()
	if got := lines(t, out.String(), "status"); got != "sent sent sent replayed" {
		t.Fatalf("got %s", got)
	}
	for _, path := range []string{"/go/op_example.0.1/api.example.com/v1/messages ", "/go/op_example.1.2/", "/go/op_example.2.1/"} {
		if !strings.Contains(requests, path) {
			t.Fatalf("no %s in %s", path, requests)
		}
	}
	if text, err := os.ReadFile(payloads); err != nil || strings.Count(string(text), "\n") != 3 || !strings.Contains(string(text), `"payload":{"messages":`) {
		t.Fatalf("%v %s", err, text)
	}
	out.Reset()
	if code := run([]string{"-in", example, "-capture", address, "-fresh"}, nil, &out, &errors); code != 0 || !strings.Contains(out.String(), `"fresh":true`) {
		t.Fatalf("exit %d: %s", code, &out)
	}
	if fresh := seen(); fresh != requests {
		t.Fatalf("got %s, want %s", fresh, requests)
	}
	// The suffix keeps the requests of both runs apart.
	if code := run([]string{"-in", example, "-capture", address, "-pictures", "own"}, nil, io.Discard, &errors); code != 0 || !strings.Contains(seen(), "/go/op_example-own.0.1/") {
		t.Fatalf("exit %d", code)
	}
}

func TestExitCodes(t *testing.T) {
	text, err := os.ReadFile(example)
	if err != nil {
		t.Fatal(err)
	}
	good := strings.TrimSpace(string(text))
	change := func(old, next string) string {
		if !strings.Contains(good, old) {
			t.Fatal("no " + old)
		}
		return strings.Replace(good, old, next, 1)
	}
	missing := change(`"success":true`, `"stop":false`)
	address, _ := capture(t)
	for name, test := range map[string]struct {
		input string
		code  int
		args  []string
		last  string
	}{
		"missing input":       {missing, 2, nil, "missing"},
		"a mismatch":          {change(`"toolResults":[`, `"toolResults":[{"toolCallId":"toolu_9","messageId":"msg_t9"},`), 1, nil, "mismatch"},
		"bad input":           {"{", 1, nil, "failed"},
		"both":                {missing + "\n{", 1, nil, "failed"},
		"an unknown protocol": {change(`"apiType":"anthropic"`, `"apiType":"other"`), 1, []string{"-capture", address}, "replayed"},
		"no route":            {change(`"apiType":"anthropic",`, ``), 2, []string{"-capture", address}, "replayed"},
	} {
		t.Run(name, func(t *testing.T) {
			var out bytes.Buffer
			code := run(append(test.args, "-in", "-"), strings.NewReader(test.input), &out, io.Discard)
			if statuses := lines(t, out.String(), "status"); code != test.code || !strings.HasSuffix(statuses, test.last) {
				t.Fatalf("exit %d: %s\n%s", code, statuses, &out)
			}
		})
	}
	for _, pictures := range []string{"both", "own"} {
		if code := run([]string{"-in", example, "-pictures", pictures}, nil, io.Discard, io.Discard); code != 1 {
			t.Fatalf("-pictures %s without a capture service: exit %d", pictures, code)
		}
	}
}
