package agentruntime

import (
	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

// FailureValue is a failed call as the rules read it: what the runtime threw,
// or the error of a stream that had begun.
func FailureValue(f *modelruntime.Failure, begun bool) any {
	if f.Thrown || !begun && f.Type != "" {
		return f.Detail
	}
	fields := f.Detail.Clone()
	for key, value := range map[string]string{"message": f.Message, "name": f.Name} {
		if !fields.Has(key) {
			fields.Set(key, value)
		}
	}
	if f.Cause != nil {
		fields.Set("cause", f.Cause)
	}
	return Exception{Fields: fields}
}

const streamChunkError = "StreamChunkError"

// RoutedFailure is what RouterRuntime makes of an answer that broke off. The
// platform's own provider sends every call through it. Seen says that some of
// the answer was shown.
func RoutedFailure(f *modelruntime.Failure, seen bool) *modelruntime.Failure {
	raw, message := f.Event, f.Message
	if raw == nil {
		if f.Type != "" || !seen {
			// An answer that ended, but is none, or an error that passes as it is.
			return f
		}
		raw = f.Detail
	} else if message = messageIn(raw, 0); message == "" {
		message = js.String(raw)
	}
	if !seen {
		detail := js.AsObject(raw)
		if detail == nil {
			detail = js.Obj("message", message)
		}
		return &modelruntime.Failure{Type: f.Type, Name: f.Name, Message: message, Detail: detail, Thrown: true}
	}
	kind := specificType(raw, message)
	return &modelruntime.Failure{Type: kind, Name: streamChunkError, Message: message, Thrown: true, Detail: js.Obj(
		"message", message, "name", streamChunkError,
		"error", js.Obj("cause", raw, "message", message, "name", streamChunkError),
		"errorType", kind, "provider", ownProvider,
	)}
}

// specificType mirrors classifiedStreamErrorType in RouterRuntime/chatAttempt.ts:
// the type an error has, if that says what went wrong.
func specificType(raw any, message string) string {
	kind, ok := get(raw, "errorType").(string)
	if !ok {
		kind = js.AsString(get(raw, "type"))
	}
	if kind != "" && kind != streamChunkError {
		if name, spec := loadErrorCodes().spec(kind); spec != nil && spec.Get("isFallback") != true {
			return name
		}
	}
	if matched := modelruntime.ClassifyMidStreamError(raw, message, ownProvider); matched != "" {
		if name, spec := loadErrorCodes().spec(matched); spec != nil && spec.Get("isFallback") != true {
			return name
		}
	}
	return streamChunkError
}
