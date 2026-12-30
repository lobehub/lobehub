package modelruntime

import (
	"regexp"
	"slices"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// Port of core/protocols/anthropicMessages/inlineToolChanges.ts.

const inlineToolsBeta = "inline-tools-2026-09-15"

var replayUpdate = regexp.MustCompile(`^<(runtime_context|context_update)\b`)

func betaTokens(value string) []string {
	var out []string
	for token := range strings.SplitSeq(value, ",") {
		if token = js.Trim(token); token != "" {
			out = append(out, token)
		}
	}
	return out
}

func betaHeader(headers *js.Object) string {
	for name, value := range headers.All() {
		if strings.EqualFold(name, "anthropic-beta") {
			return js.AsString(value)
		}
	}
	return ""
}

// withBetas is the header of withAnthropicBeta: the betas of the client, of the
// environment and of the request, and then the one that is added.
func (c *conversion) withBetas(configured, requested, beta string) string {
	fromEnv, _ := c.env("ANTHROPIC_BETA_HEADERS")
	var betas []string
	for _, value := range []string{configured, fromEnv, requested, beta} {
		for _, token := range betaTokens(value) {
			if !slices.Contains(betas, token) {
				betas = append(betas, token)
			}
		}
	}
	return strings.Join(betas, ",")
}

const thinkingBindingBeta = "thinking-binding-controls-2026-08-01"

// takesBinding reports thinking that may say what happens to a block whose
// earlier conversation changed. Without a config these models think adaptively.
func takesBinding(thinking any) bool {
	return !js.Truthy(thinking) || js.AsObject(thinking).Get("type") == "adaptive"
}

// dropMismatched is resolveDropMismatchedThinking: Claude leaves such a block
// out instead of refusing the request. The field needs its beta beside it.
func dropMismatched(body *js.Object) bool {
	thinking := body.Get("thinking")
	if !takesBinding(thinking) {
		return false
	}
	body.Set("thinking", js.Obj().Assign(js.AsObject(thinking)).
		Set("block_binding", js.Obj("prefix_mismatch_behavior", "drop_block")).Set("type", "adaptive"))
	return true
}

// inlineToolChanges returns the body to send, and the anthropic-beta header
// when newly activated tools were declared inside the conversation.
func (c *conversion) inlineToolChanges(payload, body *js.Object, base string) (*js.Object, string) {
	enabled, _ := c.env("ANTHROPIC_ENABLE_INLINE_TOOLS")
	context := c.Options.ToolActivationContext
	tools, _ := js.AsArray(payload.Get("tools"))
	if enabled != "1" || context == nil || len(tools) == 0 ||
		payload.Get("enabledContextCaching") == false || js.Truthy(payload.Get("enabledSearch")) {
		return body, ""
	}
	configured := betaHeader(js.AsObject(c.option("defaultHeaders")))
	if !supportsInlineToolChanges(c.mappedModel(js.AsString(payload.Get("model")))) ||
		strings.TrimSuffix(base, "/") != "https://api.anthropic.com" &&
			!slices.Contains(betaTokens(configured), inlineToolsBeta) {
		return body, ""
	}
	additions, _ := js.AsArray(context.Get("additions"))
	if len(additions) == 0 {
		return body, ""
	}
	for _, addition := range additions {
		a := js.AsObject(addition)
		if revisions := js.AsObject(a.Get("definitionRevisions")); revisions != nil &&
			!sameDefinitions(revisions, stringList(a.Get("names")), tools) {
			return body, ""
		}
	}
	projected := anchorAdditions(body, additions)
	if projected == nil {
		return body, ""
	}
	if system := js.AsObject(context.Get("system")); system != nil {
		blocks, _ := js.AsArray(body.Get("system"))
		initial := js.AsString(system.Get("initial"))
		if len(blocks) != 1 || js.AsObject(blocks[0]).Get("text") != system.Get("current") || js.Trim(initial) == "" {
			return body, ""
		}
		projected.Set("system", []any{js.AsObject(blocks[0]).With("text", initial)})
	}
	return projected, c.withBetas(configured, betaHeader(c.requestHeaders), inlineToolsBeta)
}

func stringList(value any) []string {
	items, _ := js.AsArray(value)
	out := make([]string, len(items))
	for i, item := range items {
		out[i] = js.AsString(item)
	}
	return out
}

func isReplayUpdate(message *js.Object) bool {
	if message.Get("role") != "user" {
		return false
	}
	if text, ok := message.Get("content").(string); ok {
		return replayUpdate.MatchString(js.Trim(text))
	}
	blocks, _ := js.AsArray(message.Get("content"))
	for _, item := range blocks {
		block := js.AsObject(item)
		if block.Get("type") != "text" || !replayUpdate.MatchString(js.Trim(js.AsString(block.Get("text")))) {
			return false
		}
	}
	return len(blocks) > 0
}

// anchorAdditions returns nil when the conversation cannot carry the changes.
func anchorAdditions(body *js.Object, additions []any) *js.Object {
	tools, _ := js.AsArray(body.Get("tools"))
	if len(tools) == 0 {
		return nil
	}
	definitions := map[string]*js.Object{}
	for _, item := range tools {
		tool := js.AsObject(item)
		if js.Truthy(tool.Get("type")) {
			return nil
		}
		definitions[js.AsString(tool.Get("name"))] = tool
	}
	messages, _ := js.AsArray(body.Get("messages"))
	at := func(i int) *js.Object {
		if i < len(messages) {
			return js.AsObject(messages[i])
		}
		return nil
	}
	later := map[string]bool{}
	updates := map[int][]any{}
	for _, item := range additions {
		addition := js.AsObject(item)
		after := acceptedToolUseID(js.AsString(addition.Get("afterToolCallId")))
		index, matches := 0, 0
		for i := range messages {
			blocks, _ := js.AsArray(at(i).Get("content"))
			if at(i).Get("role") == "user" && slices.ContainsFunc(blocks, func(block any) bool {
				b := js.AsObject(block)
				return b.Get("type") == "tool_result" && b.Get("tool_use_id") == after
			}) {
				index = i
				matches++
			}
		}
		if matches != 1 {
			return nil
		}
		if js.Truthy(addition.Get("definitionRevisions")) {
			for isReplayUpdate(at(index + 1)) {
				index++
			}
		}
		if next := at(index + 1); next != nil && next.Get("role") != "assistant" {
			return nil
		}
		if text := addition.Get("instructions"); js.Truthy(text) {
			updates[index] = append(updates[index], js.Obj("type", "text", "text", text))
		}
		for _, name := range stringList(addition.Get("names")) {
			tool := definitions[name]
			if tool == nil || later[name] {
				return nil
			}
			updates[index] = append(updates[index], js.Obj("type", "tool_addition", "tool",
				js.Obj("type", "tool_definition", "definition", tool.Without("cache_control"))))
			later[name] = true
		}
		if updates[index] == nil {
			updates[index] = []any{}
		}
	}

	marker := js.Undefined
	initial := []any{}
	for _, item := range tools {
		tool := js.AsObject(item)
		if js.Truthy(tool.Get("cache_control")) && js.IsUndefined(marker) {
			marker = tool.Get("cache_control")
		}
		if !later[js.AsString(tool.Get("name"))] {
			initial = append(initial, tool.Without("cache_control"))
		}
	}
	if len(initial) == 0 {
		return nil
	}
	if js.Truthy(marker) {
		js.AsObject(initial[len(initial)-1]).Set("cache_control", marker)
	}
	next := []any{}
	for i := range messages {
		message := at(i)
		content, ok := updates[i]
		if !ok {
			next = append(next, message)
			continue
		}
		parts, _ := js.AsArray(message.Get("content"))
		if i == len(messages)-1 && len(parts) > 0 && len(content) > 0 {
			last := js.AsObject(parts[len(parts)-1])
			if mark := last.Get("cache_control"); js.Truthy(mark) {
				js.AsObject(content[len(content)-1]).Set("cache_control", mark)
				moved := append(slices.Clone(parts[:len(parts)-1]), last.Without("cache_control"))
				message = message.With("content", moved)
			}
		}
		next = append(next, message, js.Obj("role", "system", "content", content))
	}
	return body.With("messages", next, "tools", initial)
}
