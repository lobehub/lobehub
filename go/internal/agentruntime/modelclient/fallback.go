package modelclient

import (
	"context"
	"errors"
	"slices"
	"strings"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentruntime/engine"
	"github.com/lobehub/lobehub/go/internal/observe"
	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

// Port of RouterRuntime: trying the other channels of a model.

// hearing are the api types that take audio as it is.
var hearing = []string{"google", "openai", "vertexai", "xiaomimimo"}

// routes are the channels for a request, in order.
func routes(request *engine.Request) []*agentruntimev1.ModelRoute {
	all := []*agentruntimev1.ModelRoute{request.Route}
	// The other routes belong to the model of the turn, not to another one that
	// writes its summaries.
	if request.Route == request.Start.GetRoute() {
		all = append(all, request.Start.GetFallbacks()...)
	}
	if len(all) == 1 || !hasAudio(request.Payload) {
		return all
	}
	able := slices.DeleteFunc(slices.Clone(all), func(r *agentruntimev1.ModelRoute) bool { return !slices.Contains(hearing, r.GetApiType()) })
	if len(able) == 0 {
		return all[:1]
	}
	return able
}

func hasAudio(payload *js.Object) bool {
	messages, _ := js.AsArray(payload.Get("messages"))
	return slices.ContainsFunc(messages, func(message any) bool {
		parts, _ := js.AsArray(js.AsObject(message).Get("content"))
		return slices.ContainsFunc(parts, func(part any) bool { return js.AsObject(part).Get("type") == "audio_url" })
	})
}

// fallThrough tries the channels until one takes the request. After the first
// event nothing can be taken back, so the completion ends the search.
func (u *Upstream) fallThrough(ctx context.Context, request *engine.Request, emit func(modelruntime.Event) error) (*modelruntime.Completion, error) {
	all := routes(request)
	for i, route := range all {
		ch, err := u.prepare(ctx, request, route)
		var completion *modelruntime.Completion
		if err == nil {
			completion, err = u.watched(ctx, request, ch, emit)
		}
		if err == nil || completion != nil || ctx.Err() != nil || i == len(all)-1 || !another(err) {
			return completion, err
		}
		u.Log.Warn("a model channel failed, trying the next", observe.OperationID, request.Turn, "llmCall", request.LLMCall, "channel", route.GetChannelId(), "error", modelruntime.Brief(err))
	}
	return nil, errors.New("the turn has no route")
}

// another says whether an error may be the channel's alone.
func another(err error) bool {
	var failure *modelruntime.Failure
	if errors.As(err, &failure) {
		return !stopsFallback(failure)
	}
	var refused *modelruntime.RefusedError
	if errors.As(err, &refused) {
		// A runtime that cannot even be made ends the search in TypeScript.
		return !strings.HasPrefix(refused.Type, "Invalid") && !stopsFallback(&modelruntime.Failure{Type: refused.Type, Detail: js.Obj("errorType", refused.Type, "message", refused.Message)})
	}
	return false
}

// decided are the error types whose name alone answers: true for another try.
var decided = map[string]bool{
	"ExceededContextWindow": false, "InvalidRequestFormat": false, "RequestBodyTooLarge": false, "InputFileTooLarge": false, "ModelOutputLimitReached": false,
	"ProviderNoImageGenerated": false, "ProviderContentPolicyViolation": false,
	"ExceededImageLimit": true, "RemoteMediaDownloadFailed": true, "RemoteMediaDownloadTimeout": true, "ProviderStreamInterrupted": true,
	responseTimeout: true,
}

var (
	channelStatuses = []float64{401, 403, 404, 408, 409, 423, 425, 429}
	channelCodes    = []string{
		"accountdeactivated", "deploymentnotfound", "invalid_api_key", "invalidapikey", "invalidproviderapikey", "insufficient_quota",
		"insufficientquota", "model_not_found", "quota_exceeded", "rate_limit_exceeded",
	}
	requestCodes = []string{
		"context_length_exceeded", "invalid_request_error", "invalid_schema", "invalid_type", "invalid_value", "json_schema_validation_error", "string_above_max_length",
	}
	channelWords = []string{
		"api key", "billing", "capacity", "deploymentnotfound", "forbidden", "insufficient quota", "invalid api key", "invalidapikey", "invalidproviderapikey",
		"model not found", "overloaded", "permission denied", "quota", "rate limit", "temporarily unavailable", "timeout", "timed out", "too many requests", "unauthorized",
	}
	requestWords = []string{
		"assistant message prefill", "conversation must end with a user message", "context length exceeded", "context_length_exceeded", "does not support parameter",
		"expected a string", "failed to decode image data", "image_decode_failed", "invalid image data", "invalid image or video input",
		"the image format could not be determined", "unable to process input image", "input is too long", "input tokens exceed", "invalid input", "invalid request",
		"invalid schema", "invalid type for", "maximum allowed number of input tokens", "maximum context length", "maximum input length", "messages with role",
		"missing required parameter", "prompt is too long", "request body too large", "request too large for model", "response_format", "schema validation error",
		"string_above_max_length", "tool_choice", "tool_calls", "too many input tokens", "unsupported parameter", "unrecognized request argument",
	}
)

// stopsFallback is shouldStopFallbackForError: the request itself is at fault.
func stopsFallback(failure *modelruntime.Failure) bool {
	if again, known := decided[js.AsString(failure.Detail.Get("errorType"))]; known {
		return !again
	}
	if modelruntime.BlockedByFilter(failure.Detail) {
		return true
	}
	var texts []string
	statuses := false
	var walk func(key string, value any, depth int, silent bool)
	walk = func(key string, value any, depth int, silent bool) {
		if key = strings.ToLower(key); key == "status" || key == "statuscode" || key == "httpstatuscode" {
			if n, ok := value.(float64); ok && slices.Contains(channelStatuses, n) {
				statuses = true
			}
		}
		if depth > 4 {
			return
		}
		if list, ok := js.AsArray(value); ok {
			for _, item := range list {
				walk("", item, depth+1, silent)
			}
			return
		}
		if object := js.AsObject(value); object != nil {
			for key, nested := range object.All() {
				walk(key, nested, depth+1, silent || key == "stack" || key == "headers")
			}
			return
		}
		if !silent && value != nil && value != js.Undefined {
			texts = append(texts, js.ToLower(js.ToString(value)))
		}
	}
	walk("", failure.Detail, 0, false)
	if failure.Type == "" {
		texts = []string{js.ToLower(failure.Name), js.ToLower(failure.Message)}
	}
	either := func(list []string) bool {
		return slices.ContainsFunc(texts, func(text string) bool { return slices.Contains(list, text) })
	}
	combined := strings.Join(texts, "\n")
	within := func(list []string) bool {
		return slices.ContainsFunc(list, func(word string) bool { return strings.Contains(combined, word) })
	}
	switch {
	case statuses, either(channelCodes):
		return false
	case either(requestCodes):
		return true
	}
	return !within(channelWords) && within(requestWords)
}
