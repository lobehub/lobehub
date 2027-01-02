package contextengine

import (
	"cmp"
	"slices"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// A folded reply may have changed models. Its first step priced the write,
// while the last step determines which prefix the next request can read.
type cacheTurn struct {
	provider string
	hour     bool
	warm     *bool // nil keeps the default gap-based estimate
}

// PromptRole omits blank callbacks and treats continuations as user prompts.
func PromptRole(message object) string {
	r := role(message)
	if r != "taskCallback" && r != "verify" {
		return r
	}
	if !nonEmpty(message.Get("content")) {
		return ""
	}
	return "user"
}

func cacheStep(message object, last bool) object {
	if r := role(message); r != "assistant" && r != "assistantGroup" && r != "supervisor" {
		return nil
	}
	children := list(message.Get("children"))
	if len(children) == 0 {
		return message
	}
	steps := slices.All(children)
	if last {
		steps = slices.Backward(children)
	}
	for _, item := range steps {
		if child := obj(item); !js.Truthy(child.Get("council")) {
			return child.With(
				"model", first(child.Get("model"), message.Get("model")),
				"provider", first(child.Get("provider"), message.Get("provider")),
			)
		}
	}
	return nil
}

// CacheWindow returns the TTL remaining at the last activity (including tools)
// and whether the trigger hit that window. Unknown values stay nil.
func CacheWindow(history []any, trigger object, model, provider string) (remaining *float64, warm *bool) {
	var activity, previous object
	for _, row := range slices.Backward(history) {
		m := obj(row)
		if PromptRole(m) == "" {
			continue
		}
		activity = cmp.Or(activity, m)
		if role(m) != "tool" {
			previous = cacheStep(m, true)
			break
		}
	}
	cache := obj(obj(previous.Get("metadata")).Get("promptCache"))
	start, valid := number(cache.Get("requestStartedAt"))
	prevModel, prevProvider := previous.Get("model"), previous.Get("provider")
	if !valid || !js.Truthy(prevModel) || !js.Truthy(prevProvider) {
		return nil, nil
	}
	if prevModel != model || prevProvider != provider {
		return nil, new(false)
	}
	at, valid := epochMillis(activity.Get("createdAt"))
	ttl, _ := number(cache.Get("ttlSeconds"))
	if !valid || ttl != 300 && ttl != 3600 {
		return nil, nil
	}
	expires := start + ttl*1000
	if sent, ok := epochMillis(trigger.Get("createdAt")); ok {
		warm = new(sent <= expires)
	}
	return new(expires - at), warm
}

func (p *params) cacheTurns() map[string]cacheTurn {
	turns := map[string]cacheTurn{}
	var reply object
	latest := true
	for i, row := range slices.Backward(p.messages) {
		m := obj(row)
		meta := obj(m.Get("metadata"))
		steer := meta.Get("steer") == true
		if PromptRole(m) != "user" || steer && meta.Get("steerOperationId") != nil {
			reply = cmp.Or(cacheStep(m, false), reply)
			continue
		}
		// Only the current turn can fall back to today's model settings.
		step, current := reply, latest
		reply, latest = nil, false
		info := obj(step.Get("metadata"))
		cache, estimate := obj(info.Get("promptCache")), info.Get("promptCacheEstimate")
		recorded := cache != nil || js.Truthy(estimate)
		model, provider, hour := p.model, p.provider, p.cacheDuration == "1h"
		if recorded {
			model, provider = js.AsString(step.Get("model")), js.AsString(step.Get("provider"))
			hour = cache.Get("explicitOneHour") == true || estimate == "1h"
		} else if !current || p.cacheDuration == false {
			continue
		}
		id := js.AsString(m.Get("id"))
		if id == "" || model == "" || provider != "anthropic" && provider != "bedrock" {
			continue
		}
		_, warm := CacheWindow(p.messages[:i], m, model, provider)
		if recorded || warm != nil || hour || steer {
			turns[id] = cacheTurn{provider: provider, hour: hour, warm: warm}
		}
	}
	return turns
}
