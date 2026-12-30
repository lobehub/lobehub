package contextengine

import (
	"slices"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

// Port of packages/mecha/src/modelParams for a run whose model facts were read
// when it started.

// ModelParams decides what a model gets and may be given. request has the agent
// (`chatConfig`, `preserveThinkingOverride`, `subAgentChatConfigOverride`),
// `model`, `provider`, `mediaCapabilities` and `searchDecision`. facts is
// `modelFacts` of the run: the cards, the user's own row and the reasoning
// config. The result has the names Input and the call payload use.
func ModelParams(request, facts *js.Object) *js.Object {
	agent, model, vendor := obj(request.Get("agent")), text(request.Get("model")), request.Get("provider")
	chatConfig, override := obj(agent.Get("chatConfig")), obj(agent.Get("subAgentChatConfigOverride"))
	cards, row := list(facts.Get("cards")), obj(facts.Get("userModelRow"))
	matches := func(card object) bool { return card.Get("id") == model || card.Get("deploymentName") == model }
	card := find(cards, func(c object) bool { return c.Get("providerId") == vendor && matches(c) })
	canonical := find(cards, func(c object) bool { return c.Get("providerId") != vendor && matches(c) })
	if canonical == nil {
		canonical = find(cards, matches)
	}

	// The user's row decides, then the card of the provider, then the card of
	// the same model elsewhere.
	extend, resolutions := row.Get("extendParams"), card.Get("imageResolutions")
	if js.Nullish(extend) {
		extend = card.Get("extendParams")
		if len(list(extend)) == 0 && !js.Truthy(row.Get("reasoningEffort")) && !js.Truthy(card.Get("reasoningEffort")) {
			extend, resolutions = canonical.Get("extendParams"), canonical.Get("imageResolutions")
		}
	}
	supported := list(extend)
	same := []any{card.Get("reasoningEffort")}
	for _, other := range cards {
		if obj(other) != card && matches(obj(other)) {
			same = append(same, obj(other).Get("reasoningEffort"))
		}
	}
	effort := effortSettings(obj(first(row.Get("reasoningEffort"), card.Get("reasoningEffort"))), same)

	// A card of another provider only names the model where LobeHub serves it.
	named := func(key string) any {
		if value := card.Get(key); !js.Nullish(value) {
			return value
		}
		if value := canonical.Get(key); vendor == "lobehub" && !js.Nullish(value) {
			return value
		}
		return js.Undefined
	}

	offered := choosesReplay(model, vendor, row, card)
	var saved object
	if offered || effort != nil || slices.Contains(supported, any("reasoningMode")) {
		saved = obj(facts.Get("reasoningConfig"))
	}
	keep := agent.Get("preserveThinkingOverride")
	if js.IsUndefined(keep) {
		// What the user saved, else on. LobeHub has no default for its own
		// channels, which serve each model in their own way.
		if keep = saved.Get("preserveThinking"); js.Nullish(keep) && vendor != "lobehub" {
			keep = true
		}
	}
	if !offered || js.Nullish(keep) {
		keep = js.Undefined
	}

	var effective object
	if chatConfig != nil || saved != nil || override != nil || effort != nil {
		effective = js.Obj()
		if chatConfig != nil {
			effective = chatConfig.Without("reasoningEffort", "reasoningMode")
		}
		for _, source := range []object{saved, override} {
			for _, key := range []string{"reasoningEffort", "reasoningMode"} {
				if value := source.Get(key); !js.IsUndefined(value) {
					effective.Set(key, value)
				}
			}
		}
	}

	forced := alwaysReplays(model, vendor)
	if modelruntime.IsDeepSeekV4(model) {
		forced = forced || effort == nil || !js.Truthy(effort.Get("controlsThinking")) || effortLevel(effort, effective.Get("reasoningEffort")) != "none"
	} else if strings.Contains(js.ToLower(model), "deepseek-reasoner") {
		forced = true
	}
	payloadKeep := keep
	if forced {
		payloadKeep = true
	}

	// Only replayed thinking can fail Claude's check. It is dropped until the
	// user turns that off.
	drops := offered && modelruntime.IsPrefixCheckedClaude(model) && payloadKeep == true && saved.Get("dropMismatchedThinking") != false

	var extended any = js.Undefined
	if effective != nil {
		extended = extendParams(model, effective, supported, list(resolutions), keep, effort)
	}
	if ttl := row.Get("contextCachingTTL"); (vendor == "anthropic" || vendor == "bedrock") &&
		(ttl == "1h" || ttl == "5m") && obj(extended).Get("enabledContextCaching") != false {
		extended = js.Obj().Assign(obj(extended)).Set("contextCachingTTL", ttl)
	}
	if drops {
		next := obj(extended)
		if next == nil {
			next = js.Obj()
		}
		extended = next.Set("dropMismatchedThinking", true)
	}
	if search := obj(request.Get("searchDecision")); js.Truthy(search.Get("enabledSearch")) && js.Truthy(search.Get("useModelSearch")) {
		next := obj(extended)
		if next == nil {
			next = js.Obj()
		}
		extended = next.Set("enabledSearch", true)
	}

	var agentMode, historyCount any = js.Undefined, js.Undefined
	if chatConfig != nil {
		// Chat mode is retired. Only the custom tool mode keeps it off.
		if agentMode = chatConfig.Get("enableAgentMode"); agentMode == false && chatConfig.Get("toolMode") != "custom" {
			agentMode = true
		}
		// The setting leaves out the message being answered.
		if count, ok := number(chatConfig.Get("historyCount")); ok {
			historyCount = count + 1
		}
	}
	return js.Obj(
		"capabilities", modelCapabilities(request, row, card, canonical),
		"enableAgentMode", agentMode,
		"historyCount", historyCount,
		"modelDisplayName", first(row.Get("displayName"), named("displayName")),
		"modelKnowledgeCutoff", named("knowledgeCutoff"),
		"preserveThinkingForPayload", payloadKeep,
		"resolvedExtendParams", extended,
		"shouldReplayAssistantReasoning", payloadKeep == true,
		"stream", chatConfig.Get("enableStreaming") != false,
	)
}

// alwaysReplays reports a model that rejects a history without its earlier
// reasoning, which it gets whatever the user chose. Of DeepSeek that depends on
// more than the model.
func alwaysReplays(model string, vendor any) bool {
	return vendor == "meta" || (vendor == "moonshot" || vendor == "lobehub") && modelruntime.KimiReplaysReasoning(model)
}

// choosesReplay is isPreserveThinkingConfigurable: whether the user may choose
// that the model gets its earlier reasoning. The card of another provider says
// nothing about that.
func choosesReplay(model string, vendor any, row, card object) bool {
	name := js.ToLower(model)
	if alwaysReplays(model, vendor) || modelruntime.IsDeepSeekV4(model) || strings.Contains(name, "deepseek-reasoner") {
		return false
	}
	params := row.Get("extendParams")
	if js.Nullish(params) {
		params = card.Get("extendParams")
	}
	if slices.Contains(list(params), any("preserveThinking")) {
		return true
	}
	abilities := obj(row.Get("abilities"))
	if abilities.Len() == 0 {
		abilities = obj(card.Get("abilities"))
	}
	return vendor != "lobehub" && abilities.Get("reasoning") == true
}

func modelCapabilities(request, row, card, canonical object) object {
	media := obj(request.Get("mediaCapabilities"))
	if media == nil {
		if own := obj(row.Get("abilities")); own.Len() > 0 {
			media = js.Obj("audio", own.Get("audio") == true, "video", own.Get("video") == true, "vision", own.Get("vision") == true)
		} else if media = obj(card.Get("abilities")); card == nil {
			media = obj(canonical.Get("abilities"))
		}
	}
	return js.Obj(
		"isCanUseAudio", first(media.Get("audio"), false),
		// Gemini's image models take no tools, whatever a card says.
		"isCanUseFC", !modelruntime.IsGoogleImageModel(text(request.Get("model"))) && js.Truthy(first(obj(card.Get("abilities")).Get("functionCall"), true)),
		"isCanUseVideo", first(media.Get("video"), false),
		"isCanUseVision", first(media.Get("vision"), false),
	)
}

// effortName is normalizeReasoningEffortLevel: what was saved before "off" had
// one name everywhere still says "no_think".
func effortName(level any) any {
	if level == "no_think" {
		return "none"
	}
	return level
}

// effortSettings is the reasoning effort control of a model with its default
// filled in: its own, that of the same model elsewhere, or the middle level.
func effortSettings(own object, same []any) object {
	if own == nil {
		own = find(same, func(settings object) bool { return settings != nil })
	}
	levels := list(own.Get("levels"))
	if slices.Contains(levels, any("no_think")) {
		var named []any
		for _, level := range levels {
			if level = effortName(level); !slices.Contains(named, level) {
				named = append(named, level)
			}
		}
		levels = named
		own = own.With("levels", levels)
	}
	if len(levels) == 0 {
		return nil
	}
	for _, settings := range append([]any{own}, same...) {
		if level := effortName(obj(settings).Get("default")); js.Truthy(level) && slices.Contains(levels, level) {
			return own.With("default", level)
		}
	}
	return own.With("default", levels[len(levels)/2])
}

func effortLevel(settings object, picked any) any {
	picked = effortName(picked)
	if js.Truthy(picked) && slices.Contains(list(settings.Get("levels")), picked) {
		return picked
	}
	return settings.Get("default")
}

// extendParams is applyModelExtendParams: the settings of a chat that the model
// supports, as fields of the call.
func extendParams(model string, chat object, supported, resolutions []any, keep any, effort object) object {
	out := js.Obj()
	if len(supported) == 0 && effort == nil {
		return out
	}
	has := func(name string) bool { return slices.Contains(supported, any(name)) }
	budget := func(name string) any { return or(chat.Get(name), 1024.0) }

	switch {
	case has("enableReasoning"):
		enabled := chat.Get("enableReasoning")
		if !chat.Has("enableReasoning") {
			// The setting that came before the switch.
			switch chat.Get("thinking") {
			case "enabled":
				enabled = true
			case "disabled":
				enabled = false
			}
		}
		if !js.Truthy(enabled) {
			// A Claude that always thinks has no off, only a way to hide its
			// reasoning. That is for users who asked for it.
			if enabled == false || !modelruntime.IsAlwaysThinkingClaude(model) {
				out.Set("thinking", js.Obj("budget_tokens", 0.0, "type", "disabled"))
			}
			break
		}
		name := "reasoningBudgetToken"
		if has("reasoningBudgetToken32k") {
			name = "reasoningBudgetToken32k"
		} else if has("reasoningBudgetToken80k") {
			name = "reasoningBudgetToken80k"
		}
		out.Set("thinking", js.Obj("type", "enabled", "budget_tokens", budget(name)))
	case has("reasoningBudgetToken32k"):
		out.Set("thinking", js.Obj("budget_tokens", budget("reasoningBudgetToken32k"), "type", "enabled"))
	case has("reasoningBudgetToken80k"):
		out.Set("thinking", js.Obj("budget_tokens", budget("reasoningBudgetToken80k"), "type", "enabled"))
	case has("reasoningBudgetToken"):
		out.Set("thinking", js.Obj("budget_tokens", budget("reasoningBudgetToken")))
	}
	if has("enableAdaptiveThinking") {
		if adaptive := chat.Get("enableAdaptiveThinking"); js.Truthy(adaptive) {
			out.Set("thinking", js.Obj("type", "adaptive"))
		} else if adaptive == false && (!has("enableReasoning") || !out.Has("thinking")) {
			out.Set("thinking", js.Obj("type", "disabled"))
		}
	}
	if has("disableContextCaching") && js.Truthy(chat.Get("disableContextCaching")) {
		out.Set("enabledContextCaching", false)
	}
	// Whether the choice counts for the model was decided before.
	if choice, ok := keep.(bool); ok {
		out.Set("preserveThinking", choice)
	}
	if verbosity := chat.Get("textVerbosity"); has("textVerbosity") && js.Truthy(verbosity) {
		out.Set("verbosity", verbosity)
	}
	if thinking := chat.Get("thinking"); has("thinking") && js.Truthy(thinking) {
		out.Set("thinking", js.Obj("type", thinking))
	}
	if budget := chat.Get("thinkingBudget"); has("thinkingBudget") && !js.IsUndefined(budget) {
		out.Set("thinkingBudget", budget)
	}

	if effort != nil {
		coupled := js.Truthy(effort.Get("controlsThinking"))
		alwaysOn := coupled && !slices.Contains(list(effort.Get("levels")), any("none"))
		picked, thinking := chat.Get("reasoningEffort"), obj(out.Get("thinking"))
		thinkingAs := func(kind string) {
			if thinking == nil {
				thinking = js.Obj()
			}
			out.Set("thinking", thinking.With("type", kind))
		}
		// The default effort must not turn on thinking that a switch turned off.
		if alwaysOn || js.Truthy(picked) || thinking.Get("type") != "disabled" {
			if level := effortLevel(effort, picked); coupled && level == "none" {
				thinkingAs("disabled")
			} else if out.Set("reasoning_effort", level); coupled {
				thinkingAs("enabled")
			}
		}
	}

	if has("reasoningMode") && chat.Get("reasoningMode") == "pro" {
		out.Set("reasoning", js.Obj("mode", "pro"))
	}
	copySetting := func(param, setting, field string) {
		if value := chat.Get(setting); has(param) && js.Truthy(value) {
			out.Set(field, value)
		}
	}
	copySetting("urlContext", "urlContext", "urlContext")
	copySetting("imageAspectRatio", "imageAspectRatio", "imageAspectRatio")
	copySetting("imageAspectRatio2", "imageAspectRatio2", "imageAspectRatio")
	if len(resolutions) == 0 {
		resolutions = []any{"1K", "2K", "4K"}
	}
	if slices.Contains(resolutions, chat.Get("imageResolution")) {
		copySetting("imageResolution", "imageResolution", "imageResolution")
	}
	copySetting("imageResolution2", "imageResolution2", "imageResolution")
	return out
}
