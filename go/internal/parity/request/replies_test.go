package request

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

// recordedBody replays a response in the reads it was recorded with.
type recordedBody struct {
	reads [][]byte
	end   error
	// tick is how long each read takes.
	tick  time.Duration
	clock *time.Time
}

func (b *recordedBody) Read(p []byte) (int, error) {
	*b.clock = b.clock.Add(b.tick)
	if len(b.reads) == 0 {
		return 0, b.end
	}
	n := copy(p, b.reads[0])
	if b.reads[0] = b.reads[0][n:]; len(b.reads[0]) == 0 {
		b.reads = b.reads[1:]
	}
	return n, nil
}

func (b *recordedBody) Close() error { return nil }

func recordedResponse(t *testing.T, reply *js.Object, clock *time.Time) *http.Response {
	t.Helper()
	data := []byte(js.AsString(reply.Get("body")))
	if reply.Get("encoding") == "base64" {
		var err error
		if data, err = base64.StdEncoding.DecodeString(string(data)); err != nil {
			t.Fatal(err)
		}
	} else {
		data = []byte(strings.ToValidUTF8(string(data), "\uFFFD"))
	}
	body := &recordedBody{end: io.EOF, clock: clock}
	if tick, ok := reply.Get("tick").(float64); ok {
		body.tick = time.Duration(tick) * time.Millisecond
	}
	switch reply.Get("end") {
	case "closed":
		body.end = io.ErrUnexpectedEOF
	case "reset":
		body.end = syscall.ECONNRESET
	}
	from := 0
	cuts, _ := js.AsArray(reply.Get("cuts"))
	for _, cut := range append(cuts, float64(len(data))) {
		if to := int(cut.(float64)); to > from {
			body.reads = append(body.reads, data[from:to])
			from = to
		}
	}
	status, ok := reply.Get("status").(float64)
	if !ok {
		status = 200
	}
	response := &http.Response{Status: fmt.Sprintf("%d %s", int(status), js.AsString(reply.Get("statusText"))), StatusCode: int(status), Header: http.Header{}, Body: body}
	for name, value := range js.AsObject(reply.Get("headers")).All() {
		response.Header.Set(name, js.AsString(value))
	}
	return response
}

// sorted is the value with its object keys in order, for records whose order
// means nothing.
func sorted(value any) any {
	switch v := value.(type) {
	case []any:
		out := make([]any, len(v))
		for i := range v {
			out[i] = sorted(v[i])
		}
		return out
	case *js.Object:
		var keys []string
		for key, item := range v.All() {
			if !js.IsUndefined(item) {
				keys = append(keys, key)
			}
		}
		sort.Strings(keys)
		out := js.Obj()
		for _, key := range keys {
			out.Set(key, sorted(v.Get(key)))
		}
		return out
	}
	return value
}

func text(value any) string {
	if data := js.Stringify(value); data != nil {
		return string(data)
	}
	return "undefined"
}

func parts(list []modelruntime.Part) []any {
	out := []any{}
	for _, part := range list {
		if part.Image != "" {
			out = append(out, js.Obj("image", part.Image, "type", "image"))
		} else {
			out = append(out, js.Obj("text", part.Text, "type", "text"))
		}
	}
	return out
}

func hasImage(list []modelruntime.Part) bool {
	for _, part := range list {
		if part.Image != "" {
			return true
		}
	}
	return false
}

// kept is the attempt's snapshot.
func kept(c *modelruntime.Completion, provider string, payload *js.Object) *js.Object {
	calls := []any{}
	for _, call := range c.ToolCalls {
		calls = append(calls, call)
	}
	out := js.Obj(
		"answerSalvagedFromReasoning", c.AnswerFromThinking, "content", c.Content, "contentParts", parts(c.ContentParts),
		"grounding", nil, "hasContentImages", hasImage(c.ContentParts), "hasReasoningImages", hasImage(c.ReasoningParts),
		"imageList", []any{}, "reasoningParts", parts(c.ReasoningParts), "thinkingContent", c.Thinking, "toolCalls", calls,
	)
	for key, value := range map[string]*js.Object{"grounding": c.Grounding, "reasoning": c.Reasoning, "speed": c.Speed, "usage": c.Usage} {
		if value != nil {
			out.Set(key, value)
		}
	}
	if c.FinishReason != "" {
		out.Set("finishReason", c.FinishReason)
	}
	if c.CacheSeconds != 0 {
		out.Set("ttlSeconds", c.CacheSeconds)
	} else if estimate := c.CacheWriteDuration(provider, payload, false); estimate != "" {
		out.Set("promptCacheEstimate", estimate)
	}
	return out
}

