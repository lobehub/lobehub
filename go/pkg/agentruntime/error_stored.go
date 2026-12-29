package agentruntime

import (
	"cmp"
	_ "embed"
	"math"
	"regexp"
	"slices"
	"strings"
	"sync"

	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

const (
	unnamedError = "AgentRuntimeError"
	agentError   = "HeteroAgentRuntimeError"
	maxStack     = 1000
	maxCause     = 300
	// A message is looked for this many layers below the error.
	maxErrorDepth = 5
)

//go:embed stored_error.json
var storedErrorJSON string

type quotaWindow struct {
	name string
	text *js.Regexp
}

// cliFailure is a kind of failure the words of a CLI tell on their own.
type cliFailure struct {
	kind string
	text []*js.Regexp
}

type storedErrorTables struct {
	agents   []any
	failures []cliFailure
	// help is what the card of a failure offers, by kind and agent.
	help *js.Object
	// kinds are the ways the CLI of an agent fails, guides the codes that name one.
	kinds, guides                          *js.Object
	credit, remedy, reset, throttle, spent []*js.Regexp
	windows                                []quotaWindow
	// resetAt finds the time a gateway says the quota is back.
	resetAt *js.Regexp
	// planGate finds a model the plan lacks, refs name the reasons of a refusal.
	planGate *js.Regexp
	refs     *js.Object
}

var loadStoredErrors = sync.OnceValue(func() storedErrorTables {
	table, err := js.Parse(storedErrorJSON)
	if err != nil {
		panic(err)
	}
	pattern := func(row any) *js.Regexp {
		return js.MustRegexp(js.AsString(get(row, "source")), js.Truthy(get(row, "ignoreCase")))
	}
	compile := func(rows any) (all []*js.Regexp) {
		for _, row := range array(rows) {
			all = append(all, pattern(row))
		}
		return all
	}
	patterns := func(name string) []*js.Regexp { return compile(get(table, "quota", name)) }
	t := storedErrorTables{
		agents: array(get(table, "agents")), help: js.AsObject(get(table, "help")),
		kinds: js.AsObject(get(table, "kinds")), guides: js.AsObject(get(table, "guides")),
		credit: patterns("credit"), remedy: patterns("remedy"), reset: patterns("reset"),
		throttle: patterns("throttle"), spent: patterns("user"), resetAt: pattern(get(table, "quota", "resetAt")),
		planGate: pattern(get(table, "refusals", "planGate")), refs: js.AsObject(get(table, "refusals", "refs")),
	}
	for _, row := range array(get(table, "failures")) {
		t.failures = append(t.failures, cliFailure{js.AsString(get(row, "kind")), compile(get(row, "patterns"))})
	}
	for _, row := range array(get(table, "quota", "windows")) {
		t.windows = append(t.windows, quotaWindow{js.AsString(get(row, "name")), pattern(row)})
	}
	return t
})

// StoredError is the form an error is kept in: `type`, `message` and `body`,
// with what LobeHub knows about the type. The error is text, an object, an
// Exception or anything else. A stored error may be stored again. Configured is
// the provider of the run, which the error itself may not name, or "".
func StoredError(err any, configured string) *js.Object {
	return withAgentFailure(withSpec(normalizeError(err), configured))
}

// isErrorType reports a value that can name an error: old types are numbers.
func isErrorType(value any) bool {
	switch value.(type) {
	case string, float64:
		return true
	}
	return false
}

// errorCause is what a wrapper such as "fetch failed" says of the error behind
// it. The message of the wrapper does not tell why it failed.
func errorCause(value any) *js.Object {
	cause := js.AsObject(value)
	fields := js.Obj()
	if code := cause.Get("code"); isErrorType(code) {
		fields.Set("code", code)
	}
	if message := js.AsString(cause.Get("message")); message != "" {
		fields.Set("message", js.Head(message, maxCause))
	}
	if fields.Len() == 0 {
		return nil
	}
	if name := js.AsString(cause.Get("name")); name != "" {
		fields.Set("name", name)
	}
	return fields
}

func normalizeError(err any) *js.Object {
	own := js.AsObject(fieldsOf(err))
	_, thrown := err.(Exception)
	switch {
	case isErrorType(own.Get("errorType")):
		message := payloadMessage(own)
		return js.Obj("body", payloadBody(err, message), "message", message, "type", own.Get("errorType"))
	case thrown:
		body := js.AsObject(own.Get("_responseBody")).Clone()
		if cause := errorCause(own.Get("cause")); cause != nil {
			body.Set("cause", cause)
		}
		body.Set("name", own.Get("name")).Set("stack", shortStack(js.AsString(own.Get("stack"))))
		return js.Obj("body", body, "message", own.Get("message"), "type", 500.0)
	case isErrorType(own.Get("type")):
		stored := own.Without("_responseBody")
		message := messageIn(stored, 0)
		if shown := js.AsObject(own.Get("_responseBody")); shown != nil {
			stored.Set("body", js.AsObject(own.Get("body")).Clone().Assign(shown))
		}
		if message != "" {
			stored.Set("message", message)
		}
		return stored
	case own != nil:
		kind, spec := loadErrorCodes().spec(js.AsString(own.Get("code")))
		if spec == nil {
			kind = unnamedError
		}
		return js.Obj("body", own, "message", or(messageIn(own, 0), "Agent runtime error"), "type", kind)
	}
	message, ok := err.(string)
	if !ok {
		message = "Agent runtime error"
	}
	return js.Obj("body", js.Obj("message", message), "message", message, "type", unnamedError)
}

var genericOpenRouterText = regexp.MustCompile(`(?i)^(?:\[\d{3}\s*\]\s*|\d{3}\s+)?provider returned error\.?$`)

func isGenericOpenRouterText(text string) bool {
	return genericOpenRouterText.MatchString(strings.TrimSpace(text))
}

func openRouterRawMessage(layer *js.Object) string {
	if layer == nil {
		return ""
	}
	var raw any
	for _, candidate := range []any{
		get(layer, "metadata", "raw"),
		get(layer, "error", "metadata", "raw"),
		get(layer, "body", "metadata", "raw"),
		get(layer, "body", "error", "metadata", "raw"),
	} {
		if text, ok := candidate.(string); ok && !isBlank(text) {
			raw = text
			break
		}
	}
	text, ok := raw.(string)
	if !ok {
		return ""
	}
	trimmed := strings.TrimSpace(text)
	if parsed, err := js.Parse(trimmed); err == nil {
		if record := js.AsObject(parsed); record != nil {
			for _, candidate := range []any{
				get(record, "error", "message"),
				record.Get("message"),
				record.Get("detail"),
			} {
				if s, ok := candidate.(string); ok && !isBlank(s) {
					return strings.TrimSpace(s)
				}
			}
		}
	}
	return trimmed
}

// messageIn finds the first text for a reader in an error and the layers of it,
// or "".
func messageIn(value any, depth int) string {
	if text, ok := value.(string); ok && !isBlank(text) {
		return text
	}
	layer := js.AsObject(value)
	if layer == nil || depth > maxErrorDepth {
		return ""
	}
	if message := js.AsString(layer.Get("message")); !isBlank(message) && message != "error" {
		if isGenericOpenRouterText(message) {
			if raw := openRouterRawMessage(layer); raw != "" {
				return raw
			}
		}
		return message
	}
	for _, key := range []string{"error", "_responseBody", "body"} {
		if message := messageIn(layer.Get(key), depth+1); message != "" {
			if isGenericOpenRouterText(message) {
				if raw := openRouterRawMessage(layer); raw != "" {
					return raw
				}
			}
			return message
		}
	}
	return ""
}

func payloadMessage(payload *js.Object) string {
	message := js.AsString(payload.Get("message"))
	if message == "error" {
		message = ""
	}
	for _, key := range []string{"body", "_responseBody", "error"} {
		if message == "" {
			message = messageIn(payload.Get(key), 0)
		}
	}
	if isGenericOpenRouterText(message) {
		if raw := openRouterRawMessage(payload); raw != "" {
			message = raw
		}
	}
	if message == "" {
		return js.String(payload.Get("errorType"))
	}
	return message
}

// payloadBody gathers what the chat shows about an error of the model runtime.
// Its fields are spread over the layers of the payload.
func payloadBody(err any, message string) *js.Object {
	payload := js.AsObject(fieldsOf(err))
	given, shown, inner := payload.Get("body"), payload.Get("_responseBody"), payload.Get("error")
	budget, vendor := payload.Get("budget"), payload.Get("provider")
	if _, ok := vendor.(string); !ok {
		vendor = js.Undefined
	}
	first := coalesce(given, shown, inner, payload)
	source := js.AsObject(first)
	if source == nil {
		return js.Obj("budget", budget, "provider", vendor, "error", first, "message", message)
	}
	body := source.Clone()
	if e, ok := err.(Exception); ok && source == payload {
		body = e.spread()
	}
	if !js.IsUndefined(given) {
		body.Assign(js.AsObject(shown))
	} else if !js.IsUndefined(shown) && !js.IsUndefined(inner) {
		// The body shown to the user may lack the status the inner error has.
		own, more := js.AsObject(source.Get("error")), js.AsObject(inner)
		if !source.Has("error") {
			body.Set("error", inner)
		} else if own != nil && more != nil {
			body.Set("error", more.Clone().Assign(own))
		}
	}
	for _, field := range []struct {
		key   string
		value any
	}{{"budget", budget}, {"provider", vendor}, {"message", message}} {
		if !js.IsUndefined(field.value) && !source.Has(field.key) {
			body.Set(field.key, field.value)
		}
	}
	return body
}

// The names JavaScript's own errors inherit. Any other name was assigned.
var inheritedNames = []string{"AggregateError", "Error", "EvalError", "RangeError", "ReferenceError", "SyntaxError", "TypeError", "URIError"}

// spread is `{...error}`, which leaves out what an Error does not enumerate.
func (e Exception) spread() *js.Object {
	fields := e.Fields.Without("message", "stack")
	if slices.Contains(inheritedNames, js.AsString(fields.Get("name"))) {
		fields.Delete("name")
	}
	return fields
}

func shortStack(stack string) any {
	if js.Units(stack) > maxStack {
		return js.Head(stack, maxStack) + "…"
	}
	return optional(stack)
}

// Types that may hide an exhausted quota the upstream did name.
var vagueQuotaTypes = []string{"ProviderBizError", "UpstreamHttpError", "RateLimitExceeded", "QuotaLimitReached"}

// withSpec replaces a general type by what the message or the status tells, and
// adds the facts about the type.
func withSpec(e *js.Object, configured string) *js.Object {
	kind, message, body := js.String(e.Get("type")), js.AsString(e.Get("message")), e.Get("body")
	if configured == "" {
		configured = js.AsString(get(body, "configuredProvider"))
	}
	refined := modelruntime.RefineError(kind, message, js.AsString(get(body, "provider")), configured, upstreamStatus(body))
	if slices.Contains(vagueQuotaTypes, js.AsString(e.Get("type"))) && modelruntime.QuotaCode(body) != "" {
		refined = "InsufficientQuota"
	}
	if refined != "" {
		kind = refined
	}
	if code, spec := loadErrorCodes().spec(kind); spec != nil {
		known := e.Without("errorRef")
		// The reference of the type the error had would name another failure.
		if ref := e.Get("errorRef"); js.Truthy(ref) && kind == e.Get("type") {
			known.Set("errorRef", ref)
		}
		return known.Assign(spec).Assign(platformLimit(code, body, configured)).Set("type", kind)
	}
	if kind == "403" {
		return withRefusal(e)
	}
	return e
}

// platformLimit is what differs when an account of LobeHub ran into a limit: the
// user cannot fix it, so the provider is to blame. The body keeps the provider
// of the run for whoever stores the error again without it.
func platformLimit(code string, body any, configured string) *js.Object {
	named := js.AsString(get(body, "provider"))
	if cmp.Or(configured, named) != "lobehub" || code != "InsufficientQuota" && code != "RateLimitExceeded" {
		return nil
	}
	fields := js.Obj()
	if named != "lobehub" {
		fields.Set("body", js.AsObject(body).Clone().Set("configuredProvider", configured))
	}
	if code == "InsufficientQuota" {
		fields.Set("attribution", "provider").Set("countAsFailure", true).Set("severity", "error")
	}
	return fields
}

func upstreamStatus(body any) any {
	for _, status := range []any{get(body, "status"), get(body, "statusCode"), get(body, "error", "status")} {
		if _, ok := status.(float64); ok {
			return status
		}
	}
	return js.Undefined
}

// withRefusal explains a bare 403: the model gateway turned the account away.
// The type stays, because clients pick a card from it.
func withRefusal(e *js.Object) *js.Object {
	t, code := loadStoredErrors(), ""
	switch reason := js.AsString(get(e.Get("body"), "reason")); {
	case reason == "not_onboarded":
		code = "OnboardingRequired"
	case reason != "":
		code = "UsageSecurityBlocked"
	case js.AsString(get(e.Get("body"), "tier")) != "" || t.planGate.Test(js.AsString(e.Get("message"))):
		code = "PlanModelNotIncluded"
	default:
		return e
	}
	_, spec := loadErrorCodes().spec(code)
	return e.Assign(js.Obj("attribution", spec.Get("attribution"), "category", spec.Get("category"), "code", code,
		"countAsFailure", spec.Get("countAsFailure"), "errorRef", t.refs.Get(code))).Assign(spec)
}

// withAgentFailure adds what is known about a failure of a local CLI agent.
func withAgentFailure(e *js.Object) *js.Object {
	t, body := loadStoredErrors(), js.AsObject(e.Get("body"))
	var known *js.Object
	local := include(t.agents, body.Get("agentType"))
	if local {
		if body, known = t.failure(e, body); known != nil {
			e = e.With("body", body)
		}
	}
	if known == nil {
		if kind := e.Get("type"); kind != agentError && (!local || kind != unnamedError) {
			return e
		}
		known = js.AsObject(t.kinds.Get("agent_failed"))
	}
	return e.Clone().Assign(js.AsObject(known.Get("spec"))).Set("type", agentError)
}

// failure classifies the failure and completes the body the chat explains it
// with. It returns nil when nothing tells the kind.
func (t storedErrorTables) failure(e, body *js.Object) (*js.Object, *js.Object) {
	details, limit := js.AsObject(body.Get("details")).Clone(), js.Obj()
	var help *js.Object
	kind := js.AsString(details.Get("kind"))
	if !t.kinds.Has(kind) {
		kind = js.AsString(body.Get("code"))
	}
	if !t.kinds.Has(kind) {
		var parts []string
		for _, part := range []any{e.Get("message"), body.Get("message"), body.Get("error"), body.Get("stderr")} {
			if text, ok := part.(string); ok {
				parts = append(parts, text)
			}
		}
		said := strings.Join(parts, "\n")
		if kind, limit = t.quota(said); kind == "" {
			kind = js.AsString(t.guides.Get(js.AsString(body.Get("code"))))
		}
		if kind == "" {
			kind = t.told(said)
			help = js.AsObject(get(t.help, kind, js.AsString(body.Get("agentType"))))
			if help != nil && said != "" {
				help = help.With("stderr", said)
			}
		}
	}
	known := js.AsObject(t.kinds.Get(kind))
	if known == nil {
		return nil, nil
	}
	guide, message := known.Get("guideCode"), body.Get("message")
	if _, ok := message.(string); !ok {
		message = e.Get("message")
	}
	body = help.Clone().Assign(body).Assign(js.Obj("code", coalesce(guide, body.Get("code"), kind),
		"details", details.Set("kind", kind), "message", coalesce(help.Get("message"), message)))
	if guide == "rate_limit" {
		body.Set("clearEchoedContent", true)
	}
	if limit.Len() > 0 && js.AsObject(body.Get("rateLimitInfo")) == nil {
		body.Set("rateLimitInfo", limit.Set("status", "rejected"))
	}
	return body, known
}

// told reads the words of a CLI that name the cause of a failure.
func (t storedErrorTables) told(text string) string {
	for _, f := range t.failures {
		if matchesAny(f.text, text) {
			return f.kind
		}
	}
	return ""
}

func matchesAny(patterns []*js.Regexp, text string) bool {
	return slices.ContainsFunc(patterns, func(p *js.Regexp) bool { return p.Test(text) })
}

// quota reads the words of a CLI whose user has used up a plan: the kind of the
// failure, and what the text tells about the limit.
func (t storedErrorTables) quota(text string) (kind string, limit *js.Object) {
	limit = js.Obj()
	if matchesAny(t.throttle, text) || !matchesAny(t.spent, text) {
		return "", limit
	}
	kind = "usage_limit"
	if matchesAny(t.remedy, text) || matchesAny(t.credit, text) && !matchesAny(t.reset, text) {
		kind = "credit_limit"
	}
	if i := slices.IndexFunc(t.windows, func(w quotaWindow) bool { return w.text.Test(text) }); i >= 0 {
		limit.Set("rateLimitType", t.windows[i].name)
	}
	// Credits do not come back with time.
	if found := t.resetAt.Find(text); kind == "usage_limit" && found != nil {
		if at := math.Floor(js.ParseDate(found.Groups[1]) / 1000); !math.IsNaN(at) && at != 0 {
			limit.Set("resetsAt", at)
		}
	}
	return kind, limit
}

// shownMessage is the message the chat shows for an error, or Undefined. It
// need not be text.
func shownMessage(err any) any {
	err = fieldsOf(err)
	message := get(err, "message")
	if message == "error" {
		message = js.Undefined
	}
	if kind := or(get(err, "type"), get(err, "errorType")); js.Truthy(kind) {
		message = or(message, js.String(kind))
	}
	return or(get(err, "body", "error", "message"), get(err, "body", "message"),
		get(err, "error", "error", "message"), get(err, "error", "message"), message)
}

// MessageError is the error the assistant message of a failed run gets. The
// error is the one of the run, stored or not.
func MessageError(err any) *js.Object {
	stored := StoredError(err, "")
	message := or(shownMessage(stored), shownMessage(err), errorString(err))
	return stored.With("body", coalesce(stored.Get("body"), js.Obj("message", message)), "message", message)
}

// errorString is String(error).
func errorString(err any) string {
	e, ok := err.(Exception)
	if !ok {
		return js.String(err)
	}
	name, message := js.AsString(e.Fields.Get("name")), js.AsString(e.Fields.Get("message"))
	if name == "" || message == "" {
		return name + message
	}
	return name + ": " + message
}

// ErrorText is the message of an error, or else the error as text.
func ErrorText(err any) string {
	return js.String(or(js.AsString(get(fieldsOf(err), "message")), errorString(err)))
}

// ThreadError is the error the metadata of a thread keeps, or nil for none.
func ThreadError(err any) *js.Object {
	if e, ok := err.(Exception); ok {
		return js.Obj("message", e.Fields.Get("message"), "name", e.Fields.Get("name"))
	}
	if !js.Truthy(err) {
		return nil
	}
	if fields := js.AsObject(err); fields.Has("message") {
		return fields
	}
	return js.Obj("message", js.String(err))
}
