package agentruntime

import (
	"math"
	"regexp"
	"slices"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// Kinds of a tool failure: try the same call again, let the model plan anew, or
// give up on the tool.
const (
	ToolRetry  = "retry"
	ToolReplan = "replan"
	ToolStop   = "stop"
)

const (
	// MaxToolRetries is how often a call is repeated after it failed.
	MaxToolRetries = 2

	maxToolErrorText = 4000
	accessHint       = "Do not retry this call, switch tools or paths, encode/split its arguments, or run permission/directory probes to work around the refusal. Stop the affected operation and report this error. Ask the user or administrator to check tool permissions and upstream request filtering; do not make diagnostic tool calls unless explicitly asked to investigate. The upstream response did not identify the blocking rule."
)

// RetryTool reports whether a failed call runs again after its given attempt,
// counted from 1.
func RetryTool(result *js.Object, attempt int) bool {
	return !js.Truthy(result.Get("success")) && get(result, "error", "kind") == ToolRetry && attempt <= MaxToolRetries
}

var (
	stopCodes   = []string{"CONTENT_POLICY_VIOLATION", "FORBIDDEN", "INSUFFICIENT_PERMISSIONS", "MCP_SSRF_BLOCKED", "NOT_IMPLEMENTED", "PERMISSION_DENIED", "UNAUTHORIZED"}
	replanCodes = []string{"BAD_REQUEST", "INVALID_ARGUMENT", "MANIFEST_NOT_FOUND", "MCP_CONFIG_NOT_FOUND", "MCP_EXECUTION_ERROR"}
	retryCodes  = []string{"RATE_LIMITED", "SERVICE_UNAVAILABLE", "TOO_MANY_REQUESTS"}

	stopWords   = []string{"unauthorized", "forbidden", "permission denied", "api key", "quota", "billing", "not configured"}
	replanWords = []string{"invalid", "malformed", "schema", "parse", "not found", "missing required", "not implemented"}
	retryWords  = []string{"timeout", "timed out", "too many requests", "temporarily unavailable", "service unavailable", "network", "socket hang up", "econnreset", "econnrefused", "enotfound"}

	refusalCodes  = []string{"403", "CONTENT_POLICY_VIOLATION", "FORBIDDEN", "INSUFFICIENT_PERMISSIONS", "PERMISSION_DENIED"}
	generalCodes  = []string{"403", "CLOUD_MCP_EXECUTION_ERROR", "LOBEHUB_SKILL_ERROR", "MCP_EXECUTION_ERROR"}
	bareForbidden = regexp.MustCompile(`(?i)^(?:403[ :-]*)?forbidden$`)
)

func toolErrorCode(value any) string {
	if n, ok := value.(float64); ok {
		value = js.String(n)
	}
	return errorCode(value)
}

func readToolError(err any) errorSignal {
	if message, ok := err.(string); ok {
		message = js.ToLower(message)
		return errorSignal{message: message, status: statusIn(message)}
	}
	if e, ok := err.(Exception); ok {
		f := e.Fields
		signal := errorSignal{code: toolErrorCode(f.Get("code")), message: js.ToLower(js.String(or(f.Get("message"), f.Get("name"))))}
		if signal.status = firstNumber(f.Get("status"), f.Get("statusCode")); math.IsNaN(signal.status) {
			signal.status = statusIn(signal.message)
		}
		return signal
	}
	inner := get(err, "error")
	return errorSignal{
		code:    toolErrorCode(or(get(err, "code"), get(inner, "code"), get(err, "body", "code"))),
		message: js.ToLower(js.String(or(get(err, "message"), get(inner, "message"), "unknown error"))),
		status:  firstNumber(get(err, "status"), get(err, "statusCode"), get(inner, "status"), get(inner, "statusCode")),
	}
}

func (s errorSignal) toolKind() string {
	switch {
	case slices.Contains(stopCodes, s.code):
		return ToolStop
	case slices.Contains(replanCodes, s.code):
		return ToolReplan
	case slices.Contains(retryCodes, s.code):
		return ToolRetry
	}
	switch s.status {
	case 401, 403:
		return ToolStop
	case 400, 404, 409, 422:
		return ToolReplan
	case 408, 425, 429:
		return ToolRetry
	}
	switch {
	case s.status >= 500:
		return ToolRetry
	case containsAny(s.message, stopWords):
		return ToolStop
	case containsAny(s.message, replanWords):
		return ToolReplan
	case containsAny(s.message, retryWords):
		return ToolRetry
	}
	// The failure may have come after a side effect.
	return ToolStop
}

func shortText(value any) string {
	return TruncateToolResult(js.AsString(value), maxToolErrorText)
}

// NormalizeToolError gives the error of a failed call its stored form: `code`,
// `kind`, `message` and whatever else it held. The error is text, an object, an
// Exception or nothing. Fallback is the text of the result.
func NormalizeToolError(err any, fallback string) *js.Object {
	signal := readToolError(or(err, fallback))
	code := optional(signal.code)
	message := shortText(or(fallback, signal.message))
	switch e := err.(type) {
	case string:
		return js.Obj("kind", signal.toolKind(), "message", shortText(e))
	case Exception:
		return js.Obj("code", code, "kind", signal.toolKind(), "message", or(shortText(e.Fields.Get("message")), message), "name", e.Fields.Get("name"))
	case *js.Object:
		if e == nil {
			break
		}
		kind := signal.toolKind()
		if e.Get("kind") == ToolStop {
			kind = ToolStop
		}
		return e.With("code", or(e.Get("code"), code), "kind", kind, "message", or(shortText(e.Get("message")), message))
	}
	return js.Obj("kind", signal.toolKind(), "message", message)
}

// refusal describes a call that was denied access, or is nil.
func refusal(err any, fallback string) *js.Object {
	signal := readToolError(or(err, fallback))
	err = fieldsOf(err)
	inner := js.AsObject(get(err, "errorBody", "error"))
	if inner == nil {
		inner = js.AsObject(get(err, "error"))
	}
	code := toolErrorCode(inner.Get("code"))
	if code == "" {
		code = signal.code
	}
	own := js.AsString(err)
	pick := func(key string) string {
		return js.AsString(or(optional(js.AsString(get(err, key))), js.AsString(inner.Get(key))))
	}
	message := pick("message")
	if message == "" {
		message = js.String(or(own, fallback, "Tool access was denied"))
	}
	denied := bareForbidden.MatchString(js.Trim(message)) || slices.Contains(refusalCodes, code)
	for _, status := range []any{get(err, "status"), get(err, "statusCode"), inner.Get("status"), inner.Get("statusCode")} {
		denied = denied || status == 403.0
	}
	if !denied {
		return nil
	}
	if code == "" || slices.Contains(generalCodes, code) {
		code = "FORBIDDEN"
	}
	status := any(js.Undefined)
	if !math.IsNaN(signal.status) {
		status = signal.status
	}
	return js.Obj("code", code, "doc_url", optional(pick("doc_url")), "hint", or(pick("hint"), accessHint), "kind", ToolStop, "message", message, "status", status)
}

// SettleFailedTool gives a failed result the text the model reads and the error
// that is stored. A refusal explains itself in the text.
func SettleFailedTool(result *js.Object) *js.Object {
	content := js.AsString(result.Get("content"))
	settled := result.Clone()
	if denied := refusal(coalesce(result.Get("errorData"), result.Get("error")), content); denied != nil {
		content = string(js.Stringify(js.Obj("error", denied)))
		settled.Set("content", content).Set("error", denied)
	}
	return settled.Set("error", NormalizeToolError(coalesce(settled.Get("errorData"), settled.Get("error")), content))
}
