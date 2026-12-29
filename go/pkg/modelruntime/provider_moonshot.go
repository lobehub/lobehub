package modelruntime

import (
	"errors"
	"math"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// Port of providers/moonshot.

type kimiModel struct {
	major, minor int // minor is -1 when the id has none
	variant      string
}

var kimiPattern = regexp.MustCompile(`^kimi-k(\d+)(?:\.(\d+))?(?:-([a-z][a-z0-9]*(?:-[a-z0-9]+)*))?(?:\b|[-.:])`)

func parseKimi(model string) *kimiModel {
	match := kimiPattern.FindStringSubmatch(strings.TrimPrefix(normalizeModelID(model), "moonshotai/"))
	if match == nil {
		return nil
	}
	m := &kimiModel{minor: -1, variant: match[3]}
	m.major, _ = strconv.Atoi(match[1])
	if n := len(match[2]); n == 1 || n == 2 {
		m.minor, _ = strconv.Atoi(match[2])
	}
	return m
}

func (m *kimiModel) is(variant string) bool {
	return m.variant == variant || strings.HasPrefix(m.variant, variant+"-")
}

// takesEffort is K3 and later: reasoning_effort in place of thinking.
func (m *kimiModel) takesEffort() bool { return m != nil && m.major >= 3 }

func (m *kimiModel) alwaysThinks() bool {
	return m != nil && (m.major >= 3 || m.major == 2 && (m.is("thinking") || m.is("code") && m.minor >= 7))
}

func (m *kimiModel) togglesThinking() bool {
	return m != nil && !m.alwaysThinks() && m.major == 2 && m.minor >= 0
}

// KimiReplaysReasoning reports a model that must always get its reasoning back.
func KimiReplaysReasoning(model string) bool {
	m := parseKimi(model)
	return m != nil && (m.major >= 3 || m.major == 2 && m.is("code") && m.minor >= 7)
}

func (m *kimiModel) keepsThinking() bool { return m != nil && m.major == 2 && m.minor == 6 }

var (
	moonshotOpenAI = openAIRuntime{
		baseURL: "https://api.moonshot.cn/v1", payload: moonshotPayload, forceImageBase64: true, cacheKeyPrefix: "kimi-",
	}
	moonshotAnthropic = messagesRuntime{
		baseURL: "https://api.moonshot.cn/anthropic", payload: moonshotMessagesPayload,
	}
)

func moonshotTools(tools, search any) any {
	if !js.Truthy(search) {
		return tools
	}
	return appendTools(tools, js.Obj("function", js.Obj("name", "$web_search"), "type", "builtin_function"))
}

// unsignedReasoning is reasoning another vendor did not sign.
func unsignedReasoning(reasoning *js.Object) bool {
	return js.Truthy(reasoning.Get("content")) && !js.Truthy(reasoning.Get("signature"))
}

func kimiEffort(value any) any {
	if value == "low" || value == "high" || value == "max" {
		return value
	}
	return js.Undefined
}

// setKimiSampling sets the only values K2 thinking models accept.
func setKimiSampling(body *js.Object, thinks bool) {
	temperature := 0.6
	if thinks {
		temperature = 1
	}
	body.Set("temperature", temperature).Set("top_p", 0.95)
}

func moonshotPayload(_ *conversion, payload *js.Object) (*js.Object, error) {
	model := payload.Get("model")
	kimi := parseKimi(js.AsString(model))
	disabled := js.AsObject(payload.Get("thinking")).Get("type") == "disabled"
	thinks := kimi.alwaysThinks() || kimi.togglesThinking() && !disabled
	history, _ := js.AsArray(payload.Get("messages"))
	messages := mapObjects(history, func(message *js.Object) *js.Object {
		if message.Get("role") != "assistant" {
			return message
		}
		rest := message.Without("reasoning")
		if content := message.Get("content"); js.Nullish(content) || content == "" {
			rest.Set("content", " ")
		}
		if reasoning := js.AsObject(message.Get("reasoning")); unsignedReasoning(reasoning) {
			rest.Set("reasoning_content", reasoning.Get("content"))
		} else if thinks {
			rest.Set("reasoning_content", "")
		}
		return rest
	})
	tools := moonshotTools(payload.Get("tools"), payload.Get("enabledSearch"))
	if list, _ := js.AsArray(tools); len(list) == 0 {
		tools = js.Undefined
	}
	rest := payload.Without("enabledSearch", "messages", "model", "temperature", "thinking", "tools")
	stream := defaultStream(payload)

	if kimi.takesEffort() {
		body := rest.Without("frequency_penalty", "max_tokens", "presence_penalty", "reasoning_effort", "top_p")
		if effort := kimiEffort(payload.Get("reasoning_effort")); !js.IsUndefined(effort) {
			body.Set("reasoning_effort", effort)
		}
		if limit := payload.Get("max_tokens"); !js.IsUndefined(limit) {
			body.Set("max_completion_tokens", limit)
		}
		return body.Set("messages", messages).Set("model", model).Set("stream", stream).Set("tools", tools), nil
	}
	if kimi.togglesThinking() || kimi.alwaysThinks() {
		thinking := js.Obj("type", "disabled")
		if thinks {
			thinking = js.Obj("type", "enabled")
			if js.Truthy(payload.Get("preserveThinking")) && kimi.keepsThinking() {
				thinking.Set("keep", "all")
			}
		}
		setKimiSampling(rest, thinks)
		return rest.Set("frequency_penalty", 0.0).Set("messages", messages).Set("model", model).
			Set("presence_penalty", 0.0).Set("stream", stream).Set("thinking", thinking).Set("tools", tools), nil
	}
	temperature := payload.Get("temperature")
	if n, ok := temperature.(float64); ok {
		temperature = n / 2
	} else if temperature == nil {
		temperature = 0.0
	}
	return rest.Set("messages", messages).Set("model", model).Set("stream", stream).
		Set("temperature", temperature).Set("tools", tools), nil
}

const kimiVideoLimit = 100 * megabyte

// inlineVideos downloads remote videos, which Kimi's Messages endpoint refuses.
// Each may have what those before it left of the limit. So a conversion asks for
// one at a time, and stops at the first that it does not have yet.
func (c *conversion) inlineVideos(messages []any) ([]any, error) {
	left := kimiVideoLimit
	out := slices.Clone(messages)
	for i, item := range messages {
		message := js.AsObject(item)
		parts, _ := js.AsArray(message.Get("content"))
		var next []any
		for j, item := range parts {
			part := js.AsObject(item)
			uri := js.AsString(js.AsObject(part.Get("video_url")).Get("url"))
			if _, _, inline := splitDataURI(uri); part.Get("type") != "video_url" || inline || !isURL(uri) {
				continue
			}
			if left <= 0 {
				return nil, tooLarge(kimiVideoLimit)
			}
			source, err := c.download(uri, Need{Use: Content, Limit: left, Within: videoTime})
			var refused *RefusedError
			switch {
			case errors.As(err, &refused) && refused.Type == inputTooLarge:
				return nil, tooLarge(kimiVideoLimit)
			case err != nil:
				return nil, err
			case source == nil:
				return nil, &MissingError{Inputs: c.missing}
			}
			encoded := dataURI(FileType(source.MIME, source.Data), source.Data)
			left -= (len(source.Data) + 2) / 3 * 4 * 3 / 4
			if next == nil {
				next = slices.Clone(parts)
			}
			next[j] = part.With("video_url", js.Obj("url", encoded))
		}
		if next != nil {
			out[i] = message.With("content", next)
		}
	}
	return out, nil
}

func kimiThinking(given *js.Object, limit any) *js.Object {
	budget, _ := given.Get("budget_tokens").(float64)
	if budget == 0 {
		budget = 1024
	} else if most, ok := limit.(float64); ok {
		budget = math.Min(budget, most-1)
	}
	return js.Obj("budget_tokens", budget, "type", "enabled")
}

func moonshotMessagesPayload(c *conversion, payload *js.Object) (*js.Object, error) {
	model := js.AsString(payload.Get("model"))
	kimi := parseKimi(model)
	given := js.AsObject(payload.Get("thinking"))
	thinks := kimi.alwaysThinks() || kimi.togglesThinking() && given.Get("type") != "disabled"
	limit := payload.Get("max_tokens")
	if js.Nullish(limit) {
		limit = c.catalog().AnyMaxOutput("moonshot", model)
	}
	if js.Nullish(limit) {
		limit = 8192.0
	}
	history, _ := js.AsArray(payload.Get("messages"))
	history, err := c.inlineVideos(history)
	if err != nil {
		return nil, err
	}
	body, err := c.defaultMessagesPayload(payload.With(
		"enabledSearch", false, "max_tokens", limit, "messages", replayThinkingBlocks(history, unsignedReasoning, thinks, true),
	))
	if err != nil {
		return nil, err
	}
	body.Set("tools", moonshotTools(body.Get("tools"), payload.Get("enabledSearch")))
	if kimi.takesEffort() {
		body = body.Without("temperature", "top_p")
		if effort := kimiEffort(payload.Get("reasoning_effort")); !js.IsUndefined(effort) {
			body.Set("output_config", js.Obj("effort", effort))
		}
		return body, nil
	}
	if !kimi.togglesThinking() && !kimi.alwaysThinks() {
		return body, nil
	}
	setKimiSampling(body, thinks)
	if !thinks {
		return body.Set("thinking", js.Obj("type", "disabled")), nil
	}
	thinking := kimiThinking(given, limit)
	if js.Truthy(payload.Get("preserveThinking")) && kimi.keepsThinking() {
		thinking.Set("keep", "all")
	}
	return body.Set("thinking", thinking), nil
}
