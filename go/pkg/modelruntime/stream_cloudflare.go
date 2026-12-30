package modelruntime

import (
	"bytes"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// Port of core/streams/cloudflare.ts and the errors of providers/cloudflare.

func (s *modelStream) openCloudflare(accept func()) {
	if s.body.status == 400 {
		panic(s.cloudflareRefusal())
	}
	accept()
	s.measured = false
	s.body.source.serverSent()
	var pending []byte
	for s.stop == nil {
		chunk, lost := s.body.source.next()
		if lost != nil {
			panic(lost)
		}
		if chunk == nil {
			return
		}
		pending = append(pending, chunk...)
		for {
			end := bytes.Index(pending, []byte("\n\n"))
			if end < 0 {
				break
			}
			// More than one blank line in a row comes with comments.
			frame := strings.TrimLeft(decodeText(pending[:end]), "\n")
			pending = pending[end+2:]
			if frame == "" {
				continue
			}
			if strings.Contains(frame, "[DONE]") {
				// What came along with the mark is dropped.
				pending = nil
				break
			}
			s.cloudflareFrame(frame)
		}
		if js.Trim(string(pending)) == "" {
			pending = nil
		}
	}
}

func (s *modelStream) cloudflareFrame(frame string) {
	value, err := js.Parse(strings.TrimPrefix(frame, "data: "))
	if err != nil {
		throw("SyntaxError", err.Error())
	}
	if text := maybe(value, "response"); js.Truthy(text) {
		s.send(Event{Type: "text", Data: text})
	}
}

// cloudflareRefusal carries the answer to a request Cloudflare did not take.
func (s *modelStream) cloudflareRefusal() *ModelError {
	text, lost := s.body.text()
	if lost != nil {
		text = ""
	}
	body, err := js.Parse(text)
	if err != nil {
		body = text
	}
	message := foundMessage(body)
	if message == "" {
		message = text
	}
	if message == "" {
		message = "Cloudflare API returned 400 Bad Request"
	}
	thrown := &ModelError{Name: "Error", Message: message, body: body, status: 400}
	if _, list := js.AsArray(body); js.AsObject(body) == nil && !list {
		thrown.body = js.Obj("body", text, "status", 400.0)
	}
	return thrown
}

// foundMessage is extractProviderErrorMessage.
func foundMessage(value any) string {
	if js.Nullish(value) {
		return ""
	}
	if text, ok := value.(string); ok {
		return text
	}
	if _, list := js.AsArray(value); list {
		return ""
	}
	record := js.AsObject(value)
	if record == nil {
		return js.ToString(value)
	}
	if text, ok := record.Get("message").(string); ok && text != "" {
		return text
	}
	if inner := foundMessage(record.Get("error")); inner != "" {
		return inner
	}
	if status, ok := record.Get("status").(float64); ok {
		return "HTTP " + js.ToString(status)
	}
	return ""
}

func unreachableFetch(err error) *ModelError {
	return &ModelError{Name: "TypeError", Message: "fetch failed", Cause: &ModelError{Name: "Error", Message: err.Error()}, unsent: true}
}

func (r *reading) cloudflareFailure(e *ModelError) *Failure {
	endpoint, body := r.endpoint, e.body
	if e.unsent {
		endpoint, body = maskCloudflareAccount(r.address), e.object()
	}
	return &Failure{
		Type: "ProviderBizError", Name: e.Name, Message: e.Message,
		Detail: js.Obj("endpoint", endpoint, "error", body, "errorType", "ProviderBizError", "message", e.Message, "provider", "cloudflare"),
	}
}