func readReply(t *testing.T, line, wantLine string) string {
	in, err := ParseInput(line, "testdata/blobs")
	if err != nil {
		t.Fatal(err)
	}
	in.Request.Version = recordedVersion(wantLine)
	value, err := js.Parse(wantLine)
	if err != nil {
		t.Fatal(err)
	}
	want := js.AsObject(value)
	request, err := modelruntime.Convert(&in.Request)
	if err != nil {
		return "Convert: " + err.Error()
	}
	root, _ := js.Parse(line)
	reply := js.AsObject(js.AsObject(root).Get("reply"))
	var got []any
	ids := 0
	clock := time.UnixMilli(1_766_491_724_000)
	options := modelruntime.ReadOptions{
		StartedAt: clock, Now: func() time.Time { return clock }, Provider: in.Request.Route.Provider, Attempt: 1, MaxAttempts: 1,
		NewID: func() string { ids++; return fmt.Sprintf("id%d", ids) },
	}
	var completion *modelruntime.Completion
	if reply.Get("end") == "refused" {
		err = request.ConnectionFailure(errors.New("connect ECONNREFUSED 127.0.0.1:443"))
	} else {
		completion, err = request.Read(context.Background(), recordedResponse(t, reply, &clock), options, func(event modelruntime.Event) error {
			record := js.Obj("event", event.Type, "data", text(event.Data))
			if in.Request.Route.APIType != "cloudflare" { // whose events have no id
				record = js.Obj("id", event.ID).Assign(record)
			}
			got = append(got, record)
			return nil
		})
	}
	failure := &modelruntime.Failure{}
	if err != nil && !errors.As(err, &failure) {
		return "Read: " + err.Error()
	}
	differ := func(what string, got, want any) string {
		a, b := text(sorted(got)), text(sorted(want))
		if a == b {
			return ""
		}
		at := 0
		for at < len(a) && at < len(b) && a[at] == b[at] {
			at++
		}
		from := max(0, at-80)
		return what + " differs at " + b[from:at] + "\n   go: " + clip(a[at:]) + "\n want: " + clip(b[at:])
	}
	described := js.Obj("message", failure.Message, "name", failure.Name).Assign(failure.Detail)
	if failure.Cause != nil {
		described.Set("cause", failure.Cause)
	}
	if want.Has("thrown") {
		if err == nil || completion != nil {
			return "accepts the response, want " + text(want.Get("thrown"))
		}
		if !js.AsObject(want.Get("thrown")).Has("name") {
			described = failure.Detail
		}
		return differ("thrown", described, want.Get("thrown"))
	}
	if reply.Get("end") == "refused" && in.Request.Route.APIType == "huggingface" {
		// The TypeScript client only connects once the answer is read.
		if stream := in.Request.Payload.Get("stream"); stream == false {
			// Asked for a whole answer, the runtime loses the reason and reports an empty one.
			return ""
		}
		events, _ := js.AsArray(want.Get("events"))
		data, _ := js.Parse(js.AsString(js.AsObject(events[0]).Get("data")))
		return differ("failure", failure.Detail, js.AsObject(js.AsObject(data).Get("body")).Without("name"))
	}
	if completion == nil {
		return "refuses the response: " + text(failure.Detail)
	}
	crashed := failure.Name == "TypeError" || failure.Name == "ZodError" || failure.Name == "SyntaxError"
	events, _ := js.AsArray(want.Get("events"))
	if crashed && len(events) < len(got) {
		// The runtime drops what was in flight when it crashed.
		got = got[:len(events)]
	}
	for i := range max(len(events), len(got)) {
		a, b := "nothing", "nothing"
		if i < len(got) {
			a = text(got[i])
		}
		if i < len(events) {
			b = text(events[i])
		}
		if a != b {
			return fmt.Sprintf("event %d\n   go: %s\n want: %s", i, a, b)
		}
	}
	wantFailure := want.Get("failure")
	if js.IsUndefined(wantFailure) != (err == nil) {
		return "error " + describe(err) + " " + text(failure.Detail) + ", want " + text(wantFailure)
	}
	if err != nil {
		if diff := differ("failure", described, wantFailure); diff != "" {
			return diff
		}
	}
	if record := want.Get("completion"); !js.IsUndefined(record) {
		if diff := differ("completion", completion.Record(), record); diff != "" {
			return diff
		}
	}
	if snapshot := want.Get("kept"); !js.IsUndefined(snapshot) {
		return differ("kept", kept(completion, in.Request.Route.Provider, in.Request.Payload), snapshot)
	}
	return ""
}

// TestRepliesMatchTypeScript compares the events, the final result and the
// errors with what the TypeScript runtime made of the same responses.
// scripts/record-parity.sh writes the files.
func TestRepliesMatchTypeScript(t *testing.T) {
	dir := "testdata"
	if other := os.Getenv("AGENT_RUNTIME_PARITY_DIR"); other != "" {
		dir = other
	}
	files, _ := filepath.Glob(filepath.Join(dir, "*.replies.jsonl"))
	if len(files) == 0 {
		t.Fatal("no recorded replies")
	}
	for _, file := range files {
		t.Run(strings.TrimSuffix(filepath.Base(file), ".replies.jsonl"), func(t *testing.T) {
			replies := readLines(t, file)
			want := readLines(t, strings.TrimSuffix(file, ".replies.jsonl")+".events.jsonl")
			if len(replies) != len(want) {
				t.Fatalf("%d replies, %d results", len(replies), len(want))
			}
			failed := 0
			for i, line := range replies {
				if diff := readReply(t, line, want[i]); diff != "" {
					if failed++; failed <= 10 {
						t.Errorf("line %d: %s", i+1, diff)
					}
				}
			}
			t.Logf("%d of %d differ", failed, len(replies))
		})
	}
}
