package modelruntime

import (
	"math"
	"net/url"
	"slices"
	"strings"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// Port of core/toolResultAnchoring.ts and the plan handling it shares with the
// Responses protocol (core/protocols/openaiResponses/toolAnchoring.ts).

const toolResultToolsNotice = "This is an incremental tools update. Previously declared tools remain available, and the functions below are available in addition to them. Call them as regular function calls."

func parseAnchoring(value string) (on, set bool) {
	switch strings.ToLower(js.Trim(value)) {
	case "0", "false", "off":
		return false, true
	case "1", "true", "on":
		return true, true
	}
	return false, false
}

// officialAnchoring is resolveToolResultAnchoring: without an override only the
// vendor's own endpoint anchors.
func officialAnchoring(base, override string, hosts ...string) bool {
	if on, set := parseAnchoring(override); set {
		return on
	}
	if base == "" {
		return true
	}
	u, err := url.Parse(base)
	return err == nil && slices.Contains(hosts, strings.ToLower(u.Hostname()))
}

func functionName(tool any) string {
	t := js.AsObject(tool)
	if t.Get("type") != "function" {
		return ""
	}
	return js.AsString(js.AsObject(t.Get("function")).Get("name"))
}

func findTool(tools []any, name string) any {
	for _, tool := range tools {
		if functionName(tool) == name {
			return tool
		}
	}
	return nil
}

func sameDefinitions(revisions *js.Object, names []string, tools []any) bool {
	for _, name := range names {
		if revisions.Get(name) != js.StableDigest(findTool(tools, name)) {
			return false
		}
	}
	return true
}

// pairedOutputs is collectToolCallPairing: the calls a tool message answers.
func pairedOutputs(messages []any) map[string]bool {
	known, paired := map[string]bool{}, map[string]bool{}
	for _, item := range messages {
		if message := js.AsObject(item); message.Get("role") == "assistant" {
			for _, call := range toolCalls(message) {
				if id := js.AsString(js.AsObject(call).Get("id")); id != "" {
					known[id] = true
				}
			}
		}
	}
	for _, item := range messages {
		message := js.AsObject(item)
		if id := js.AsString(message.Get("tool_call_id")); message.Get("role") == "tool" && known[id] {
			paired[id] = true
		}
	}
	return paired
}

// applyActivationPlan is prepareAnchoredMessages. It returns the messages
// unchanged when any part of the plan no longer matches them.
func applyActivationPlan(messages, tools []any, plan *js.Object) []any {
	results, _ := js.AsArray(plan.Get("results"))
	if len(results) == 0 || len(tools) == 0 {
		return messages
	}
	systemIndex := slices.IndexFunc(messages, func(item any) bool {
		role := js.AsObject(item).Get("role")
		return role == "system" || role == "developer"
	})
	edited, hasEdit := "", false
	if change := js.AsObject(plan.Get("system")); change != nil {
		if systemIndex < 0 {
			return messages
		}
		prompt, ok := js.AsObject(messages[systemIndex]).Get("content").(string)
		original := js.AsString(change.Get("original"))
		start, isNumber := change.Get("start").(float64)
		if !ok || original == "" || !isNumber || start < 0 || start != math.Trunc(start) {
			return messages
		}
		before, after := js.CutUnits(prompt, int(start))
		if !strings.HasPrefix(after, original) {
			return messages
		}
		edited, hasEdit = before+js.AsString(change.Get("replacement"))+after[len(original):], true
	}
	paired := pairedOutputs(slices.DeleteFunc(slices.Clone(messages), func(item any) bool {
		message := js.AsObject(item)
		return js.Truthy(message.Get("responsesTools")) || !js.IsUndefined(message.Get("responsesOutput"))
	}))
	byCall := map[string]*js.Object{}
	for _, item := range results {
		result := js.AsObject(item)
		id := js.AsString(result.Get("callId"))
		names := stringList(result.Get("toolNames"))
		byCall[id] = result
		if !paired[id] || len(names) == 0 {
			return messages
		}
		for _, name := range names {
			if findTool(tools, name) == nil {
				return messages
			}
		}
		if revisions := js.AsObject(result.Get("definitionRevisions")); revisions != nil && !sameDefinitions(revisions, names, tools) {
			return messages
		}
	}
	out := make([]any, 0, len(messages))
	for i, item := range messages {
		message := js.AsObject(item)
		if i == systemIndex && hasEdit {
			if edited != "" {
				out = append(out, message.With("content", edited))
			}
			continue
		}
		if result := byCall[js.AsString(message.Get("tool_call_id"))]; result != nil && message.Get("role") == "tool" {
			message = message.With("content", result.Get("content"), "toolsAdded", result.Get("toolNames"))
		}
		out = append(out, message)
	}
	return out
}

// splitAnchoredTools returns the tools each message declares, and those left in
// the top-level list. Rest is nil when none are left.
func splitAnchoredTools(messages, tools []any, strictPairing bool) (anchored map[int][]any, rest []any) {
	anchored = map[int][]any{}
	paired := pairedOutputs(messages)
	seen := map[string]bool{}
	for i, item := range messages {
		message := js.AsObject(item)
		names := stringList(message.Get("toolsAdded"))
		if len(names) == 0 || strictPairing && message.Get("role") == "tool" && !paired[js.AsString(message.Get("tool_call_id"))] {
			continue
		}
		for _, name := range names {
			tool := findTool(tools, name)
			if tool == nil || seen[name] {
				continue
			}
			seen[name] = true
			anchored[i] = append(anchored[i], tool)
		}
	}
	for _, tool := range tools {
		if name := functionName(tool); name == "" || !seen[name] {
			rest = append(rest, tool)
		}
	}
	return anchored, rest
}

func anchorToolsInResults(payload, plan *js.Object) *js.Object {
	tools, _ := js.AsArray(payload.Get("tools"))
	messages, _ := js.AsArray(payload.Get("messages"))
	if len(tools) == 0 {
		return payload
	}
	messages = applyActivationPlan(messages, tools, plan)
	anchored, rest := splitAnchoredTools(messages, tools, true)
	if len(anchored) == 0 {
		return payload
	}
	out := make([]any, len(messages))
	for i, item := range messages {
		message := js.AsObject(item).Without("toolsAdded")
		if declared := anchored[i]; declared != nil {
			lines := []string{"<tools_added>", toolResultToolsNotice}
			for _, tool := range declared {
				lines = append(lines, string(js.Stringify(js.AsObject(tool).Get("function"))))
			}
			text := strings.Join(append(lines, "</tools_added>"), "\n")
			if parts, ok := js.AsArray(message.Get("content")); ok {
				message.Set("content", append(slices.Clone(parts), js.Obj("text", text, "type", "text")))
			} else if content := js.AsString(message.Get("content")); content != "" {
				message.Set("content", content+"\n\n"+text)
			} else {
				message.Set("content", text)
			}
		}
		out[i] = message
	}
	requestTools := js.Undefined
	if rest != nil {
		requestTools = rest
	}
	return payload.With("messages", out, "tools", requestTools)
}
