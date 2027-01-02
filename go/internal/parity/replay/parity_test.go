package replay

import (
	"bufio"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"testing"

	"github.com/klauspost/compress/zstd"

	"github.com/lobehub/lobehub/go/internal/agentruntime/store"
	"github.com/lobehub/lobehub/go/internal/parity/request"
	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

// recordedVersion is LobeHub's version at the revision the turns were recorded from.
const recordedVersion = "2.3.11"

// TestTurnsMatchTypeScript replays turns that the TypeScript runtime ran, and
// compares every byte it sent and every row it left behind.
// scripts/record-turns.sh writes the files. AGENT_RUNTIME_TURNS_DIR points the test at a
// larger generated set.
func TestTurnsMatchTypeScript(t *testing.T) {
	dir := "testdata"
	if other := os.Getenv("AGENT_RUNTIME_TURNS_DIR"); other != "" {
		dir = other
	}
	files, _ := filepath.Glob(filepath.Join(dir, "*.turns.jsonl*"))
	if len(files) == 0 {
		t.Fatal("no recorded turns")
	}
	for _, file := range files {
		t.Run(strings.Split(filepath.Base(file), ".")[0], func(t *testing.T) {
			t.Parallel()
			source, err := os.Open(file)
			if err != nil {
				t.Fatal(err)
			}
			defer source.Close()
			var lines io.Reader = source
			if strings.HasSuffix(file, ".zst") {
				packed, err := zstd.NewReader(source, zstd.WithDecoderConcurrency(1))
				if err != nil {
					t.Fatal(err)
				}
				defer packed.Close()
				lines = packed
			}
			scanner := bufio.NewScanner(lines)
			scanner.Buffer(nil, 256<<20)
			for scanner.Scan() {
				turn := parse(scanner.Text())
				t.Run(js.AsString(turn.Get("name")), func(t *testing.T) { sameTurn(t, turn, filepath.Join(dir, "blobs")) })
			}
			if err := scanner.Err(); err != nil {
				t.Fatal(err)
			}
		})
	}
}

func text(value any) string {
	encoded, err := json.Marshal(value)
	if err != nil {
		panic(err)
	}
	return string(encoded)
}

func sameTurn(t *testing.T, want *js.Object, blobs string) {
	config, input := Config{Config: request.Config{Blobs: blobs}}, string(js.Stringify(want.Get("input")))
	done := config.replay(t.Context(), input, 1)
	turn := parse(text(done.turn))
	// The path of a turn whose first request is left to the engine is another
	// one. It leads to the same.
	config.Fresh = true
	fresh := config.replay(t.Context(), input, 1)
	if a, b := text(fresh.turn.End), text(done.turn.End); fresh.turn.Status != done.turn.Status || a != b || len(fresh.requests) != len(done.requests) {
		t.Errorf("a fresh start is %s with %d requests, %s: %s", fresh.turn.Status, len(fresh.requests), a, text(fresh.turn.Problems))
	}
	for i := range min(len(fresh.requests), len(done.requests)) {
		if diff := differ(string(js.Stringify(fresh.requests[i].single)), string(js.Stringify(done.requests[i].single))); diff != "" {
			t.Fatalf("request %d of a fresh start%s", i, diff)
		}
	}
	for _, table := range []func(*Turn) []json.RawMessage{func(t *Turn) []json.RawMessage { return t.Rows }, func(t *Turn) []json.RawMessage { return t.Groups }} {
		if diff := differ(text(table(fresh.turn)), text(table(done.turn))); diff != "" {
			t.Errorf("the rows of a fresh start%s", diff)
		}
	}
	if done.turn.Status != Replayed {
		t.Errorf("the turn is %s: %s", done.turn.Status, js.Stringify(turn.Without("rows", "groups")))
	}
	requests, _ := js.AsArray(want.Get("requests"))
	for i, value := range requests {
		if i == len(done.requests) {
			t.Fatalf("%d requests, want %d", i, len(requests))
		}
		if diff := sameRequest(done.requests[i], js.AsObject(value), blobs); diff != "" {
			t.Fatalf("request %d: %s", i, diff)
		}
	}
	if len(done.requests) != len(requests) {
		t.Errorf("%d requests, want %d", len(done.requests), len(requests))
	}
	// LobeHub runs what follows a decision as an operation of its own, which
	// does not find the question and so forgets to link its answer to its work.
	decided := strings.Contains(string(js.Stringify(want.Get("input"))), `"decision":{`)
	for _, table := range []string{"rows", "groups"} {
		got, _ := js.AsArray(turn.Get(table))
		expected, _ := js.AsArray(want.Get(table))
		if table == "groups" {
			// They have IDs in different forms, and results without an order.
			got, expected = numbered(got), numbered(expected)
		} else {
			expected = withoutUnused(expected)
		}
		if a, b := order(got), order(expected); a != b {
			t.Errorf("%s are %s, want %s", table, a, b)
		}
		for _, value := range expected {
			row := js.AsObject(value)
			at := slices.IndexFunc(got, func(v any) bool { return js.AsObject(v).Get("id") == row.Get("id") })
			if at < 0 {
				continue
			}
			own := js.AsObject(got[at])
			if metadata := js.AsObject(own.Get("metadata")); decided && metadata.Has("work") && !js.AsObject(row.Get("metadata")).Has("work") {
				own = own.With("metadata", metadata.Without("work"))
			}
			if diff := sameRow("", own, row); diff != "" {
				t.Errorf("%s of %s: %s", table, js.AsString(row.Get("role")), diff)
			}
		}
	}
}

func numbered(rows []any) []any {
	out := make([]any, len(rows))
	for i, row := range rows {
		members, _ := js.AsArray(js.AsObject(row).Get("messageIds"))
		members = slices.Clone(members)
		slices.SortFunc(members, func(a, b any) int { return strings.Compare(js.AsString(a), js.AsString(b)) })
		out[i] = js.AsObject(row).With("id", float64(i), "messageIds", members)
	}
	return out
}

// withoutUnused drops the answers LobeHub opened for what follows a decision and
// then did not use, because a message joined or the user stopped. The answer
// before takes their place.
func withoutUnused(rows []any) []any {
	var out []any
	byID, place := map[any]*js.Object{}, map[any]any{}
	for _, value := range rows {
		row := js.AsObject(value)
		if row.Get("role") == "assistant" && row.Get("content") == store.FirstAnswer {
			before := byID[row.Get("parentId")]
			if before != nil && before.Get("role") == "tool" {
				before = byID[before.Get("parentId")]
			}
			if before != nil {
				place[row.Get("id")] = before.Get("id")
				if metadata := js.AsObject(row.Get("metadata")); metadata.Get("interruptedMidStream") == true {
					before.Set("metadata", js.AsObject(before.Get("metadata")).With("interruptedMidStream", true))
				}
				continue
			}
		}
		if parent := place[row.Get("parentId")]; parent != nil {
			row = row.With("parentId", parent)
		}
		byID[row.Get("id")] = row
		out = append(out, row)
	}
	return out
}

// order names the rows one after another. The results of one answer have no
// order among them: LobeHub adds each when its tool ends, Go when they start.
func order(rows []any) string {
	var out, results []string
	for _, value := range append(slices.Clone(rows), js.Obj()) {
		row := js.AsObject(value)
		name := js.AsString(row.Get("role")) + " " + js.String(row.Get("id"))
		if row.Get("role") == "tool" {
			results = append(results, name)
			continue
		}
		slices.Sort(results)
		out, results = append(append(out, results...), name), nil
	}
	return strings.Join(out, ", ")
}

func sameRequest(got *Request, want *js.Object, blobs string) string {
	if got.Kind != want.Get("kind") {
		return "kind " + got.Kind + ", want " + js.AsString(want.Get("kind"))
	}
	same := func(text string) string { return text }
	if got.Kind == summaryKind {
		same = sortResults
	}
	for name, text := range map[string][]byte{"messages": got.Messages, "tools": got.Tools} {
		if diff := differ(same(string(text)), same(string(js.Stringify(want.Get(name))))); diff != "" {
			return name + diff
		}
	}
	in, err := request.ParseInput(string(js.Stringify(got.single)), blobs)
	if err != nil {
		return err.Error()
	}
	in.Request.Version = recordedVersion
	sent, err := modelruntime.Convert(&in.Request)
	if err != nil {
		return err.Error()
	}
	if sent.URL != want.Get("url") {
		return "sent to " + sent.URL + ", want " + js.AsString(want.Get("url"))
	}
	if diff := differ(same(string(sent.Body)), same(js.AsString(want.Get("body")))); diff != "" {
		return "body" + diff
	}
	return ""
}

var resultText = regexp.MustCompile(`<tool_result name=.*?</tool_result>(\\n)?`)

// sortResults gives the results of parallel calls in a transcript an order. In
// LobeHub it is the one they ended in, in Go that of the calls.
func sortResults(text string) string {
	// An answer nobody wrote is in LobeHub's transcript as well.
	text = strings.ReplaceAll(text, `<assistant>...</assistant>\n`, "")
	var out strings.Builder
	var group []string
	last := 0
	flush := func() {
		slices.Sort(group)
		out.WriteString(strings.Join(group, ""))
		group = nil
	}
	for _, at := range resultText.FindAllStringIndex(text, -1) {
		if at[0] > last {
			flush()
			out.WriteString(text[last:at[0]])
		}
		group, last = append(group, strings.TrimSuffix(text[at[0]:at[1]], `\n`)), at[1]
	}
	flush()
	return out.String() + text[last:]
}

// differ shows two texts from shortly before the first difference on.
func differ(got, want string) string {
	if got == want {
		return ""
	}
	at := 0
	for at < len(want) && at < len(got) && want[at] == got[at] {
		at++
	}
	clip := func(s string) string { return s[:min(len(s), 400)] }
	return " differ after " + want[max(0, at-160):at] + "\n   go: " + clip(got[at:]) + "\n want: " + clip(want[at:])
}

// toolNotes tie a tool row to its run, so that the watchdog finds it. Only the Go
// engine writes them.
var toolNotes = map[string]bool{"turnAction": true, "operationId": true}

// sameRow compares two rows. The database keeps no order of the keys.
func sameRow(path string, got, want *js.Object) string {
	for name, expected := range want.All() {
		if empty := js.AsObject(expected); path+name == "plugin.state" && empty != nil && empty.Len() == 0 && !got.Has(name) {
			continue // LobeHub stores this for an approved tool that kept nothing.
		}
		if diff := sameField(path+name, got.Get(name), expected); diff != "" {
			return diff
		}
	}
	for name, value := range got.All() {
		if path == "metadata." && toolNotes[name] {
			continue
		}
		if !want.Has(name) {
			return path + name + " should not be there: " + string(js.Stringify(value))
		}
	}
	return ""
}

func sameField(path string, got, want any) string {
	if a, b := js.AsObject(got), js.AsObject(want); a != nil && b != nil {
		return sameRow(path+".", a, b)
	}
	a, listed := js.AsArray(got)
	b, wanted := js.AsArray(want)
	if listed && wanted && len(a) == len(b) {
		for i := range a {
			if diff := sameField(path+"[]", a[i], b[i]); diff != "" {
				return diff
			}
		}
		return ""
	}
	if !reflect.DeepEqual(got, want) {
		return path + " is " + string(js.Stringify(got)) + ", want " + string(js.Stringify(want))
	}
	return ""
}
