// Package redact removes what only the owner of a shared agent may know.
package redact

import "github.com/lobehub/lobehub/go/agent/js"

// Port of redactCreatorPrivateBlob: what a shared agent runs on and costs is
// its owner's business, wherever a tool or an event mentions it.
var private = map[string]bool{
	"model": true, "provider": true, "loopRoute": true, "usage": true, "usageSummary": true, "cost": true, "costMicros": true,
	"totalCost": true, "totalTokens": true, "promptTokens": true, "completionTokens": true, "inputTokens": true, "outputTokens": true,
	"totalInputTokens": true, "totalOutputTokens": true,
}

// Redact returns value without what a visitor may not know.
func Redact(value any) any {
	if list, ok := js.AsArray(value); ok {
		out := make([]any, len(list))
		for i, item := range list {
			out[i] = Redact(item)
		}
		return out
	}
	object := js.AsObject(value)
	if object == nil {
		return value
	}
	out := js.Obj()
	for key, item := range object.All() {
		if !private[key] {
			out.Set(key, Redact(item))
		}
	}
	return out
}
