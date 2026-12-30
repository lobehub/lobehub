package modelruntime

import (
	"bytes"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// Port of core/streams/ollama.ts and the NDJSON reader of the ollama package.

func (s *modelStream) openOllama(accept func()) {
	if s.body.status < 200 || s.body.status > 299 {
		panic(s.ollamaRefusal())
	}
	s.measured = false
	s.id = "chat_" + s.options.newID()
	accept()
	s.body.source.events = true
	var (
		pending []byte
		started bool
		ended   bool
	)
	read := func(line []byte) {
		if !started {
			line, started = bytes.TrimPrefix(line, []byte("\xEF\xBB\xBF")), true
		}
		// Lines that are not JSON are skipped.
		if message, err := js.Parse(js.DecodeUTF8(line)); err == nil && !ended && s.stop == nil {
			s.body.source.event()
			ended = s.ollamaMessage(message)
		}
	}
	for !ended && s.stop == nil {
		chunk, lost := s.body.source.next()
		if lost != nil {
			ollamaCrash()
		}
		if chunk == nil {
			for _, line := range bytes.Split(pending, []byte("\n")) {
				read(line)
			}
			if !ended && s.stop == nil {
				ollamaCrash() // the answer has to say that it is done
			}
			return
		}
		pending = append(pending, chunk...)
		for {
			end := bytes.IndexByte(pending, '\n')
			if end < 0 {
				break
			}
			read(pending[:end])
			pending = pending[end+1:]
		}
	}
}

// ollamaCrash is an error while the answer is read. This stream has no stage
// for one, so it ends with the error LobeHub trips over.
func ollamaCrash() {
	throw("TypeError", "Cannot read properties of undefined (reading 'thinking')")
}

// ollamaMessage reports whether it was the last one.
func (s *modelStream) ollamaMessage(chunk any) bool {
	failed := false
	if thrown := try(func() { failed = has(chunk, "error") }); thrown != nil || failed {
		ollamaCrash()
	}
	last := js.Truthy(get(chunk, "done")) || get(chunk, "status") == "success"
	event := func(kind string, data any) { s.send(Event{Type: kind, ID: s.id, Data: data}) }
	message := get(chunk, "message")
	if thinking := get(message, "thinking"); js.Truthy(thinking) {
		event("reasoning", thinking)
		return last
	}
	if calls := get(message, "tool_calls"); js.Truthy(calls) && longer(calls, 0) {
		deltas := []any{}
		for i, call := range items(calls, "chunk.message.tool_calls", "map") {
			fn := get(call, "function")
			arguments, name := any("{}"), maybe(fn, "name")
			if text := js.Stringify(maybe(fn, "arguments")); text != nil {
				arguments = string(text)
			}
			id := s.toolID(name, float64(i))
			if js.IsUndefined(name) {
				name = nil
			}
			deltas = append(deltas, js.Obj(
				"function", js.Obj("arguments", arguments, "name", name), "id", id, "index", float64(i), "type", "function",
			))
		}
		event("tool_calls", deltas)
		return last
	}
	content := get(message, "content")
	if js.Truthy(get(chunk, "done")) && !js.Truthy(content) {
		event("stop", "finished")
		return last
	}
	text, ok := content.(string)
	if !ok {
		get(content, "includes")
		throw("TypeError", "chunk.message.content.includes is not a function")
	}
	if strings.Contains(text, "<think>") {
		s.thinkingInContent = true
	} else if strings.Contains(text, "</think>") {
		s.thinkingInContent = false
	}
	kind := "text"
	if s.thinkingInContent {
		kind = "reasoning"
	}
	event(kind, strings.NewReplacer("<think>", "", "</think>", "").Replace(text))
	return last
}

// ollamaRefusal is checkOk.
func (s *modelStream) ollamaRefusal() *ModelError {
	reason := "Error " + js.ToString(float64(s.body.status)) + ": " + s.body.statusText
	text, lost := s.body.text()
	said := any(reason)
	if strings.Contains(s.body.header.Get("content-type"), "application/json") {
		if value, err := js.Parse(text); lost == nil && err == nil {
			said = js.Or(maybe(value, "error"), reason)
		}
	} else if lost == nil && text != "" {
		said = text
	}
	return &ModelError{Name: "ResponseError", Message: js.ToString(said), body: said, status: s.body.status}
}
