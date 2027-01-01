package modelclient

import (
	"errors"
	"fmt"
	"io"
	"net/http"
	"reflect"
	"strings"
	"testing"

	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

const (
	drawing  = `"candidates":[{"content":{"role":"model","parts":[{"inlineData":{"data":"cGlj","mimeType":"image/png"}}]}%s}]`
	finished = `,"finishReason":"STOP"`
	billing  = `,"usageMetadata":{"promptTokenCount":1,"candidatesTokenCount":1,"totalTokenCount":2}`
)

func spoken(text, more string) string {
	return fmt.Sprintf(`"candidates":[{"content":{"role":"model","parts":[{"text":%q}]}%s}]`, text, more)
}

// geminiAnswer reads an answer whose chunks all report a version, unless that is
// empty. It returns what happened, without the measurements.
func geminiAnswer(t *testing.T, asked, sent, version string, chunks ...string) (events []string, reply *modelruntime.Completion, err error) {
	t.Helper()
	u, w := gated(t, func(out http.ResponseWriter, _ *http.Request) {
		out.Header().Set("Content-Type", "text/event-stream")
		for _, chunk := range chunks {
			if version != "" {
				chunk += `,"modelVersion":"` + version + `"`
			}
			_, _ = io.WriteString(out, "data: {"+chunk+"}\n\n")
		}
	})
	route := paid("google", asked, "v")
	route.OptionsJson = string(js.Stringify(js.Obj("modelIdMapping", js.Obj(asked, sent))))
	reply, err = u.Call(t.Context(), ask(route), func(event modelruntime.Event) error {
		if event.Type != "speed" {
			events = append(events, event.Type)
		}
		if text := fmt.Sprint(event.Data); asked != sent && strings.Contains(text, sent) {
			t.Errorf("an event names the model that was asked: %s", text)
		}
		return nil
	})
	if !strings.Contains(w.said[0].header.Get("Agent-Runtime-Upstream-Url"), "/"+sent+":") {
		t.Fatalf("%s was not asked", sent)
	}
	shown := fmt.Sprintf("%+v", *reply)
	if err != nil {
		shown += err.Error()
	}
	var failure *modelruntime.Failure
	if errors.As(err, &failure) {
		shown += string(js.Stringify(failure.Detail))
	}
	if asked != sent && strings.Contains(shown, sent) {
		t.Errorf("the reply names the model that was asked: %s", shown)
	}
	return events, reply, err
}

// The model gateway may put the name of what was selected in place of the version
// that Google reports. The answer is then read by the model that was asked.
func TestGeminiAnswerWithAReplacedModelName(t *testing.T) {
	for _, c := range []struct{ name, asked, sent, version string }{
		{"not replaced", "gemini-3-pro-image", "gemini-3-pro-image", "gemini-3-pro-image"},
		{"Auto", "gemini-3-pro-image", "gemini-3-pro-image", "auto"},
		{"Auto, with another name upstream", "drawer", "gemini-3-pro-image", "auto"},
		{"the name of the route", "codename-v1", "gemini-3-pro-image", "codename-v1"},
	} {
		t.Run(c.name, func(t *testing.T) {
			for _, answer := range []struct {
				name    string
				chunks  []string
				events  []string
				content string
				parts   int
				fails   bool
			}{
				{
					"a picture between texts", []string{spoken("before", ""), fmt.Sprintf(drawing, ""), spoken("after", finished) + billing},
					[]string{"content_part", "content_part", "content_part", "stop", "usage"}, "beforeafter", 3, false,
				},
				{
					"the usage follows the end", []string{spoken("Hello ", ""), spoken("world", finished), `"candidates":[{"finishReason":"STOP"}]` + billing},
					[]string{"content_part", "content_part", "stop", "usage"}, "Hello world", 1, false,
				},
				{
					// The previous engine took this for an answer that broke off.
					"no usage at all", []string{spoken("Hello ", ""), spoken("world", finished)},
					[]string{"content_part", "content_part", "error"}, "Hello world", 1, true,
				},
				{
					"a text", []string{spoken("Hello ", ""), spoken("world", finished) + billing},
					[]string{"content_part", "content_part", "stop", "usage"}, "Hello world", 1, false,
				},
			} {
				events, reply, err := geminiAnswer(t, c.asked, c.sent, c.version, answer.chunks...)
				if !reflect.DeepEqual(events, answer.events) {
					t.Errorf("%s became %v", answer.name, events)
				}
				if reply.Content != answer.content || len(reply.ContentParts) != answer.parts || (err != nil) != answer.fails {
					t.Errorf("%s: %q with %d parts, %v", answer.name, reply.Content, len(reply.ContentParts), err)
				}
			}
		})
	}
}

// Everything else is read as the previous engine did, which only knew the version
// in the answer.
func TestGeminiAnswerWithItsOwnModelName(t *testing.T) {
	for _, c := range []struct{ name, asked, sent, version, text, picture string }{
		{"no version", "gemini-3-pro", "gemini-3-pro", "", "text", "base64_image"},
		{"an older version", "gemini-2.0-flash", "gemini-2.0-flash", "gemini-2.0-flash-001", "text", "base64_image"},
		{"an older version of Auto", "gemini-2.0-flash", "gemini-2.0-flash", "auto", "text", "base64_image"},
		{"another name", "gemini-3-pro", "gemini-3-pro", "somebody-else", "text", "base64_image"},
		{"its own name, sent under another", "gemini-3-pro", "upstream-name", "gemini-3-pro", "content_part", "content_part"},
	} {
		t.Run(c.name, func(t *testing.T) {
			events, _, err := geminiAnswer(t, c.asked, c.sent, c.version, spoken("Hello", ""), fmt.Sprintf(drawing, ""), spoken("", finished)+billing)
			if err != nil || events[0] != c.text || events[1] != c.picture {
				t.Errorf("a text and a picture became %v, %v", events, err)
			}
		})
	}
}
