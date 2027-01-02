package modelruntime

import (
	"math"
	"regexp"
	"strings"
	"time"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// Port of core/streams: the stages between a vendor's chunks and the events
// the engine works with.

// Event is one normalized event of a model stream.
type Event struct {
	// Type is text, reasoning, tool_calls, usage, stop, error and so on, as in
	// LobeHub's ModelStreamEvent.
	Type string
	// ID is the vendor's response id, "undefined" when it sent none.
	ID   string
	Data any
}

// Written is how many characters of output the event brings, infinite for an
// image.
func (e Event) Written() float64 {
	switch e.Type {
	case "text", "reasoning":
		return float64(js.Units(js.AsString(e.Data)))
	case "content_part", "reasoning_part":
		part := js.AsObject(e.Data)
		if part.Get("partType") == "image" {
			return math.Inf(1)
		}
		return float64(js.Units(js.AsString(part.Get("content"))))
	case "base64_image":
		return math.Inf(1)
	case "tool_calls":
		size := 0.0
		calls, _ := js.AsArray(e.Data)
		for _, call := range calls {
			size += float64(js.Units(js.AsString(js.AsObject(js.AsObject(call).Get("function")).Get("arguments"))))
		}
		return size
	}
	return 0
}

// Writes is whether the event brings output. A tool call shows as soon as it has
// a name, before it has any arguments.
func (e Event) Writes() bool {
	if e.Type == "tool_calls" {
		calls, _ := js.AsArray(e.Data)
		return len(calls) > 0
	}
	return e.Written() > 0
}

// reading is what the reader of a response needs to know about its request.
type reading struct {
	provider, model string
	// upstream is the model as the request names it to Google, which can be another
	// name. It is not for events and errors: they say model.
	upstream string
	// price is nil for a runtime that never says what a call costs.
	price *Price
	// cacheTTL is the cache lifetime the request asked for.
	cacheTTL     string
	includeUsage bool
	// streaming is false when the request asked for one JSON document.
	streaming                    bool
	reasoningScope, thoughtScope stateScope
	// endpoint is the channel's address as shown in an error.
	endpoint string
	// address is the same address in full, deployment the name an Azure model goes by.
	address    string
	deployment any
	// unnamed keeps provider and model out of what the reader reports.
	unnamed bool
	// region is where an AWS model runs.
	region string
	// untimed is for a runtime that does not measure the stream, unobserved for
	// one whose diagnostics do not look at the chunks.
	untimed, unobserved bool
	// invalidKeyType and bizErrorType replace the usual error types.
	invalidKeyType, bizErrorType string
	// classifyStream names an error in the stream the vendor's own way.
	classifyStream func(*js.Object) string
	// nested takes the error out of an error document.
	nested func(any) any
	// bareErrors wraps a JSON error that came without one.
	bareErrors bool
	// imageLinks says that the upstream has to download images of the request.
	imageLinks bool
	// open reads the response. Once it calls accept, errors end a stream
	// instead of refusing the call.
	open func(s *modelStream, accept func())
	// refuse classifies an error of the call itself.
	refuse func(*ModelError) *Failure
	// unreachable is the vendor SDK's error for a request without a response.
	unreachable func(error) *ModelError
}

func (r *reading) named(value string) any {
	if r.unnamed {
		return js.Undefined
	}
	return value
}

// modelStream is the StreamContext of one response and where its events go.
type modelStream struct {
	*reading
	body      *response
	options   ReadOptions
	emit      func(Event) error
	completed *Completion

	// needsEnd reports a response that stops without a final event.
	needsEnd bool
	ended    bool
	id       string
	index    int
	tools    map[string]any
	// usage is what the response reported so far, citations its sources.
	usage     *js.Object
	citations []any
	grounded  bool
	reasoned  bool
	lastTool  *responseTool
	// thinkingBlocks are the ones a Claude reply opened, redacted ones included.
	thinkingBlocks int
	// refused are the parts of a response whose refusal arrived in deltas.
	refused       map[string]bool
	responseTools map[any]responseTool
	// timed is false for vendors whose speed LobeHub does not measure by chunk.
	enableStreaming                      bool
	measured                             bool
	outputStartedAt, outputEndedAt       time.Time
	thinkingInContent, returnedCitations bool

	// stop is why nothing more may be emitted.
	stop error
}

// send passes events through the speed, callback and output stages.
func (s *modelStream) send(events ...Event) {
	for _, event := range events {
		s.deliver(event)
		if s.measured {
			if speed, ok := s.speed(event); ok {
				s.deliver(speed)
			}
		}
	}
}

func (s *modelStream) deliver(event Event) {
	if s.stop != nil {
		return
	}
	switch event.Type {
	case "stop", "usage", "error":
		s.ended = true
	}
	if s.stop = s.emit(event); s.stop == nil {
		s.completed.add(event)
	}
}

func effectiveOutput(event Event) bool {
	switch event.Type {
	case "base64_image", "reasoning", "text":
		return js.Truthy(event.Data)
	case "content_part", "reasoning_part":
		return js.Truthy(maybe(event.Data, "content"))
	case "tool_calls":
		calls, _ := js.AsArray(event.Data)
		for _, call := range calls {
			if js.Truthy(path(call, "function", "name")) || js.Truthy(path(call, "function", "arguments")) {
				return true
			}
		}
	}
	return false
}

// speed is tokenSpeedStage: the measurements that follow a usage event.
func (s *modelStream) speed(event Event) (Event, bool) {
	if effectiveOutput(event) {
		now := s.options.now()
		if s.outputStartedAt.IsZero() {
			s.outputStartedAt = now
		}
		s.outputEndedAt = now
	}
	if event.Type != "usage" || s.outputStartedAt.IsZero() {
		return Event{}, false
	}
	tokens := js.ToNumber(js.Coalesce(maybe(event.Data, "totalOutputTokens"), 0.0))
	since := func(a, b time.Time) float64 { return float64(b.UnixMilli() - a.UnixMilli()) }
	duration := since(s.outputStartedAt, s.outputEndedAt)
	data := js.Obj("duration", js.Undefined, "latency", since(s.options.StartedAt, s.options.now()), "tps", js.Undefined, "ttft", js.Undefined)
	if s.enableStreaming {
		data.Set("duration", duration).Set("ttft", since(s.options.StartedAt, s.outputStartedAt))
		if duration > 0 && tokens > 1 {
			data.Set("tps", tokens/duration*1000)
		}
	}
	return Event{Type: "speed", ID: "output_speed", Data: data}, true
}

// finish is modelEventStage's flush.
func (s *modelStream) finish() {
	if !s.needsEnd || s.ended {
		return
	}
	id := s.id
	if id == "" {
		id = "stream_end"
	}
	s.deliver(Event{Type: "error", ID: id, Data: js.Obj(
		"body", js.Obj("name", "Stream parsing error", "reason", "unexpected_end"),
		"message", "Stream ended unexpectedly",
		"name", "Stream parsing error",
		"type", "ProviderStreamInterrupted",
	)})
}

func (s *modelStream) toolID(name any, index any) string {
	return js.ToString(js.Or(name, "unknown_tool_call")) + "_" + js.ToString(index) + "_" + s.options.newID()
}

var (
	jsonPosition = regexp.MustCompile(`(?i)JSON at position`)
	position     = regexp.MustCompile(`(?i)position` + jsSpace + `+(\d+)`)
	disconnected = regexp.MustCompile(`(?i)ECONNRESET|EPIPE|ETIMEDOUT|socket hang up|other side closed|premature close|UND_ERR_SOCKET|UND_ERR_BODY_TIMEOUT`)
)

func matchesDisconnectText(value any) bool {
	text, ok := value.(string)
	return ok && (text == "terminated" || disconnected.MatchString(text))
}

func isUpstreamStreamDisconnect(e *ModelError) bool {
	if e == nil {
		return false
	}
	if matchesDisconnectText(e.Message) || matchesDisconnectText(e.code) {
		return true
	}
	if e.Cause != nil {
		if matchesDisconnectText(e.Cause.Message) || matchesDisconnectText(e.Cause.code) {
			return true
		}
	}
	return false
}

func isUpstreamStreamDisconnectValue(raw any) bool {
	obj := js.AsObject(raw)
	if obj == nil {
		return false
	}
	if matchesDisconnectText(obj.Get("message")) ||
		matchesDisconnectText(obj.Get("code")) ||
		matchesDisconnectText(obj.Get("causeMessage")) {
		return true
	}
	if cause := js.AsObject(obj.Get("cause")); cause != nil {
		if matchesDisconnectText(cause.Get("message")) || matchesDisconnectText(cause.Get("code")) {
			return true
		}
	}
	return false
}

// midStreamUpstreamInterruptionMessages mirrors MID_STREAM_UPSTREAM_INTERRUPTION_MESSAGES
// in packages/model-runtime/src/core/streams/protocol.ts. Keeping these scoped to
// mid-stream paths avoids reclassifying pre-stream ProviderBizError residuals.
var midStreamUpstreamInterruptionMessages = []string{
	"The request failed before the response finished",
	"Upstream request failed",
}

func isMidStreamUpstreamInterruptionMessage(message string) bool {
	for _, pattern := range midStreamUpstreamInterruptionMessages {
		if strings.Contains(message, pattern) {
			return true
		}
	}
	return false
}

// ClassifyMidStreamError mirrors the fallback classification in
// RouterRuntime/chatAttempt.ts (`classifiedStreamErrorType`): disconnect
// detection, non-fallback error pattern matching, and mid-stream upstream
// failure wordings. Returns "" when no specific code applies.
func ClassifyMidStreamError(raw any, message, provider string) string {
	if isUpstreamStreamDisconnectValue(raw) || matchesDisconnectText(message) {
		return "ProviderStreamInterrupted"
	}
	if message != "" {
		if matched := matchError("", message, provider, ""); matched != "" {
			if !errorCodes().fallbackCodes[matched] {
				return matched
			}
		}
		if isMidStreamUpstreamInterruptionMessage(message) {
			return "ProviderStreamInterrupted"
		}
	}
	return ""
}

// midStreamErrorType mirrors resolveMidStreamErrorType in
// packages/model-runtime/src/core/streams/protocol.ts.
func midStreamErrorType(e *ModelError, message, provider string) string {
	if isUpstreamStreamDisconnect(e) {
		return "ProviderStreamInterrupted"
	}
	if message == "" && e != nil {
		message = e.Message
	}
	if message != "" {
		if matched := matchError("", message, provider, ""); matched != "" {
			if matched == "ProviderStreamInterrupted" {
				return "ProviderStreamInterrupted"
			}
			if !errorCodes().fallbackCodes[matched] {
				return "ProviderBizError"
			}
		}
		if isMidStreamUpstreamInterruptionMessage(message) {
			return "ProviderStreamInterrupted"
		}
	}
	return "ProviderBizError"
}

func (e *ModelError) parsePosition() any {
	if e == nil || e.Name != "SyntaxError" && !jsonPosition.MatchString(e.Message) {
		return js.Undefined
	}
	if m := position.FindStringSubmatch(e.Message); m != nil {
		return js.ToNumber(m[1])
	}
	return js.Undefined
}

// upstreamDisconnect is isUpstreamDisconnect: the connection was lost while the
// response was read.
func (e *ModelError) upstreamDisconnect() bool {
	return isUpstreamStreamDisconnect(e)
}

// streamFailure is buildStreamErrorPayload and firstErrorStage: the chunk that
// stands for an error thrown while the response was read.
func (s *modelStream) streamFailure(e *ModelError, classify func(*js.Object) string) *js.Object {
	data := js.Obj("message", e.Message)
	quota := QuotaCode(js.Obj("code", e.code, "error", e.body))
	if quota != "" {
		data.Set("code", quota)
	}
	if s.provider != "" {
		data.Set("provider", s.provider)
	}
	if s.model != "" {
		data.Set("model", s.model)
	}
	if e.Cause != nil {
		data.Set("causeName", e.Cause.Name).Set("causeMessage", e.Cause.Message)
	}
	at := e.parsePosition()
	if js.IsUndefined(at) {
		at = e.Cause.parsePosition()
	}
	if !js.IsUndefined(at) {
		data.Set("parsePosition", at)
	}
	kind := ""
	if quota != "" {
		kind = "InsufficientQuota"
	} else if classify != nil {
		kind = classify(data)
	}
	if kind == "" {
		kind = midStreamErrorType(e, e.Message, s.provider)
	}
	return data.Set("errorType", kind)
}

// aborted ends the stream for an error that says the request was given up.
func (s *modelStream) aborted(e *ModelError) bool {
	if e.Name != "AbortError" && !strings.Contains(e.Message, "aborted") && !strings.Contains(e.Message, "cancelled") {
		return false
	}
	s.deliver(Event{Type: "stop", ID: s.id, Data: "abort"})
	return true
}

// fail sends the chunk an error thrown while reading becomes.
func (s *modelStream) fail(e *ModelError, classify func(*js.Object) string) {
	if s.aborted(e) {
		return
	}
	s.send(firstChunkError(s.streamFailure(e, classify)))
}

// reportedCost is readProviderReportedCost: what an aggregator says it charged.
func reportedCost(chunk any) any {
	cost := func(value any) any {
		if text, ok := value.(string); ok && js.Trim(text) != "" {
			value = js.ToNumber(text)
		}
		if n, ok := finite(value); ok && n >= 0 {
			return n
		}
		return js.Undefined
	}
	record := js.AsObject(chunk)
	for _, source := range []any{record, record.Get("message"), record.Get("response")} {
		found := cost(path(source, "usage", "cost"))
		if js.IsUndefined(found) {
			found = cost(path(source, "provider_metadata", "gateway", "cost"))
		}
		if !js.IsUndefined(found) {
			return found
		}
	}
	return js.Undefined
}

func (s *modelStream) recordCost(chunk any) {
	if cost := reportedCost(chunk); !js.IsUndefined(cost) {
		s.completed.ReportedCost = cost
	}
}

func scopedState(signature any, scope stateScope) any {
	if !js.Truthy(signature) || scope.channel == "" {
		return js.Undefined
	}
	return scopedSignature + scope.kind + ":" + scope.fingerprint() + ":" + js.ToString(signature)
}

func isNaN(value any) bool { n, ok := value.(float64); return ok && math.IsNaN(n) }

func textEvent(kind string, id any, data any) Event {
	return Event{Type: kind, ID: js.ToString(id), Data: data}
}

func joinText(list []any) string {
	var b strings.Builder
	for _, item := range list {
		if !js.Nullish(item) {
			b.WriteString(js.ToString(item))
		}
	}
	return b.String()
}
