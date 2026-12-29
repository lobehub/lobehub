package modelruntime

import (
	"bytes"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// Port of providers/huggingface and the parts of @huggingface/inference it uses.

const huggingFaceRouter = "https://router.huggingface.co"

func (c *conversion) huggingFaceRequest(payload *js.Object, base string) (*Request, error) {
	model := js.AsString(payload.Get("model"))
	history, _ := js.AsArray(payload.Get("messages"))
	messages := mapObjects(history, func(message *js.Object) *js.Object {
		content := js.Undefined
		if text, ok := message.Get("content").(string); ok {
			content = text
		} else if parts, ok := js.AsArray(message.Get("content")); ok {
			content = mapObjects(parts, func(part *js.Object) *js.Object {
				if image := js.AsObject(part.Get("image_url")); part.Get("type") == "image_url" {
					return js.Obj("image_url", js.Obj("detail", image.Get("detail"), "url", image.Get("url")), "type", "image_url")
				}
				if part.Get("type") == "text" {
					return js.Obj("text", part.Get("text"), "type", "text")
				}
				return textBlock("")
			})
		}
		calls := js.Undefined
		if list, ok := js.AsArray(message.Get("tool_calls")); ok {
			calls = mapObjects(list, func(call *js.Object) *js.Object {
				fn := js.AsObject(call.Get("function"))
				return js.Obj(
					"function", js.Obj("arguments", fn.Get("arguments"), "name", fn.Get("name")), "id", call.Get("id"), "type", "function",
				)
			})
		}
		return js.Obj("content", content, "name", message.Get("name"), "role", message.Get("role"),
			"tool_call_id", message.Get("tool_call_id"), "tool_calls", calls)
	})
	topP := js.Undefined
	if given := payload.Get("top_p"); js.Truthy(given) {
		// The service takes neither 0 nor 1.
		switch n := js.ToNumber(given); {
		case n >= 1:
			given = 0.99
		case n <= 0:
			given = 0.01
		}
		topP = given
	}
	body := js.Obj("max_tokens", payload.Get("max_tokens"), "messages", messages, "stream", true,
		"temperature", payload.Get("temperature"), "top_p", topP)

	target := huggingFaceRouter + "/v1/chat/completions"
	if base != "" {
		body.Set("model", model)
		target = strings.TrimRight(joinURL(base, model), "/")
		if strings.HasSuffix(target, "/v1") {
			target += "/chat/completions"
		} else if !strings.HasSuffix(target, "/chat/completions") {
			target += "/v1/chat/completions"
		}
	} else if !strings.HasPrefix(c.key, "hf_") {
		return nil, &RefusedError{Type: "ProviderBizError", Message: "Cannot select auto-router when using non-Hugging Face API key."}
	} else {
		body = js.Obj("model", model).Assign(body)
	}
	var headers headerSet
	headers.set("authorization", "Bearer "+c.key)
	headers.set("content-type", "application/json")
	r := &reading{
		provider: c.Route.Provider, model: js.AsString(c.Payload.Get("model")), streaming: js.Truthy(payload.Get("stream")),
		pricing: c.catalog().Pricing(c.Route.Provider, js.AsString(c.Payload.Get("model"))), includeUsage: js.Truthy(payload.Get("stream")),
		classifyStream: huggingFaceError, open: (*modelStream).openHuggingFace, unreachable: unreachableFetch,
	}
	if payload.Get("stream") == false {
		r.open = (*modelStream).ignoreHuggingFace
	}
	r.refuse = r.huggingFaceFailure
	if c.Route.ChannelID == "" {
		// Without an address the TypeScript code identifies the channel by the key alone.
		c.Route.ChannelID = fingerprint("channel", js.Or(base, nil), c.key)
	}
	r.thoughtScope = c.signatureScope("thought_signature", model, "chat_completions")
	return &Request{
		Client: HuggingFaceClient, Method: "POST", URL: target, Headers: headers, Body: js.Stringify(c.Route.Rewrites.apply(target, body)), reading: r,
	}, nil
}

// huggingFaceFail reports e without the model, which this client does not pass on.
func (s *modelStream) huggingFaceFail(e *ModelError) {
	if !s.aborted(e) {
		s.send(firstChunkError(s.huggingFaceData(e)))
	}
}

func (r *reading) huggingFaceData(e *ModelError) *js.Object {
	data := (&modelStream{reading: &reading{}}).streamFailure(e, r.classifyStream)
	return data.Set("provider", r.provider)
}

func huggingFaceError(data *js.Object) string {
	message := js.AsString(data.Get("message"))
	switch {
	case strings.Contains(message, "Model requires a Pro subscription"):
		return "PermissionDenied"
	case strings.Contains(message, "the token seems invalid"):
		return "InvalidProviderAPIKey"
	}
	return ""
}

// huggingFaceFailure is for a request without a response, which the TypeScript
// runtime reports as an error in the stream.
func (r *reading) huggingFaceFailure(e *ModelError) *Failure {
	data := r.huggingFaceData(e)
	return &Failure{Type: js.AsString(data.Get("errorType")), Name: e.Name, Message: e.Message, Detail: data}
}

func huggingFaceThrow(message string) {
	throw("ProviderApiError", "Failed to perform inference: "+message)
}

func (s *modelStream) openHuggingFace(accept func()) {
	// The client only connects once its answer is read, so nothing refuses the call.
	accept()
	observe, reader := observeChatChunk(), openAIChat(s.classifyStream)
	// What the runtime trips over in a chunk ends the call, unlike an error of the client.
	if thrown := s.huggingFaceEvents(func(chunk any) { observe(chunk); reader.chunk(s, chunk) }); thrown != nil {
		s.huggingFaceFail(thrown)
	}
}

// ignoreHuggingFace is for a call that asks for a whole answer. The client
// streams all the same, and the runtime finds nothing in what it takes for one.
func (s *modelStream) ignoreHuggingFace(accept func()) {
	accept()
	for _, chunk := range chatChunks(js.Obj()) {
		openAIChat(nil).chunk(s, chunk)
	}
}

func (s *modelStream) huggingFaceEvents(handle func(any)) *ModelError {
	var crash *ModelError
	failure := try(func() {
		s.readHuggingFace(func(chunk any) {
			if crash = try(func() { handle(chunk) }); crash != nil {
				panic(crash)
			}
		})
	})
	if crash != nil {
		panic(crash)
	}
	return failure
}

// readHuggingFace is innerStreamingRequest.
func (s *modelStream) readHuggingFace(handle func(any)) {
	media := s.body.header.Get("content-type")
	if s.body.status < 200 || s.body.status > 299 {
		if strings.HasPrefix(media, "application/json") {
			output := s.document()
			reported := get(output, "error")
			if text, ok := reported.(string); ok {
				huggingFaceThrow(text)
			}
			if js.Truthy(reported) && has(reported, "message") {
				if text, ok := get(reported, "message").(string); ok {
					huggingFaceThrow(text)
				}
			}
			if text, ok := get(output, "message").(string); ok {
				huggingFaceThrow(text)
			}
		}
		huggingFaceThrow("an HTTP error occurred when requesting the provider.")
	}
	if !strings.HasPrefix(media, "text/event-stream") {
		if media == "" {
			media = "null"
		}
		huggingFaceThrow("server does not support event stream content type, it returned " + media)
	}
	var (
		pending []byte
		skip    bool
		data    string
	)
	s.body.source.events = true
	for s.stop == nil {
		chunk, lost := s.body.source.next()
		if lost != nil {
			panic(lost)
		}
		if chunk == nil {
			return
		}
		var events []string
		if skip {
			chunk, skip = bytes.TrimPrefix(chunk, []byte("\n")), false
		}
		pending = append(pending, chunk...)
		for {
			end := bytes.IndexAny(pending, "\r\n")
			if end < 0 {
				break
			}
			line, rest := pending[:end], pending[end+1:]
			if pending[end] == '\r' {
				if len(rest) == 0 {
					skip = true
				}
				rest = bytes.TrimPrefix(rest, []byte("\n"))
			}
			if len(line) == 0 {
				events, data = append(events, data), ""
			} else if field, value, ok := bytes.Cut(line, []byte(":")); ok && string(field) == "data" {
				text := decodeText(bytes.TrimPrefix(value, []byte(" ")))
				if data != "" {
					text = data + "\n" + text
				}
				data = text
			}
			pending = rest
		}
		for _, event := range events {
			if event == "" {
				continue
			}
			if event == "[DONE]" {
				return
			}
			value, err := js.Parse(event)
			if err != nil {
				throw("SyntaxError", err.Error())
			}
			if record := js.AsObject(value); record.Has("error") {
				reported := record.Get("error")
				said, ok := reported.(string)
				if !ok {
					if said, ok = js.AsObject(reported).Get("message").(string); !ok {
						said = string(js.Stringify(reported))
					}
				}
				huggingFaceThrow("an occurred while streaming the response: " + said)
			}
			s.body.source.event()
			handle(value)
		}
	}
}
