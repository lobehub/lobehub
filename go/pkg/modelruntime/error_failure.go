package modelruntime

import (
	"cmp"
	_ "embed"
	"errors"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// Port of errors/ and core/openaiCompatible/errors.ts: how LobeHub names what
// went wrong upstream.

// Failure is a model call that did not succeed.
type Failure struct {
	// Type is LobeHub's errorType. It is empty for an error LobeHub does not classify.
	Type    string
	Name    string
	Message string
	// Detail holds what the TypeScript runtime attaches to the error: the thrown
	// payload, or the own properties of the error object.
	Detail *js.Object
	// Cause is the error behind one that says little, such as "terminated". It is
	// not part of the Detail: JavaScript does not list it either.
	Cause *js.Object
	// Status is the upstream's HTTP status when it refused the request.
	Status int
	// ImagesRefused says that the upstream could not download an image of the
	// request. The same channel gets it once more, with Call.InlineImages.
	ImagesRefused bool
	// Thrown says that Detail is what was thrown, also once the answer began.
	Thrown bool
	// Event is the data of the error event an answer ended with, or nil.
	Event any
}

func (f *Failure) Error() string {
	if f.Message != "" {
		return f.Message
	}
	return f.Type
}

// Brief says what went wrong in words that may be logged. The message of a
// provider can repeat what somebody wrote, and so can an error that knows its
// Kind for this.
func Brief(err error) string {
	var failed *Failure
	var refused *RefusedError
	var known interface{ Kind() string }
	switch {
	case errors.As(err, &failed):
		kind := cmp.Or(failed.Type, failed.Name, "Error")
		if failed.Status != 0 {
			return kind + " (HTTP " + strconv.Itoa(failed.Status) + ")"
		}
		return kind
	case errors.As(err, &refused):
		return refused.Type
	case errors.As(err, &known):
		return known.Kind()
	}
	return err.Error()
}

//go:embed error_patterns.json
var embeddedPatterns string

type errorPattern struct {
	code, errorType string
	providers       []any
	exceptProvider  string
	text            string
	anyCase         bool
	regex           *js.Regexp
}

type errorTable struct {
	codes         map[string]bool
	fallbackCodes map[string]bool
	patterns      []errorPattern
}

var errorCodes = sync.OnceValue(func() errorTable {
	value, err := js.Parse(embeddedPatterns)
	if err != nil {
		panic(err)
	}
	table := errorTable{codes: map[string]bool{}, fallbackCodes: map[string]bool{}}
	codes, _ := js.AsArray(path(value, "codes"))
	for _, code := range codes {
		table.codes[js.AsString(code)] = true
	}
	fallbackCodes, _ := js.AsArray(path(value, "fallbackCodes"))
	for _, code := range fallbackCodes {
		table.fallbackCodes[js.AsString(code)] = true
	}
	rows, _ := js.AsArray(path(value, "patterns"))
	for _, item := range rows {
		row := js.AsObject(item)
		next := errorPattern{
			code: js.AsString(row.Get("code")), errorType: js.AsString(row.Get("errorType")),
			text: js.AsString(row.Get("text")), anyCase: js.Truthy(row.Get("anyCase")),
		}
		next.providers, _ = js.AsArray(row.Get("provider"))
		next.exceptProvider = js.AsString(row.Get("exceptProvider"))
		if source := js.AsString(row.Get("regex")); source != "" {
			next.regex = js.MustRegexp(source, next.anyCase)
		} else if next.anyCase {
			next.text = js.ToLower(next.text)
		}
		table.patterns = append(table.patterns, next)
	}
	return table
})

// matchError is matchErrorPattern: the first pattern the message fits. Configured
// is the provider of the run, when the other may name the upstream behind it.
func matchError(errorType, message, provider, configured string) string {
	if message == "" {
		return ""
	}
	lower := js.ToLower(message)
	for _, p := range errorCodes().patterns {
		if p.errorType != "" && p.errorType != errorType {
			continue
		}
		if p.exceptProvider != "" && (p.exceptProvider == provider || p.exceptProvider == configured) {
			continue
		}
		if p.providers != nil && !contains(p.providers, provider) {
			continue
		}
		switch {
		case p.regex != nil:
			if !p.regex.Test(message) {
				continue
			}
		case p.anyCase:
			if !strings.Contains(lower, p.text) {
				continue
			}
		case !strings.Contains(message, p.text):
			continue
		}
		return p.code
	}
	return ""
}

func contains(items []any, want string) bool {
	for _, item := range items {
		if item == want {
			return true
		}
	}
	return false
}

// classify is ErrorClassifier: the message alone decides.
func classify(message string) string { return matchError("", message, "", "") }

var leadingStatus = regexp.MustCompile(`^` + jsSpace + `*([45]\d{2})\b`)

// RefineError is refineErrorCode, "" when the assigned type stays. The provider
// is the one the error names, configured the one of the run, "" when it is not
// known. The status is Undefined when the upstream gave none.
func RefineError(errorType, message, provider, configured string, status any) string {
	limit := false
	switch errorType {
	case "AgentRuntimeError", "HeteroAgentRuntimeError", "ProviderBizError", "UpstreamHttpError", "500":
	case "RateLimitExceeded", "QuotaLimitReached":
		limit = true
	default:
		return ""
	}
	code := matchError(errorType, message, provider, configured)
	if limit && (code != "InsufficientQuota" || cmp.Or(configured, provider) == "lobehub") {
		// The exhausted account behind LobeHub's own provider is not the user's.
		return ""
	}
	// The general type says less than the one of a CLI agent.
	lessExact := errorType == "HeteroAgentRuntimeError" && code == "AgentRuntimeError"
	if code != "" && code != errorType && !lessExact {
		return code
	}
	if errorType != "ProviderBizError" {
		return ""
	}
	number, known := status.(float64)
	if !known {
		if m := leadingStatus.FindStringSubmatch(message); m != nil {
			number, _ = strconv.ParseFloat(m[1], 64)
		}
	}
	switch {
	case number == 429:
		return "RateLimitExceeded"
	case number == 402:
		return "InsufficientQuota"
	case number == 413:
		return "RequestBodyTooLarge"
	case number >= 500 && number <= 599:
		return "ProviderServiceUnavailable"
	case number >= 400 && number <= 499:
		return "UpstreamHttpError"
	}
	return ""
}

// QuotaCode is getUpstreamQuotaCode.
func QuotaCode(body any) string {
	for range 3 {
		detail := js.AsObject(body)
		if detail == nil {
			return ""
		}
		if code := detail.Get("code"); code == "insufficient_quota" || code == "insufficient_user_quota" {
			return code.(string)
		}
		body = detail.Get("error")
	}
	return ""
}

// BlockedByFilter is isErrorCausedByContentFilter: the vendor blocked the content.
func BlockedByFilter(value any) bool {
	payload := js.AsObject(value)
	if payload == nil {
		return false
	}
	for _, key := range []string{"code", "type", "finish_reason"} {
		switch strings.ToLower(js.AsString(payload.Get(key))) {
		case "content_filter", "content_policy_violation":
			return true
		}
	}
	choices, _ := js.AsArray(payload.Get("choices"))
	for _, choice := range choices {
		if BlockedByFilter(choice) {
			return true
		}
	}
	return BlockedByFilter(payload.Get("error"))
}

var longLabel = regexp.MustCompile(`^(.*?)(\w{2})(\w+)(\w{2})$`)

// desensitizeURL is desensitizeUrl: an address that can be shown to a user.
func desensitizeURL(address string) string {
	u, err := url.Parse(address)
	if err != nil || u.Scheme == "" || u.Host == "" {
		return address
	}
	labels := strings.Split(strings.ToLower(u.Hostname()), ".")
	if len(labels) > 1 {
		second := &labels[len(labels)-2]
		if len(*second) < 5 {
			*second = "***"
		} else {
			*second = longLabel.ReplaceAllString(*second, "$1$2****$4")
		}
	}
	port := ""
	if p := u.Port(); p != "" && !(u.Scheme == "https" && p == "443") && !(u.Scheme == "http" && p == "80") {
		port = ":****"
	}
	path, query := u.EscapedPath(), ""
	if path == "" {
		path = "/"
	}
	if u.RawQuery != "" {
		query = "?" + u.RawQuery
	}
	return u.Scheme + "://" + strings.Join(labels, ".") + port + path + query
}

// sdkMessage is APIError.makeMessage.
func sdkMessage(status int, body any, message string) string {
	text := message
	if inner := path(body, "message"); js.Truthy(inner) {
		if s, ok := inner.(string); ok {
			text = s
		} else {
			text = string(js.Stringify(inner))
		}
	} else if js.Truthy(body) {
		text = string(js.Stringify(body))
	}
	prefix := ""
	if status != 0 {
		prefix = js.ToString(float64(status)) + " "
		if text == "" {
			return prefix + "status code (no body)"
		}
	}
	if text == "" {
		return "(no status code or body)"
	}
	return prefix + text
}

// apiError is an error the vendor described in body.
func apiError(status int, body any, message string, requestID any) *ModelError {
	return &ModelError{
		Name: "Error", Message: sdkMessage(status, body, message), code: maybe(body, "code"), body: body,
		api: true, status: status, requestID: requestID,
	}
}

// statusError is what the OpenAI and Anthropic SDKs throw for a response that
// is not 2xx.
func (s *modelStream) statusError(unwrap func(any) any) *ModelError {
	text, lost := s.body.text()
	if lost != nil {
		text = lost.Message
	}
	message := text
	value, err := js.Parse(text)
	if err != nil {
		value = js.Undefined
	} else if js.Truthy(value) {
		message = ""
	}
	if s.bareErrors && strings.Contains(s.body.header.Get("content-type"), "application/json") {
		_, list := js.AsArray(value)
		if record := js.AsObject(value); list || record != nil && !record.Has("error") {
			value = js.Obj("error", value)
		}
	}
	requestID := any(nil)
	if id := s.body.header.Get("x-request-id"); id != "" {
		requestID = id
	}
	return apiError(s.body.status, unwrap(value), message, requestID)
}

// nestedError reads the error out of an OpenAI error document. Some vendors
// send its fields without the wrapper.
func nestedError(document any) any {
	record := js.AsObject(document)
	if record == nil {
		return js.Undefined
	}
	if !record.Has("error") {
		_, message := record.Get("message").(string)
		_, reason := record.Get("reason").(string)
		if message || reason {
			return record
		}
	}
	return record.Get("error")
}

// onlyError is what a vendor SDK takes from an error document.
func onlyError(document any) any { return js.AsObject(document).Get("error") }

// unreachable is the APIConnectionError both SDKs throw, or what they throw
// when connecting or the headers took too long.
func unreachable(err error) *ModelError {
	var late interface{ Timeout() bool }
	if errors.As(err, &late) && late.Timeout() {
		return &ModelError{Name: "Error", Message: "Request timed out.", api: true, code: js.Undefined, body: js.Undefined}
	}
	cause := &ModelError{Name: "TypeError", Message: "fetch failed", Cause: &ModelError{Name: "Error", Message: err.Error()}}
	return &ModelError{Name: "Error", Message: "Connection error.", Cause: cause, api: true, code: js.Undefined, body: js.Undefined}
}

// behind is the error that caused this one, as an Error has it.
func (e *ModelError) behind() *js.Object {
	if e.Cause == nil {
		return nil
	}
	out := js.Obj("message", e.Cause.Message, "name", e.Cause.Name)
	if code := e.Cause.code; code != nil && !js.IsUndefined(code) {
		out.Set("code", code)
	}
	return out
}

// object is what JSON.stringify shows of the error: an SDK error lists its
// fields, any other error next to nothing.
func (e *ModelError) object() *js.Object {
	if !e.api {
		out := js.Obj()
		if !js.IsUndefined(e.code) && e.code != nil {
			out.Set("code", e.code)
		}
		if e.Name == "SocketError" {
			out.Set("name", e.Name)
		}
		if e.Name == "ZodError" {
			out.Set("name", e.Name).Set("message", e.Message)
		}
		return out
	}
	out := js.Obj("status", js.Undefined, "headers", js.Undefined, "requestID", js.Undefined)
	if e.status != 0 {
		out.Set("status", float64(e.status)).Set("headers", js.Obj()).Set("requestID", e.requestID)
	}
	out.Set("error", e.body)
	if !e.bodyOnly {
		out.Set("code", maybe(e.body, "code")).Set("param", maybe(e.body, "param")).Set("type", maybe(e.body, "type"))
	}
	if e.Cause != nil {
		out.Set("cause", e.Cause.object())
	}
	return out
}

// plain is {cause, message, name}, how LobeHub keeps an error that is not from an SDK.
func (e *ModelError) plain() *js.Object {
	out := js.Obj("cause", js.Undefined, "message", e.Message, "name", e.Name)
	if e.Cause != nil {
		out.Set("cause", e.Cause.object())
	}
	return out
}

var genericOpenRouterMessage = regexp.MustCompile(`(?i)^(?:\[\d{3}\s*\]\s*|\d{3}\s+)?provider returned error\.?$`)

func isGenericOpenRouterErrorMessage(message any) bool {
	text, ok := message.(string)
	return ok && genericOpenRouterMessage.MatchString(strings.TrimSpace(text))
}

func extractOpenRouterRawErrorMessage(raw any) string {
	text, ok := raw.(string)
	if !ok {
		return ""
	}
	trimmed := strings.TrimSpace(text)
	if trimmed == "" {
		return ""
	}
	if parsed, err := js.Parse(trimmed); err == nil {
		if record := js.AsObject(parsed); record != nil {
			for _, candidate := range []any{
				path(record, "error", "message"),
				record.Get("message"),
				record.Get("detail"),
			} {
				if s, ok := candidate.(string); ok && strings.TrimSpace(s) != "" {
					return strings.TrimSpace(s)
				}
			}
		}
	}
	return trimmed
}

func unwrapOpenRouterRawError(errorResult any, outerMessage string) any {
	record := js.AsObject(errorResult)
	if record == nil {
		return errorResult
	}
	var metadata *js.Object
	for _, candidate := range []any{
		record.Get("metadata"),
		path(record, "error", "metadata"),
	} {
		if obj := js.AsObject(candidate); obj != nil {
			metadata = obj
			break
		}
	}
	if metadata == nil {
		return errorResult
	}
	rawMessage := extractOpenRouterRawErrorMessage(metadata.Get("raw"))
	if rawMessage == "" {
		return errorResult
	}
	currentMessage := js.Or(path(record, "error", "message"), record.Get("message"))
	if !isGenericOpenRouterErrorMessage(currentMessage) && !isGenericOpenRouterErrorMessage(outerMessage) {
		return errorResult
	}
	cloned := record.Clone()
	cloned.Set("message", rawMessage)
	if inner := js.AsObject(cloned.Get("error")); inner != nil {
		cloned.Set("error", inner.Clone().Set("message", rawMessage))
	}
	return cloned
}

// openAIFailure is mapOpenAICompatibleError.
func (r *reading) openAIFailure(e *ModelError) *Failure {
	fail := func(kind string, body, message any) *Failure {
		detail := js.Obj("endpoint", r.endpoint, "error", body, "errorType", kind)
		if !js.IsUndefined(message) {
			detail.Set("message", message)
		}
		return &Failure{Type: kind, Name: e.Name, Message: e.Message, Detail: detail.Set("provider", r.provider)}
	}
	var (
		result  any
		assumed = ""
	)
	if e.api {
		switch e.status {
		case 401:
			return fail(r.invalidKey(), e.object(), js.Undefined)
		case 413:
			return fail("RequestBodyTooLarge", e.object(), js.Undefined)
		}
		switch {
		case js.Truthy(e.body):
			result = e.body
		case e.Cause != nil:
			result = e.Cause.object()
		default:
			result = js.Obj("headers", js.Obj(), "status", float64(e.status))
		}
		result = unwrapOpenRouterRawError(result, e.Message)
		if BlockedByFilter(result) {
			assumed = "ProviderContentPolicyViolation"
		}
	} else {
		assumed, result = "AgentRuntimeError", e.plain()
	}
	switch maybe(result, "code") {
	case "insufficient_user_quota", "insufficient_quota":
		return fail("InsufficientQuota", result, e.Message)
	case "model_not_found":
		return fail("ModelNotFound", result, e.Message)
	case "context_length_exceeded", "string_above_max_length":
		return fail("ExceededContextWindow", result, e.Message)
	}
	said := js.Or(maybe(maybe(result, "error"), "message"), maybe(result, "message"))
	if e.api && !js.Truthy(e.body) && e.Cause != nil {
		said = e.Cause.Message
	}
	text := messageText(said)
	switch kind := classify(text); kind {
	case "AccountDeactivated", "InsufficientQuota", "ExceededContextWindow", "RateLimitExceeded":
		return fail(kind, result, e.Message)
	}
	if assumed == "" {
		assumed = r.bizError()
	}
	if refined := RefineError(assumed, text, r.provider, "", js.Undefined); refined != "" {
		assumed = refined
	}
	return fail(assumed, result, e.Message)
}

func (r *reading) invalidKey() string {
	if r.invalidKeyType != "" {
		return r.invalidKeyType
	}
	return "InvalidProviderAPIKey"
}

func (r *reading) bizError() string {
	if r.bizErrorType != "" {
		return r.bizErrorType
	}
	return "ProviderBizError"
}
