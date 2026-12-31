package modelclient

import (
	"fmt"
	"io"
	"net/http"
	"slices"
	"strings"
	"testing"

	"github.com/lobehub/lobehub/go/pkg/js"
)

func geminiPart(text, more string) string {
	return fmt.Sprintf(`data: {"candidates":[{"content":{"parts":[{"text":%q}],"role":"model"},"index":0%s}],"responseId":"r","usageMetadata":{"promptTokenCount":10,"candidatesTokenCount":2,"totalTokenCount":12}}`, text, more) + "\n\n"
}

// Gemini gives a long output in parts. With a key of the user every part is asked
// for here, with the same body and the token of the part before.
func TestALongAnswerIsAskedForToItsEnd(t *testing.T) {
	parts := []string{
		geminiPart("one ", `,"finishReason":"CONTINUATION","continuationToken":"T1"`),
		geminiPart("two ", `,"finishReason":"CONTINUATION","continuationToken":"T2"`),
		geminiPart("three", `,"finishReason":"STOP"`),
	}
	u, w, _ := lonely(t, nil, nil)
	w.answers = func(out http.ResponseWriter, _ *http.Request) {
		out.Header().Set("Content-Type", "text/event-stream")
		_, _ = io.WriteString(out, parts[0])
		parts = parts[1:]
	}
	request := ask(u.route("google", "", js.Obj("apiKey", "k")))
	request.Payload.Set("max_tokens", 200_000.0)
	told := 0
	request.Sent = func([]byte) { told++ }
	completion, err := u.Call(t.Context(), request, none)
	if err != nil || completion.Content != "one two three" {
		t.Fatal(completion, err)
	}
	if len(w.said) != 3 || told != 1 {
		t.Fatalf("sent %d requests and told of %d", len(w.said), told)
	}
	first := w.said[0]
	for i, token := range []string{"T1", "T2"} {
		next := w.said[i+1]
		if want := strings.Replace(first.body, `"generationConfig":`, `"continuationToken":"`+token+`","generationConfig":`, 1); next.body != want || next.path != first.path {
			t.Errorf("%s\n%s\nnot\n%s", next.path, next.body, want)
		}
		if !slices.Equal(next.header.Values("X-Goog-Api-Key"), first.header.Values("X-Goog-Api-Key")) {
			t.Error("the next part was asked for with another key")
		}
	}
}

// The gateway asks for the parts and passes them on as one answer.
func TestALongAnswerThroughTheGateway(t *testing.T) {
	const next = ":\nevent: agent-runtime.continued\n\n"
	u, w := gated(t, func(out http.ResponseWriter, _ *http.Request) {
		_, _ = io.WriteString(out, geminiPart("one ", `,"continuationToken":"T1"`)+`data: {"candidates":[{"con`+next+geminiPart("two", `,"finishReason":"STOP"`))
	})
	completion, err := u.Call(t.Context(), ask(paid("google", "gemini-2.5-flash", "v")), none)
	if err != nil || completion.Content != "one two" || len(w.said) != 1 {
		t.Fatal(completion, err, len(w.said))
	}
	if total := js.AsObject(completion.Usage).Get("totalTokens"); total != 24.0 {
		t.Errorf("%v tokens", total)
	}
}
