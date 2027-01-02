package modelruntime

import (
	"slices"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// Port of providers/{chatGPT,kimiCodingPlan}.

func (c *conversion) randomID() string {
	if c.Options.SessionID == "" {
		c.lack("options.sessionId")
	}
	return c.Options.SessionID
}

const chatGPTBase = "https://chatgpt.com/backend-api/codex"

func (c *conversion) chatGPT(payload, plan *js.Object) (*Request, error) {
	account := js.AsString(c.option("chatgptAccountId"))
	if account != "" && c.Route.ChannelID == "" {
		c.Route.ChannelID = fingerprint("channel", "chatgpt-account", account)
	}
	return c.openAI(openAIRuntime{
		baseURL: chatGPTBase, useResponses: true, plainClient: true,
		client: func(c *conversion, configured *js.Object) *js.Object {
			if c.Version == "" {
				c.lack("version")
			}
			headers := configured.Clone()
			if account != "" {
				headers.Set("ChatGPT-Account-Id", account)
			}
			return headers.Set("User-Agent", "LobeHub/"+c.Version).Set("originator", "lobehub").
				Set("session-id", c.randomID()).Set("version", c.Version)
		},
		responses: func(c *conversion, payload *js.Object) *js.Object {
			return openAIResponsesPayload(c, payload).Without("service_tier").
				Set("include", []any{"reasoning.encrypted_content"}).Set("max_tokens", js.Undefined)
		},
		responsesAnchoring: func(_ *conversion, _, model string) string {
			if anchorsGPTTools(model) {
				return additionalTools
			}
			return ""
		},
		prepare: func(body *js.Object) (*js.Object, *js.Object) { return c.codexRequest(body) },
	}, payload, plan)
}

// codexRequest is prepareRequest: the Codex backend's own form of a Responses body.
func (c *conversion) codexRequest(body *js.Object) (*js.Object, *js.Object) {
	model := js.AsString(body.Get("model"))
	reasoning := js.AsObject(body.Get("reasoning"))
	if !strings.HasPrefix(model, "gpt-5.6-") {
		if reasoning = reasoning.Without("mode"); reasoning.Len() == 0 {
			reasoning = nil
		}
	}
	body = body.Without("safety_identifier")
	headers := js.Obj()
	// The backend caches by session, so the key of the cached prefix names it.
	if key := body.Get("prompt_cache_key"); js.Truthy(key) {
		headers.Set("session-id", key)
	}
	if !slices.Contains([]string{"gpt-5.6-luna", "gpt-5.6-sol", "gpt-5.6-terra"}, model) {
		if reasoning != nil {
			body.Set("reasoning", reasoning)
		}
		return body, headers
	}
	// These models take their tools and instructions as part of the input.
	input, isList := js.AsArray(body.Get("input"))
	tools, _ := js.AsArray(body.Get("tools"))
	next := []any{}
	declared := slices.ContainsFunc(input, func(item any) bool { return js.AsObject(item).Get("type") == additionalTools })
	if len(tools) > 0 || !isList || !declared {
		next = append(next, js.Obj("role", "developer", "tools", js.Or(body.Get("tools"), []any{}), "type", additionalTools))
	}
	if text, _ := body.Get("instructions").(string); text != "" {
		next = append(next, js.Obj("content", []any{js.Obj("text", text, "type", "input_text")}, "role", "developer", "type", "message"))
	}
	choice := js.Or(body.Get("tool_choice"), "auto")
	body = body.Without("input", "instructions", "parallel_tool_calls", "reasoning", "tool_choice", "tools").
		Set("input", append(next, input...)).Set("parallel_tool_calls", false).
		Set("reasoning", reasoning.Clone().Set("context", "all_turns")).Set("tool_choice", choice)
	return body, headers.Set("x-openai-internal-codex-responses-lite", "true")
}

var kimiPlan = messagesRuntime{baseURL: "https://api.kimi.com/coding", lobeClient: true, payload: kimiPlanPayload}

func kimiPlanPayload(c *conversion, payload *js.Object) (*js.Object, error) {
	model := js.AsString(payload.Get("model"))
	k25, always := model == "kimi-k2.5" || model == "k2p5", strings.HasPrefix(model, "kimi-k2-thinking")
	given := js.AsObject(payload.Get("thinking"))
	thinks := always || k25 && given.Get("type") != "disabled"
	limit := payload.Get("max_tokens")
	if js.Nullish(limit) {
		switch {
		case k25:
			limit = 32_768.0
		case model == "kimi-k2-thinking":
			limit = 65_536.0
		default:
			limit = 8192.0
		}
	}
	history, _ := js.AsArray(payload.Get("messages"))
	body, err := c.defaultMessagesPayload(payload.With(
		"max_tokens", limit, "messages", replayThinkingBlocks(history, unsignedReasoning, thinks, true),
	))
	if err != nil || !k25 && !always {
		return body, err
	}
	setKimiSampling(body, thinks)
	if !thinks {
		return body.Set("thinking", js.Obj("type", "disabled")), nil
	}
	return body.Set("thinking", kimiThinking(given, limit)), nil
}
