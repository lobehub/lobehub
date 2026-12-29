package modelruntime

import (
	"bytes"
	"regexp"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// Port of the response side of providers/azureai. It checks no status: an
// error document reads as an empty answer.

func (s *modelStream) openAzureAI(accept func()) {
	s.measured = false
	if !s.streaming {
		chunks := chatChunks(s.azureDocument())
		accept()
		s.enableStreaming = false
		for _, chunk := range chunks {
			s.azureChunk(chunk)
		}
		return
	}
	accept()
	s.body.source.events = true
	var lines []byte
	for s.stop == nil {
		chunk, lost := s.body.source.next()
		lines = append(lines, chunk...)
		if chunk == nil {
			lines = append(lines, '\n')
		}
		for {
			end := bytes.IndexByte(lines, '\n')
			if end < 0 {
				break
			}
			line := decodeText(lines[:end])
			lines = lines[end+1:]
			data, ok := strings.CutPrefix(line, "data: ")
			if !ok || data == "[DONE]" {
				continue
			}
			if value, err := js.Parse(data); err == nil {
				s.body.source.event()
				s.azureChunk(value)
			}
		}
		if lost != nil && s.stop == nil {
			panic(&ModelError{Name: "Error", Message: "aborted", code: "ECONNRESET"})
		}
		if chunk == nil {
			return
		}
	}
}

func (s *modelStream) azureChunk(chunk any) {
	get(chunk, "toString")
	s.recordCost(chunk)
	s.send(s.chatChunk(chunk)...)
}

// azureDocument is the Azure SDK's getResponseBody.
func (s *modelStream) azureDocument() any {
	text, lost := s.body.text()
	if lost != nil {
		panic(&ModelError{Name: "RestError", code: "PARSE_ERROR"})
	}
	media, _, _ := strings.Cut(s.body.header.Get("content-type"), ";")
	if media == "text/plain" {
		return text
	}
	if text == "" {
		return js.Undefined
	}
	value, err := js.Parse(text)
	switch {
	case err == nil:
		return value
	case media == "application/json":
		panic(&ModelError{
			Name: "RestError", Message: `Error "SyntaxError: ` + err.Error() + `" occurred while parsing the response body - ` + text + ".",
			code: "PARSE_ERROR", status: s.body.status,
		})
	}
	return text
}

func unreachableAzure(err error) *ModelError {
	return &ModelError{Name: "RestError", Message: err.Error(), code: "ECONNREFUSED"}
}

var azureAIHost = regexp.MustCompile(`^(https://)([^.]+)(\.cognitiveservices\.azure\.com/.*)$`)

func maskAzureHost(address string) string {
	return azureAIHost.ReplaceAllString(address, "${1}***${3}")
}

func (r *reading) azureAIFailure(e *ModelError) *Failure {
	kind, body := "AgentRuntimeError", e.plain()
	if js.Truthy(e.code) {
		kind = "ProviderBizError"
		body = js.Obj("code", e.code, "name", e.Name)
		if e.status != 0 {
			body.Set("statusCode", float64(e.status))
		}
	}
	return &Failure{
		Type: kind, Name: e.Name, Message: e.Message,
		Detail: js.Obj("endpoint", r.endpoint, "error", sanitized(body), "errorType", kind, "provider", "azure"),
	}
}
