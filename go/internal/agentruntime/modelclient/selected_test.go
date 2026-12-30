package modelclient

import (
	"encoding/binary"
	"hash/crc32"
	"io"
	"net/http"
	"reflect"
	"strings"
	"testing"

	"github.com/lobehub/lobehub/go/pkg/agentruntime"
	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

// failing is the error of a model call whose answer is text, for a turn on the
// selected model that the route leads to "served", known upstream as "upstream-id".
func failing(t *testing.T, api, selected string, status int, text string) *modelruntime.Failure {
	t.Helper()
	u, _ := gated(t, func(out http.ResponseWriter, _ *http.Request) {
		out.Header().Set("Content-Type", "text/event-stream")
		if status != http.StatusOK {
			out.Header().Set("Content-Type", "application/json")
		}
		out.WriteHeader(status)
		_, _ = io.WriteString(out, text)
	})
	route := paid(api, "served", "v")
	route.OptionsJson = `{"modelIdMapping":{"served":"upstream-id"}}`
	request := ask(route)
	request.Model = selected
	_, err := u.Call(t.Context(), request, none)
	failure := failureOf(t, err)
	if said := failure.Message + string(js.Stringify(failure.Detail)); selected == "auto" && (strings.Contains(said, "served") || strings.Contains(said, "upstream-id")) {
		t.Errorf("the error names the model behind Auto: %s", said)
	}
	return failure
}

// An answer that says nothing names the model that was selected.
func TestAnAnswerWithoutContentNamesTheSelectedModel(t *testing.T) {
	for reason, kind := range map[string]string{"stop": "ModelEmptyCompletion", "refusal": "ModelRefusal", "length": "ModelOutputLimitReached"} {
		for selected, shown := range map[string]string{"": "served", "served": "served", "an-alias": "an-alias", "auto": "auto"} {
			failure := failing(t, "openai", selected, http.StatusOK, `data: {"id":"c","choices":[{"index":0,"delta":{},"finish_reason":"`+reason+`"}]}`+"\n\ndata: [DONE]\n\n")
			diagnostics := js.AsObject(failure.Detail.Get("diagnostics"))
			if failure.Type != kind || diagnostics.Get("model") != shown || diagnostics.Get("provider") != "lobehub" {
				t.Errorf("%s of %q became %s, %s", reason, selected, failure.Type, js.Stringify(failure.Detail))
			}
		}
	}
}

// Other errors name the model that served, as the previous engine did, unless
// Auto chose it: nobody is told which one that is.
func TestAnErrorDoesNotNameWhatAutoChose(t *testing.T) {
	for _, c := range []struct {
		name, text string
		chunk      bool
	}{
		{"an answer that breaks off", `data: {"id":"c","choices":[{"index":0,"delta":{"content":"he"}}]}` + "\n\ndata: {\n\n", false},
		{"a filter", `data: {"id":"c","model":"served","choices":[{"index":0,"delta":{},"finish_reason":"content_filter"}]}` + "\n\n", true},
	} {
		for selected, shown := range map[string]string{"served": "served", "an-alias": "served", "auto": "auto"} {
			failure := failing(t, "openai", selected, http.StatusOK, c.text)
			broken := failure.Detail
			if c.chunk == (failure.Name == "StreamChunkError") {
				t.Errorf("%s is a %s", c.name, failure.Name)
			} else if !c.chunk {
				// Something was shown, so the router reports what broke off behind it.
				broken = js.AsObject(js.AsObject(broken.Get("error")).Get("cause"))
			}
			body := js.AsObject(broken.Get("body"))
			if body.Get("model") != shown || body.Has("chunk") != (c.chunk && selected != "auto") {
				t.Errorf("%s of %q: %s", c.name, selected, js.Stringify(failure.Detail))
			}
		}
	}
	for _, c := range []struct {
		name, api, text string
		status          int
	}{
		{"an error in the stream", "anthropic", "event: error\ndata: {\"type\":\"error\",\"error\":{\"type\":\"overloaded_error\",\"message\":\"upstream-id is busy\"}}\n\n", http.StatusOK},
		{"a refused request", "openai", `{"error":{"message":"The model upstream-id does not exist"}}`, http.StatusNotFound},
	} {
		for selected, shown := range map[string]string{"served": "upstream-id", "an-alias": "upstream-id", "auto": "auto"} {
			failure := failing(t, c.api, selected, c.status, c.text)
			if said := failure.Message + string(js.Stringify(failure.Detail)); !strings.Contains(said, shown) {
				t.Errorf("%s of %q: %s", c.name, selected, said)
			}
		}
	}
}

// frame is a message of an AWS event stream.
func frame(body string, headers ...string) string {
	var named []byte
	for i := 0; i < len(headers); i += 2 {
		named = append(append(named, byte(len(headers[i]))), headers[i]...)
		named = append(binary.BigEndian.AppendUint16(append(named, 7), uint16(len(headers[i+1]))), headers[i+1]...)
	}
	out := binary.BigEndian.AppendUint32(nil, uint32(16+len(named)+len(body)))
	out = binary.BigEndian.AppendUint32(out, uint32(len(named)))
	out = binary.BigEndian.AppendUint32(out, crc32.ChecksumIEEE(out))
	out = append(append(out, named...), body...)
	return string(binary.BigEndian.AppendUint32(out, crc32.ChecksumIEEE(out)))
}

// judged is what the engine makes of an error: its kind, and when it asks again.
// It reads an error from before the answer began, and one from after.
func judged(f *modelruntime.Failure) (out []any) {
	thrown := agentruntime.Exception{Fields: f.Detail.With("message", f.Message, "name", f.Name)}
	for _, value := range []any{f.Detail, thrown} {
		class := agentruntime.ClassifyModelError(value)
		out = append(out, class.Code, class.Retry)
		for _, provider := range []string{"lobehub", "openai"} {
			delay, again := agentruntime.ModelRetryDelay(provider, value, 1)
			out = append(out, delay, again)
		}
		stored := agentruntime.StoredError(value, "lobehub")
		for _, field := range []string{"type", "category", "attribution", "severity", "httpStatus", "retryable"} {
			out = append(out, stored.Get(field))
		}
	}
	return out
}

// The gateway can list other names of the model. Errors then use the selected one,
// and everything else about them stays.
func TestAnErrorOnlyNamesTheSelectedModel(t *testing.T) {
	const upstream = "anthropic.claude-upstream"
	for _, c := range []struct{ name, api, kind, text, chunk string }{
		{"a filter", "openai", "ProviderContentPolicyViolation", `data: {"id":"c","model":"selected","provider":"` + upstream + `","choices":[{"index":0,"delta":{},"finish_reason":"content_filter"}]}` + "\n\n", "chunk"},
		{"a broken chunk", "openai", "StreamChunkError", `data: {"id":"c","model":"selected","provider":"` + upstream + `","choices":[{"index":0,"delta":{"tool_calls":[{"function":null,"id":"t","index":0}]}}]}` + "\n\n", "chunk"},
		{"an exception", "bedrock", "ProviderBizError", frame(`{"message":"The model `+upstream+` is overloaded"}`,
			":message-type", "exception", ":exception-type", "modelStreamErrorException", ":content-type", "application/json"), ""},
	} {
		var before *modelruntime.Failure
		for _, header := range []string{"", `["` + upstream + `"]`} {
			u, _ := gated(t, func(out http.ResponseWriter, _ *http.Request) {
				out.Header().Set("Content-Type", map[string]string{"openai": "text/event-stream", "bedrock": "application/vnd.amazon.eventstream"}[c.api])
				if header != "" {
					out.Header().Set("Agent-Runtime-Model-Names", header)
				}
				_, _ = io.WriteString(out, c.text)
			})
			route := paid(c.api, "selected", "v")
			route.OptionsJson = `{"region":"us-east-1","modelIdMapping":{"selected":"` + upstream + `"}}`
			request := ask(route)
			request.Model = "selected"
			_, err := u.Call(t.Context(), request, none)
			failure := failureOf(t, err)
			said := failure.Message + string(js.Stringify(failure.Detail))
			if failure.Type != c.kind || strings.Contains(said, upstream) != (header == "") || strings.Contains(said, `"chunk"`) != (header == "" && c.chunk != "") {
				t.Errorf("%s, with the names %q: %s %s", c.name, header, failure.Type, said)
			}
			if header == "" {
				before = failure
				continue
			}
			if c.kind != "StreamChunkError" && !strings.Contains(said, "selected") {
				t.Errorf("%s does not name what was selected: %s", c.name, said)
			}
			if failure.Status != before.Status || failure.Name != before.Name || !reflect.DeepEqual(judged(failure), judged(before)) {
				t.Errorf("%s is judged differently: %v, not %v", c.name, judged(failure), judged(before))
			}
		}
	}
}

// The list may be empty. The error then has no raw chunk either.
func TestAnErrorHasNoChunkWhenNamesAreListed(t *testing.T) {
	for header, has := range map[string]bool{"": true, "not a list": true, "[]": false} {
		u, _ := gated(t, func(out http.ResponseWriter, _ *http.Request) {
			out.Header().Set("Content-Type", "text/event-stream")
			if header != "" {
				out.Header().Set("Agent-Runtime-Model-Names", header)
			}
			_, _ = io.WriteString(out, `data: {"id":"c","choices":[{"index":0,"delta":{},"finish_reason":"content_filter"}]}`+"\n\n")
		})
		request := ask(paid("openai", "selected", "v"))
		request.Model = "selected"
		_, err := u.Call(t.Context(), request, none)
		if detail := string(js.Stringify(failureOf(t, err).Detail)); strings.Contains(detail, `"chunk"`) != has {
			t.Errorf("with the names %q: %s", header, detail)
		}
	}
}

// One name can be a part of another, or of the selected one.
func TestAnErrorIsRenamedOnce(t *testing.T) {
	names := []string{"small", "vendor/small", "vendor/small-1"}
	for said, want := range map[string]string{
		"vendor/small is busy":                  "team/small is busy",
		"small is busy":                         "team/small is busy",
		"team/small is busy":                    "team/small is busy",
		"vendor/small-1, small and team/small.": "team/small, team/small and team/small.",
	} {
		err := renamed(&modelruntime.Failure{Message: said, Detail: js.Obj("message", said)}, "team/small", names)
		if failure := failureOf(t, err); failure.Message != want || failure.Detail.Get("message") != want {
			t.Errorf("%q became %q", said, failure.Message)
		}
	}
}
