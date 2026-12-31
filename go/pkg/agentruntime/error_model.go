package agentruntime

import (
	_ "embed"
	"math"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// Exception is a JavaScript Error: its own fields with `name` and `message`, and
// `stack` if there is one. A name other than JavaScript's own counts as assigned,
// and is stored in its place among the fields.
// The rules read less from one than from a plain error object.
type Exception struct{ Fields *js.Object }

func fieldsOf(err any) any {
	if e, ok := err.(Exception); ok {
		return e.Fields
	}
	return err
}

// ModelFailure is what a failed model call means for the run.
type ModelFailure struct {
	Code    string
	Message string
	Retry   bool
}

//go:embed error_codes.json
var errorCodesJSON string

type errorCodes struct{ specs, aliases *js.Object }

// spec returns what LobeHub knows about an error type, or nil, and the current
// name of an old type.
func (c errorCodes) spec(kind string) (string, *js.Object) {
	kind = js.String(coalesce(c.aliases.Get(kind), kind))
	return kind, js.AsObject(c.specs.Get(kind))
}

var loadErrorCodes = sync.OnceValue(func() errorCodes {
	table, err := js.Parse(errorCodesJSON)
	if err != nil {
		panic(err)
	}
	return errorCodes{js.AsObject(get(table, "specs")), js.AsObject(get(table, "aliases"))}
})

var (
	// Types too general to say no: what else the error holds decides.
	openErrorTypes = []string{"AgentRuntimeError", "OllamaServiceUnavailable", "ProviderBizError", "StreamChunkError"}

	finalWords = []string{"403", "context window", "api key", "billing", "forbidden", "insufficient quota", "invalid request", "maximum context length", "model not found", "permission denied", "payload", "too many tokens", "unauthorized"}

	statusInText = regexp.MustCompile(`\b([45]\d{2})\b`)
)

func containsAny(s string, words []string) bool {
	return slices.ContainsFunc(words, func(word string) bool { return strings.Contains(s, word) })
}

// statusIn finds an HTTP error status in a message, or NaN.
func statusIn(message string) float64 {
	status, err := strconv.ParseFloat(statusInText.FindString(message), 64)
	if err != nil {
		return math.NaN()
	}
	return status
}

// errorCode writes a code in capitals, with `_` for spaces and dashes.
func errorCode(value any) string {
	var b strings.Builder
	gap := false
	for _, r := range js.Trim(js.AsString(value)) {
		if r != '-' && !js.IsSpace(r) {
			b.WriteRune(r)
		} else if !gap {
			b.WriteByte('_')
		}
		gap = r == '-' || js.IsSpace(r)
	}
	return strings.ToUpper(b.String())
}

func firstNumber(values ...any) float64 {
	for _, value := range values {
		if n, ok := value.(float64); ok {
			return n
		}
	}
	return math.NaN()
}

type errorSignal struct {
	code, kind, message string
	// status is an HTTP status, or NaN.
	status float64
}

// readModelError finds the parts of an error that matter. It reports false for an error
// whose message is not text.
func readModelError(err any) (signal errorSignal, ok bool) {
	var message, code, kind any
	signal.status = math.NaN()
	switch e := err.(type) {
	case string:
		message = e
	case Exception:
		f := e.Fields
		message = or(f.Get("message"), f.Get("name"))
		code, kind = f.Get("code"), or(f.Get("errorType"), f.Get("type"))
		signal.status = firstNumber(f.Get("status"), f.Get("statusCode"), code)
	case *js.Object:
		inner := js.AsObject(e.Get("error"))
		deepest := js.AsObject(inner.Get("error"))
		message = or(e.Get("message"), inner.Get("message"), deepest.Get("message"), "unknown error")
		code = or(e.Get("code"), inner.Get("code"), deepest.Get("code"))
		kind = or(e.Get("errorType"), e.Get("type"), inner.Get("errorType"), inner.Get("type"), deepest.Get("type"))
		signal.status = firstNumber(e.Get("status"), e.Get("statusCode"), inner.Get("status"), deepest.Get("status"), e.Get("code"), inner.Get("code"), deepest.Get("code"))
	default:
		return errorSignal{message: "unknown error", status: math.NaN()}, true
	}
	source, ok := message.(string)
	signal.message = js.ToLower(source)
	signal.code = errorCode(code)
	signal.kind = js.Trim(js.AsString(kind))
	if math.IsNaN(signal.status) {
		signal.status = statusIn(signal.message)
	}
	return signal, ok
}

func (s errorSignal) isFinal() bool {
	if s.kind == "ProviderBizError" {
		if s.status == 400 || s.status == 422 ||
			containsAny(s.message, []string{"invalid_request_error", "invalid request", "input_schema", "field required", "missing required"}) {
			return true
		}
	}
	if s.kind != "" {
		kind, spec := loadErrorCodes().spec(s.kind)
		switch {
		case kind == "Unauthorized":
			return true
		case slices.Contains(openErrorTypes, kind):
			return false
		case spec != nil:
			return spec.Get("retryable") == false
		}
	}
	switch {
	case containsAny(s.code, []string{"UNAUTHORIZED", "FORBIDDEN", "MODEL_NOT_FOUND"}):
		return true
	case containsAny(s.code, []string{"RATE_LIMIT", "TIMEOUT"}):
		return false
	}
	switch s.status {
	case 400, 401, 403, 404, 409, 422:
		return true
	case 408, 425, 429:
		return false
	}
	return !(s.status >= 500) && containsAny(s.message, finalWords)
}

// ClassifyModelError reads a failed model call. The error is text, an object
// as providers report it, or an Exception.
func ClassifyModelError(err any) ModelFailure {
	signal, ok := readModelError(err)
	if !ok {
		// The message itself is not text here.
		return ModelFailure{Message: js.String(or(js.AsString(get(err, "error", "message")), "unknown error"))}
	}
	failure := ModelFailure{Code: signal.code, Message: signal.message, Retry: !signal.isFinal() || lostEmptyReply(err)}
	if failure.Code == "" {
		failure.Code = signal.kind
	}
	return failure
}

// lostEmptyReply reports a stream that broke before it sent anything, which
// costs nothing to repeat.
func lostEmptyReply(err any) bool {
	e, ok := err.(Exception)
	if !ok || e.Fields.Get("name") != "ModelEmptyError" {
		return false
	}
	diagnostics := js.AsObject(e.Fields.Get("diagnostics"))
	for _, count := range []string{"contentLength", "reasoningLength", "imageCount", "toolCallCount"} {
		if diagnostics.Get(count) != 0.0 {
			return false
		}
	}
	return diagnostics.Get("finishReason") == "network_error" && js.IsUndefined(diagnostics.Get("cost")) && js.IsUndefined(diagnostics.Get("outputTokens"))
}

// LobeHub's own provider retries by itself.
const ownProvider = "lobehub"

// MaxModelAttempts is how many attempts a retry notice announces.
func MaxModelAttempts(provider string) int {
	if provider == ownProvider {
		return 4
	}
	return 6
}

// ModelRetryDelay reports whether a call may run again after its given attempt,
// counted from 1, has failed, and how many milliseconds later.
func ModelRetryDelay(provider string, err any, attempt int) (delay int, ok bool) {
	return ModelRetryDelayWithStreamState(provider, err, attempt, nil)
}

// ModelRetryDelayWithStreamState extends ModelRetryDelay with zero-cost stream
// interruption state so ProviderStreamInterrupted is retried (up to 3 times,
// including on LobeHub's own provider) ONLY when the stream produced zero
// output and zero billing, and is never retried once output or billing occurred.
func ModelRetryDelayWithStreamState(provider string, err any, attempt int, zeroCostStreamInterruption *bool) (delay int, ok bool) {
	budget := 5
	f := fieldsOf(err)
	kind := get(f, "errorType")
	switch {
	case lostEmptyReply(err):
		budget = 3
	case kind == "ProviderStreamInterrupted" && zeroCostStreamInterruption != nil:
		if *zeroCostStreamInterruption {
			budget = 3
		} else {
			budget = 0
		}
	case kind == "ClientLlmExecutorLost":
		budget = 2
	case kind == "ClientLlmTimeout" && get(f, "error", "stage") == "first_chunk":
		budget = 1
	case kind == "ClientLlmTimeout", kind == "ClientLlmExecutorUnavailable":
		budget = 0
	case provider == ownProvider && or(kind, get(f, "type")) == "ProviderStreamInterrupted":
		budget = 2
	case provider == ownProvider:
		budget = 0
	}
	if attempt > budget || !ClassifyModelError(err).Retry {
		return 0, false
	}
	return min(1000<<(attempt-1), 30_000), true
}
