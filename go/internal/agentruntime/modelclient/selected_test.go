package modelclient

import (
	"io"
	"net/http"
	"strings"
	"testing"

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
			body := js.AsObject(failure.Detail.Get("body"))
			if body == nil {
				body = failure.Detail
			}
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
