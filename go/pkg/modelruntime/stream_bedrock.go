package modelruntime

import (
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"fmt"
	"hash/crc32"
	"net/http"
	"slices"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// Port of the response side of providers/bedrock and core/streams/bedrock,
// with the event stream decoder of the AWS SDK.

// awsMessage is one frame of an AWS event stream.
type awsMessage struct {
	headers map[string]any
	body    []byte
}

// awsFrames cuts a response into frames. The SDK takes a lost connection for
// the end of the stream.
type awsFrames struct {
	source  *byteSource
	pending []byte
}

func (f *awsFrames) next() (*awsMessage, *ModelError) {
	for {
		if len(f.pending) >= 4 {
			size := binary.BigEndian.Uint32(f.pending)
			if uint64(len(f.pending)) >= uint64(max(size, 4)) {
				frame := f.pending[:max(size, 4)]
				f.pending = f.pending[len(frame):]
				return awsFrame(frame)
			}
		}
		chunk, lost := f.source.next()
		if lost != nil || chunk == nil {
			if len(f.pending) < 4 || binary.BigEndian.Uint32(f.pending) == 0 {
				return nil, nil
			}
			return nil, &ModelError{Name: "Error", Message: "Truncated event message received."}
		}
		f.pending = append(slices.Clip(f.pending), chunk...)
	}
}

func awsFrame(frame []byte) (message *awsMessage, thrown *ModelError) {
	fail := func(format string, args ...any) (*awsMessage, *ModelError) {
		return nil, &ModelError{Name: "Error", Message: fmt.Sprintf(format, args...)}
	}
	if len(frame) < 16 {
		return fail("Provided message too short to accommodate event stream message overhead")
	}
	end := len(frame) - 4
	if want, sum := binary.BigEndian.Uint32(frame[8:]), crc32.ChecksumIEEE(frame[:8]); want != sum {
		return fail("The prelude checksum specified in the message (%d) does not match the calculated CRC32 checksum (%d)", want, sum)
	}
	if want, sum := binary.BigEndian.Uint32(frame[end:]), crc32.ChecksumIEEE(frame[:end]); want != sum {
		return fail("The message checksum (%d) did not match the expected value of %d", sum, want)
	}
	size := binary.BigEndian.Uint32(frame[4:])
	split := 12 + uint64(size)
	if split > uint64(len(frame)) {
		return nil, &ModelError{Name: "RangeError", Message: "Invalid DataView length " + fmt.Sprint(size)}
	}
	if split > uint64(end) {
		return nil, &ModelError{Name: "RangeError", Message: fmt.Sprintf("Invalid typed array length: -%d", split-uint64(end))}
	}
	headers := map[string]any{}
	if thrown := try(func() { parseAWSHeaders(frame[12:split], headers) }); thrown != nil {
		return nil, thrown
	}
	return &awsMessage{headers: headers, body: bytes.Clone(frame[split:end])}, nil
}

// parseAWSHeaders is HeaderMarshaller.parse. Bedrock's own headers are all text;
// of any other type only the size matters.
func parseAWSHeaders(b []byte, out map[string]any) {
	take := func(n int) []byte {
		if n > len(b) {
			throw("Error", "@smithy/core/event-streams - header extends past the end of the header section")
		}
		head := b[:n]
		b = b[n:]
		return head
	}
	number := func(n int) []byte {
		if n > len(b) {
			throw("RangeError", "Offset is outside the bounds of the DataView")
		}
		return take(n)
	}
	for len(b) > 0 {
		name := decodeText(take(int(number(1)[0])))
		switch kind := number(1)[0]; kind {
		case 0, 1:
			out[name] = kind == 0
		case 2, 3, 4:
			out[name] = hex.EncodeToString(number(1 << (kind - 2)))
		case 5, 8:
			out[name] = hex.EncodeToString(take(8))
		case 6:
			out[name] = hex.EncodeToString(take(int(binary.BigEndian.Uint16(number(2)))))
		case 7:
			out[name] = decodeText(take(int(binary.BigEndian.Uint16(number(2)))))
		case 9:
			out[name] = hex.EncodeToString(take(16))
		default:
			throw("Error", "Unrecognized header type tag")
		}
	}
}

// awsStreamErrors are the errors Bedrock sends inside a stream, by the name of
// their event.
var awsStreamErrors = map[string]string{
	"internalServerException": "InternalServerException", "modelStreamErrorException": "ModelStreamErrorException",
	"modelTimeoutException": "ModelTimeoutException", "serviceUnavailableException": "ServiceUnavailableException",
	"throttlingException": "ThrottlingException", "validationException": "ValidationException",
}

// chunk is what an event holds; ok is false for one the SDK does not know.
func (m *awsMessage) chunk() (value any, ok bool, thrown *ModelError) {
	kind, typed := m.headers[":message-type"]
	if !typed {
		return nil, false, &ModelError{
			Name: "TypeError", Message: "Cannot destructure property 'value' of 'message.headers.:message-type' as it is undefined.",
		}
	}
	missing := func(names ...string) *ModelError {
		for _, name := range names {
			if _, ok := m.headers[name]; !ok {
				return &ModelError{Name: "TypeError", Message: "Cannot read properties of undefined (reading 'value')"}
			}
		}
		return nil
	}
	switch kind {
	case "error":
		if e := missing(":error-message", ":error-code"); e != nil {
			return nil, false, e
		}
		text, _ := m.headers[":error-message"].(string)
		if text == "" {
			text = "UnknownError"
		}
		name, _ := m.headers[":error-code"].(string)
		return nil, false, &ModelError{Name: name, Message: text}
	case "exception":
		if e := missing(":exception-type"); e != nil {
			return nil, false, e
		}
		kind, _ := m.headers[":exception-type"].(string)
		name, known := awsStreamErrors[kind]
		if !known {
			return nil, false, &ModelError{Name: kind, Message: decodeText(m.body)}
		}
		body := awsDocument(m.body)
		text := js.Coalesce(js.Coalesce(maybe(body, "message"), maybe(body, "Message")), "Unknown")
		return nil, false, &ModelError{Name: name, Message: js.ToString(text), modeled: true}
	case "event":
		if e := missing(":event-type"); e != nil {
			return nil, false, e
		}
		if m.headers[":event-type"] != "chunk" {
			return nil, false, nil
		}
		encoded := js.AsString(maybe(awsDocument(m.body), "bytes"))
		data, err := base64.StdEncoding.DecodeString(encoded)
		if err != nil {
			data = nil
		}
		text := decodeText(data)
		if value, err := js.Parse(text); err == nil {
			return value, true, nil
		}
		return text, true, nil
	}
	if e := missing(":event-type"); e != nil {
		return nil, false, e
	}
	return nil, false, &ModelError{Name: "Error", Message: "Unrecognizable event type: " + js.ToString(m.headers[":event-type"])}
}

// awsDocument parses a JSON body; what is broken fails like the SDK's parser.
func awsDocument(body []byte) any {
	if len(body) == 0 {
		return js.Obj()
	}
	value, err := js.Parse(decodeText(body))
	if err != nil {
		throw("SyntaxError", err.Error())
	}
	return value
}

// bedrockChunks passes on what the stream holds. An error before the first
// event refuses the call.
func (s *modelStream) bedrockChunks(accept func(), handle func(any), failed func(*ModelError)) {
	if s.body.status < 200 || s.body.status > 299 {
		panic(s.awsError())
	}
	frames := &awsFrames{source: s.body.source}
	accepted := false
	next := func() (value any, more bool, failure *ModelError) {
		thrown := try(func() {
			for {
				var message *awsMessage
				if message, failure = frames.next(); message == nil {
					return
				}
				var ok bool
				if value, ok, failure = message.chunk(); ok || failure != nil {
					more = ok
					return
				}
			}
		})
		if thrown != nil {
			failure = thrown
		}
		return value, more, failure
	}
	for s.stop == nil {
		value, more, failure := next()
		if failure != nil && !accepted {
			failure.status, failure.header = s.body.status, s.body.header
			failure.first = true
			panic(failure)
		}
		if !accepted {
			accepted = true
			accept()
		}
		switch {
		case failure != nil:
			failed(failure)
			return
		case !more:
			return
		}
		handle(value)
	}
}

// awsErrorChunk is the text LobeHub puts in the stream for an error. The reader
// of Claude does not recognize it, so it ends the stream as an unexpected value.
func awsErrorChunk(e *ModelError) string {
	data := js.Obj("message", e.Message, "name", e.Name)
	if at := e.parsePosition(); !js.IsUndefined(at) {
		data.Set("parsePosition", at)
	}
	return "%FIRST_CHUNK_ERROR%: " + string(js.Stringify(data))
}

func (s *modelStream) openBedrockClaude(accept func()) {
	s.needsEnd = true
	s.id = "chat_" + s.options.newID()
	s.bedrockChunks(accept, func(chunk any) { s.send(s.messagesEvents(chunk)...) }, func(failure *ModelError) {
		if !s.aborted(failure) {
			s.messagesEvents(awsErrorChunk(failure))
		}
	})
}

func (s *modelStream) openLlama(accept func()) {
	s.measured = false
	s.id = "chat_" + s.options.newID()
	s.bedrockChunks(accept, func(chunk any) {
		if js.Truthy(get(chunk, "stop_reason")) {
			s.send(Event{Type: "stop", ID: s.id, Data: "finished"})
			return
		}
		s.send(Event{Type: "text", ID: s.id, Data: get(chunk, "generation")})
	}, func(*ModelError) {
		// The error is taken for a chunk without text.
		s.send(Event{Type: "text", ID: s.id, Data: js.Undefined})
	})
}

// awsErrors are the errors the SDK knows by name.
var awsErrors = []string{
	"AccessDeniedException", "ConflictException", "InternalServerException", "ModelErrorException", "ModelNotReadyException",
	"ModelStreamErrorException", "ModelTimeoutException", "ResourceNotFoundException", "ServiceQuotaExceededException",
	"ServiceUnavailableException", "ThrottlingException", "ValidationException",
}

// awsError is what the SDK throws for a response that is not 2xx.
func (s *modelStream) awsError() (thrown *ModelError) {
	text, _ := s.body.text()
	fail := func(name, message string) *ModelError {
		return &ModelError{Name: name, Message: message, status: s.body.status, header: s.body.header}
	}
	if failure := try(func() {
		body := js.Obj()
		if text != "" {
			value, err := js.Parse(text)
			if err != nil {
				throw("SyntaxError", err.Error())
			}
			body.Assign(js.AsObject(value))
		}
		name := awsErrorCode(s.body.header, body)
		message := js.Coalesce(js.Coalesce(body.Get("message"), body.Get("Message")), "UnknownError")
		if !js.Truthy(message) {
			message = "UnknownError"
		}
		thrown = fail(name, js.ToString(message))
	}); failure != nil {
		failure.status, failure.header, failure.first = s.body.status, s.body.header, true
		return failure
	}
	return thrown
}

func awsErrorCode(header http.Header, body *js.Object) string {
	code := any(header.Get("x-amzn-errortype"))
	if code == "" {
		if code = body.Get("code"); js.Nullish(code) {
			code = body.Get("__type")
		}
	}
	if js.Nullish(code) {
		return "Unknown"
	}
	name := js.ToString(code)
	name, _, _ = strings.Cut(name, ",")
	name, _, _ = strings.Cut(name, ":")
	if _, after, ok := strings.Cut(name, "#"); ok {
		name = after
	}
	return name
}

func unreachableAWS(err error) *ModelError {
	return &ModelError{Name: "Error", Message: "The pending stream has been canceled (caused by: " + err.Error() + ")"}
}

func (r *reading) bedrockClaudeFailure(e *ModelError) *Failure {
	kind := "ProviderBizError"
	if classify(e.Message) == "ExceededContextWindow" {
		kind = "ExceededContextWindow"
	}
	failure := r.bedrockFailure(e)
	failure.Type = kind
	failure.Detail.Set("errorType", kind)
	js.AsObject(failure.Detail.Get("error")).Delete("region")
	return failure
}

func (r *reading) bedrockFailure(e *ModelError) *Failure {
	metadata := js.Obj()
	if e.status != 0 && !e.modeled {
		metadata.Set("httpStatusCode", float64(e.status))
		for _, field := range [][]string{
			{"requestId", "x-amzn-requestid", "x-amzn-request-id", "x-amz-request-id"}, {"extendedRequestId", "x-amz-id-2"}, {"cfId", "x-amz-cf-id"},
		} {
			for _, name := range field[1:] {
				if value := e.header.Get(name); value != "" {
					metadata.Set(field[0], value)
					break
				}
			}
		}
	}
	metadata.Set("attempts", 1.0).Set("totalRetryDelay", 0.0)
	message := e.Message
	if e.first && !e.modeled {
		message += "\n  Deserialization error: to see the raw response, inspect the hidden field {error}.$response on this object."
	}
	return &Failure{
		Type: "ProviderBizError", Name: e.Name, Message: message,
		Detail: js.Obj(
			"error", js.Obj("body", metadata, "message", message, "region", r.region, "type", e.Name),
			"errorType", "ProviderBizError", "provider", r.provider, "region", r.region,
		),
	}
}
