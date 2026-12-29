package modelruntime

import (
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// Port of providers/githubCopilot.

const (
	copilotBase     = "https://api.githubcopilot.com"
	copilotMaxTools = 128
)

var copilotEditor = js.Obj(
	"Copilot-Integration-Id", "vscode-chat", "Editor-Plugin-Version", "LobeChat/1.0", "Editor-Version", "LobeChat/1.0",
)

func (c *conversion) copilot(payload *js.Object) (*Request, error) {
	if c.Route.APIKey == "" {
		return nil, &RefusedError{Type: "InvalidGithubCopilotToken", Message: "no Copilot token"}
	}
	if tools, _ := js.AsArray(payload.Get("tools")); len(tools) > copilotMaxTools {
		return nil, &RefusedError{Type: "ExceededToolLimit", Message: "Copilot takes no more than 128 tools"}
	}
	if account := js.Or(c.Route.AccountToken, c.Route.APIKey); js.Truthy(account) {
		c.Route.ChannelID = fingerprint("channel", "github-copilot-account", account)
	}
	c.base, c.Route.RouterID = copilotBase, ""
	request, err := c.copilotRequest(payload)
	if err, ok := err.(*RefusedError); ok {
		// Everything that fails before the answer goes through the vendor's error mapping.
		err.Type = "ProviderBizError"
	}
	return request, err
}

func (c *conversion) copilotRequest(payload *js.Object) (*Request, error) {
	model := js.AsString(payload.Get("model"))
	rest, stream := payload.With("stream", true), true
	if matchesPrefix(model, "o1", "o3", "o4") {
		rest, stream = pruneReasoning(payload).Set("stream", false), false
	}
	rest = rest.Without("model")
	r := &reading{
		provider: "githubcopilot", model: model, streaming: stream, endpoint: copilotBase, address: copilotBase,
		unreachable: unreachable, nested: onlyError, untimed: true, unobserved: true,
	}
	r.refuse = r.copilotFailure
	name := strings.ToLower(model)
	if strings.Contains(name, "claude") {
		return c.copilotClaude(r, rest, model, stream)
	}

	var headers headerSet
	headers.set("accept", "application/json")
	headers.set("content-type", "application/json")
	headers.set("authorization", "Bearer "+c.Route.APIKey)
	headers.setAll(copilotEditor)
	images := openAIRuntime{forceImageBase64: true}
	history, _ := js.AsArray(rest.Get("messages"))
	if isResponsesModel(model) || strings.Contains(name, "oswe") || payload.Get("apiMode") == "responses" {
		input, err := c.responsesInput(images, model, history, "", nil)
		if err != nil {
			return nil, err
		}
		body := rest.Without(
			"messages", "reasoning_effort", "tools", "reasoning", "max_tokens", "verbosity", "dropMismatchedThinking", "preserveThinking",
			"frequency_penalty", "presence_penalty", "top_p", "temperature", "apiMode",
		)
		if effort, reasoning := rest.Get("reasoning_effort"), rest.Get("reasoning"); js.Truthy(effort) || js.Truthy(reasoning) {
			next := js.AsObject(reasoning).Clone()
			if js.Truthy(effort) {
				next.Set("effort", effort)
			}
			body.Set("reasoning", next.Set("summary", "detailed"))
		}
		if limit := rest.Get("max_tokens"); js.Truthy(limit) {
			body.Set("max_output_tokens", limit)
		}
		text := js.Undefined
		if verbosity := rest.Get("verbosity"); js.Truthy(verbosity) {
			text = js.Obj("verbosity", verbosity)
		}
		body.Set("text", text).Set("input", input).Set("model", model).Set("stream", stream)
		if tools, ok := js.AsArray(rest.Get("tools")); ok {
			body.Set("tools", mapObjects(tools, func(tool *js.Object) *js.Object {
				return js.Obj("type", tool.Get("type")).Assign(js.AsObject(tool.Get("function")))
			}))
		}
		r.reasoningScope = c.signatureScope("reasoning", model, "responses")
		r.open = (*modelStream).openResponses
		return c.copilotSend(OpenAIClient, "/responses", headers, body, r), nil
	}

	messages, err := c.completionMessages(images, "", model, history)
	if err != nil {
		return nil, err
	}
	r.thoughtScope = c.signatureScope("thought_signature", model, "chat_completions")
	r.open = openAIChat(nil).open
	if !stream {
		r.open = (*modelStream).openWholeCopilot
	}
	body := rest.Without("apiMode", "dropMismatchedThinking", "preserveThinking").Set("messages", messages).Set("model", model).Set("stream", stream)
	return c.copilotSend(OpenAIClient, "/chat/completions", headers, body, r), nil
}

// openWholeCopilot reads the whole answer of an o-series model as if it were a
// stream, which fails for every answer but an empty one.
func (s *modelStream) openWholeCopilot(accept func()) {
	if s.body.status < 200 || s.body.status > 299 {
		panic(s.statusError(s.nested))
	}
	document := s.document()
	accept()
	if text, ok := document.(string); ok {
		if text != "" {
			throw("TypeError", "Cannot use 'in' operator to search for '_isFirstChunkError' in "+string([]rune(text)[0]))
		}
		return
	}
	s.fail(&ModelError{Name: "TypeError", Message: "stream is not async iterable"}, nil)
}

func (c *conversion) copilotSend(client Client, path string, headers headerSet, body *js.Object, r *reading) *Request {
	target := copilotBase + path
	return &Request{
		Client: client, Method: "POST", URL: target, Headers: headers, reading: r,
		Body: js.Stringify(c.Route.Rewrites.apply(target, body)),
	}
}

func (c *conversion) copilotClaude(r *reading, rest *js.Object, model string, stream bool) (*Request, error) {
	messages, _ := js.AsArray(rest.Get("messages"))
	// GPT and Claude share this vendor, so a conversation can hold signatures Claude refuses.
	messages = replayClaudeThinking(messages)
	body, err := c.defaultMessagesPayload(rest.With(
		"effort", resolveAnthropicEffort(model, rest.Get("effort"), rest.Get("reasoning_effort")),
		"messages", withAcceptedToolUseIDs(messages, model, model), "model", model,
	))
	if err != nil {
		return nil, err
	}
	metadata := js.Undefined
	if c.Options.User != "" {
		metadata = js.Obj("user_id", c.Options.User)
	}
	var headers headerSet
	headers.set("accept", "application/json")
	headers.set("content-type", "application/json")
	headers.set("x-api-key", c.Route.APIKey)
	headers.set("authorization", "Bearer "+c.Route.APIKey)
	headers.setAll(copilotEditor)
	headers.set("anthropic-version", "2023-06-01")
	headers.setAll(c.requestHeaders)
	if js.Truthy(rest.Get("dropMismatchedThinking")) && dropMismatched(body) {
		headers.set("anthropic-beta", c.withBetas("", betaHeader(c.requestHeaders), thinkingBindingBeta))
	}
	r.pricing = c.catalog().Pricing("githubcopilot", model)
	r.untimed, r.unreachable, r.open = false, unreachableMessages, (*modelStream).openMessages
	return c.copilotSend(AnthropicClient, "/v1/messages", headers, body.Set("stream", stream).Set("metadata", metadata), r), nil
}

// copilotFailure is mapError.
func (r *reading) copilotFailure(e *ModelError) *Failure {
	kind := "ProviderBizError"
	switch e.status {
	case 401:
		kind = "InvalidGithubCopilotToken"
	case 403:
		kind = "PermissionDenied"
	case 429:
		kind = "QuotaLimitReached"
	}
	return r.failure(e, kind, js.Obj("endpoint", copilotBase, "error", e.object(), "errorType", kind))
}
